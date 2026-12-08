export const shorthands = undefined;

const OLD_DEVICE_IDS = ['gen-gen-simulada', 'gen-giravolt', 'gen_simulada'];

export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS energy_metrics_generator_id_backup (
      timestamp timestamptz NOT NULL,
      metric_name text NOT NULL,
      value double precision NOT NULL,
      original_device_id text NOT NULL
    );
  `);

  pgm.sql(`
    INSERT INTO energy_metrics_generator_id_backup (timestamp, metric_name, value, original_device_id)
    SELECT timestamp, metric_name, value, device_id
    FROM energy_metrics
    WHERE device_id IN ('${OLD_DEVICE_IDS.join("', '")}');
  `);

  pgm.sql(`
    UPDATE energy_metrics
    SET device_id = 'gen-simulada'
    WHERE device_id IN ('${OLD_DEVICE_IDS.join("', '")}');
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    UPDATE energy_metrics em
    SET device_id = b.original_device_id
    FROM energy_metrics_generator_id_backup b
    WHERE em.device_id = 'gen-simulada'
      AND em.timestamp = b.timestamp
      AND em.metric_name = b.metric_name
      AND em.value = b.value;
  `);

  pgm.sql('DROP TABLE IF EXISTS energy_metrics_generator_id_backup;');
};
