require('dotenv').config();
const database = require('../utils/database');
const logger = require('../utils/logger');
const configLoader = require('../utils/configLoader');
const { computeDaylightWindow, isWithinDaylight } = require('../utils/interpolationUtils');

const SLOT_MS = 15 * 60 * 1000;
const GAP_MS = 20 * 60 * 1000;

const round = (v) => Math.round(v * 100) / 100;

function floorToSlot(date) {
  const d = new Date(date);
  d.setUTCMinutes(Math.floor(d.getUTCMinutes() / 15) * 15, 0, 0);
  return d;
}

function parseArg(name, fallback) {
  const prefix = `--${name}=`;
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : fallback;
}

function buildSlots(from, to) {
  const slots = [];
  const end = floorToSlot(to).getTime();
  for (let t = floorToSlot(from).getTime(); t <= end; t += SLOT_MS) {
    slots.push(new Date(t));
  }
  return slots;
}

async function getParticipations(client) {
  const result = await client.query(`
    SELECT up.user_id, up.generator_code, up.participation_percentage, u.cups
    FROM user_participation up
    JOIN users u ON u.id = up.user_id
    WHERE u.cups IS NOT NULL
    ORDER BY up.generator_code, u.cups
  `);
  return result.rows;
}

async function getReadings(client, deviceId, from, to) {
  const result = await client.query(
    `SELECT DISTINCT ON (timestamp) timestamp, value
     FROM energy_metrics
     WHERE device_id = $1 AND metric_name = 'e_total_fotovoltaica_max'
       AND timestamp >= $2 AND timestamp <= $3
     ORDER BY timestamp, value DESC`,
    [deviceId, from, to]
  );

  const readings = [];
  let maxValue = -Infinity;
  for (const row of result.rows) {
    const value = Math.max(maxValue, parseFloat(row.value));
    maxValue = value;
    readings.push({ ts: new Date(row.timestamp).getTime(), value });
  }
  return readings;
}

async function getConsumptions(client, cups, from, to) {
  const result = await client.query(
    `SELECT c.timestamp, SUM(c.energia_wh) AS total
     FROM consums c
     LEFT JOIN devices d ON d.id::text = c.device_id
     WHERE c.cups = $1 AND c.timestamp >= $2 AND c.timestamp <= $3
       AND (d.shelly_device_id = c.cups OR c.dispositiu LIKE 'Contador CUPS%')
     GROUP BY c.timestamp`,
    [cups, from, to]
  );

  const map = new Map();
  for (const row of result.rows) {
    map.set(new Date(row.timestamp).getTime(), parseFloat(row.total) || 0);
  }
  return map;
}

function computeDaylight(readings) {
  const rows = [];
  for (let i = 1; i < readings.length; i++) {
    if (readings[i].ts - readings[i - 1].ts > GAP_MS) continue;
    rows.push({
      timestamp: new Date(readings[i].ts),
      generator_total_wh: Math.max(0, readings[i].value - readings[i - 1].value),
    });
  }
  return computeDaylightWindow(rows) || { start: 7 * 60, end: 20 * 60 };
}

function buildSlotValues(slots, readings, daylightWindow) {
  const values = new Map();
  if (readings.length === 0) return values;

  let ptr = -1;
  for (const slot of slots) {
    const ts = slot.getTime();
    while (ptr + 1 < readings.length && readings[ptr + 1].ts <= ts) ptr++;
    if (ptr < 0) continue;
    values.set(ts, readings[ptr].value);
  }

  for (let i = 1; i < readings.length; i++) {
    const prev = readings[i - 1];
    const cur = readings[i];
    const gap = cur.ts - prev.ts;
    const delta = cur.value - prev.value;
    if (gap <= GAP_MS || delta <= 0) continue;

    const gapSlots = slots.filter((slot) => {
      const ts = slot.getTime();
      return ts > prev.ts && ts <= cur.ts;
    });
    if (gapSlots.length === 0) continue;

    const daylightSlots = gapSlots.filter((slot) => isWithinDaylight(slot, daylightWindow));
    const targetSlots = daylightSlots.length > 0 ? daylightSlots : gapSlots;
    const targetSet = new Set(targetSlots.map((slot) => slot.getTime()));

    let targetIndex = 0;
    let lastValue = prev.value;
    for (const slot of gapSlots) {
      const ts = slot.getTime();
      if (targetSet.has(ts)) {
        targetIndex++;
        lastValue = prev.value + delta * (targetIndex / targetSlots.length);
      }
      values.set(ts, round(lastValue));
    }
    values.set(cur.ts, cur.value);
  }

  return values;
}

async function recomputeParticipation(client, participation, from, to, dryRun) {
  const { user_id: userId, cups, generator_code: generatorCode } = participation;
  const pct = parseFloat(participation.participation_percentage) || 0;
  const scale = configLoader.getGeneratorScale(generatorCode);
  const deviceId = `gen-${generatorCode}`;

  const readings = await getReadings(client, deviceId, new Date(from.getTime() - 86400000), new Date(to.getTime() + 86400000));
  if (readings.length < 2) {
    logger.warn('Sense lectures suficients per recalcular balanç', { userId, generatorCode, cups, readings: readings.length });
    return null;
  }

  const daylightWindow = computeDaylight(readings);
  const slots = buildSlots(from, to);
  const slotValues = buildSlotValues(slots, readings, daylightWindow);
  const consumptions = await getConsumptions(client, cups, from, to);

  const baseline = readings.filter((r) => r.ts <= from.getTime()).pop();
  let prevCumulative = baseline ? baseline.value : slotValues.get(slots[0].getTime());

  const summary = {
    userId,
    generatorCode,
    cups,
    slots: 0,
    inserted: 0,
    allocatedWh: 0,
    consumptionWh: 0,
    balanceWh: 0,
    first: null,
    last: null,
  };

  for (const slot of slots) {
    const ts = slot.getTime();
    if (!slotValues.has(ts)) continue;
    const cumulative = slotValues.get(ts);
    if (prevCumulative === undefined) prevCumulative = cumulative;

    const generatorTotalWh = Math.max(0, round(cumulative - prevCumulative));
    const allocatedWh = round(generatorTotalWh * (pct / 100) * scale);
    const consumptionWh = round(consumptions.get(ts) || 0);
    const balanceWh = round(allocatedWh - consumptionWh);

    if (!dryRun) {
      await client.query(
        `INSERT INTO balanc_energetic
          (user_id, cups, generator_code, participation_pct,
           generator_total_cumulative_wh, generator_total_wh,
           allocated_wh, consumption_wh, balance_wh, timestamp, interpolated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL)
         ON CONFLICT (user_id, generator_code, timestamp) DO UPDATE SET
           cups = EXCLUDED.cups,
           participation_pct = EXCLUDED.participation_pct,
           generator_total_cumulative_wh = EXCLUDED.generator_total_cumulative_wh,
           generator_total_wh = EXCLUDED.generator_total_wh,
           allocated_wh = EXCLUDED.allocated_wh,
           consumption_wh = EXCLUDED.consumption_wh,
           balance_wh = EXCLUDED.balance_wh,
           interpolated_at = NULL`,
        [userId, cups, generatorCode, pct, cumulative, generatorTotalWh, allocatedWh, consumptionWh, balanceWh, slot]
      );
    }

    summary.slots++;
    summary.inserted++;
    summary.allocatedWh += allocatedWh;
    summary.consumptionWh += consumptionWh;
    summary.balanceWh += balanceWh;
    if (!summary.first) summary.first = slot.toISOString();
    summary.last = slot.toISOString();
    prevCumulative = cumulative;
  }

  summary.allocatedWh = round(summary.allocatedWh);
  summary.consumptionWh = round(summary.consumptionWh);
  summary.balanceWh = round(summary.balanceWh);
  return summary;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const from = new Date(parseArg('from', '2026-11-08T00:00:00Z'));
  const to = new Date(parseArg('to', new Date().toISOString()));

  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
    throw new Error('Rang de dates invàlid');
  }

  await database.connect();
  const client = await database.getClient();

  try {
    if (!dryRun) {
      const backupTable = `balanc_energetic_backup_${Date.now()}`;
      await client.query(`CREATE TABLE ${backupTable} AS SELECT * FROM balanc_energetic`);
      logger.info('Backup creat', { table: backupTable });
    }

    const participations = await getParticipations(client);
    if (participations.length === 0) {
      logger.warn('No hi ha participacions per recalcular');
      return;
    }

    await client.query('BEGIN');
    const summaries = [];
    for (const participation of participations) {
      const summary = await recomputeParticipation(client, participation, from, to, dryRun);
      if (summary) summaries.push(summary);
    }
    if (dryRun) {
      await client.query('ROLLBACK');
    } else {
      await client.query('COMMIT');
    }

    console.log(JSON.stringify({
      dryRun,
      from: from.toISOString(),
      to: to.toISOString(),
      summaries,
    }, null, 2));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await database.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    logger.error('Recalcul de balanç fallat', { error: err.message, stack: err.stack });
    process.exit(1);
  });
}

module.exports = { main, buildSlots, buildSlotValues };
