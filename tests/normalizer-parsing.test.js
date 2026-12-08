const NormalizerService = require('../src/services/mqtt/normalizerService');

describe('parseig de topics MQTT amb namespace', () => {
  let normalizer;

  beforeEach(() => {
    normalizer = new NormalizerService();
  });

  const normalize = (topic, payload) =>
    normalizer.normalize({ topic, payload: String(payload), timestamp: Date.now() });

  test('Shelly EM amb namespace: device_id = CUPS i mètrica sense prefix', () => {
    const res = normalize(
      'shellies/balenya/shellyem/ES0031448185133001VT0F/emeter/0/power',
      218
    );

    expect(res).not.toBeNull();
    expect(res.deviceId).toBe('ES0031448185133001VT0F');
    expect(res.deviceType).toBe('SHELLY_SHELLYEM');
    expect(res.timeSeriesMetrics.some(m => m.metricName === 'emeter_0_power')).toBe(true);
    expect(res.stateMetrics.some(m => m.metricName === 'emeter_0_power')).toBe(true);
  });

  test('Bomba depuradora: device_id = Nom/CUPS', () => {
    const res = normalize(
      'shellies/balenya/BombaDepuradora/ES0031448185133001VT0F/emeter/0/total',
      400390
    );

    expect(res.deviceId).toBe('BombaDepuradora/ES0031448185133001VT0F');
    expect(res.deviceType).toBe('SHELLY_BOMBADEPURADORA');
    expect(res.timeSeriesMetrics.some((m) => m.metricName === 'emeter_0_total')).toBe(true);
  });

  test('BombaNet es classifica com SHELLY_BOMBANETEJA', () => {
    const res = normalize(
      'shellies/balenya/BombaNet/ES0031448185133001VT0F/emeter/0/power',
      '150'
    );
    expect(res.deviceId).toBe('BombaNet/ES0031448185133001VT0F');
    expect(res.deviceType).toBe('SHELLY_BOMBANETEJA');
  });

  test('nom antic balenyaem s\'assimila al mateix comptador Shelly EM', () => {
    const res = normalize(
      'shellies/balenyaem/ES9999999999999999XX00/emeter/0/total',
      '30086.13'
    );
    expect(res.deviceId).toBe('ES9999999999999999XX00');
    expect(res.deviceType).toBe('SHELLY_SHELLYEM');
  });

  test('mètriques no usades del Shelly EM queden ignorades', () => {
    const res = normalize(
      'shellies/balenya/shellyem/ES0031448185133001VT0F/emeter/0/reactive_power',
      '1966.5'
    );
    const names = [
      ...res.timeSeriesMetrics.map((m) => m.metricName),
      ...res.stateMetrics.map((m) => m.metricName)
    ];
    expect(names).not.toContain('emeter_0_reactive_power');
    expect(names).not.toContain('emeter_0_pf');
  });

  test('voltatge del Shelly EM es segueix guardant', () => {
    const res = normalize(
      'shellies/balenya/shellyem/ES0031448185133001VT0F/emeter/0/voltage',
      '239.7'
    );
    expect(res.timeSeriesMetrics.some((m) => m.metricName === 'emeter_0_voltage')).toBe(true);
  });

  test('Shelly EM Gen3: NotifyStatus instantani em1:0/em1:1', () => {
    const payload = JSON.stringify({
      src: 'shellyemg3-ES9999999999999998XX00',
      dst: 'shellyemg3-ES9999999999999998XX00/events',
      method: 'NotifyStatus',
      params: {
        ts: 1795936251.124,
        'em1:0': {
          act_power: 845.7,
          aprt_power: 911.5,
          current: 3.918,
          freq: 50,
          pf: 0.93,
          voltage: 232.7
        },
        'em1:1': {
          act_power: 38.3,
          aprt_power: 42,
          current: 0.181,
          freq: 50,
          pf: 0.91,
          voltage: 231.9
        }
      }
    });

    const res = normalize(
      'shellies/balenya/shellyemg3/ES9999999999999998XX00/events/rpc',
      payload
    );

    expect(res).not.toBeNull();
    expect(res.deviceId).toBe('ES9999999999999998XX00');
    expect(res.deviceType).toBe('SHELLY_SHELLYEM');
    expect(Math.floor(res.timestamp.getTime() / 1000)).toBe(1795936251);

    const ts = Object.fromEntries(res.timeSeriesMetrics.map((m) => [m.metricName, m.value]));
    const states = Object.fromEntries(res.stateMetrics.map((m) => [m.metricName, m.value]));

    expect(ts.emeter_0_power).toBe(845.7);
    expect(ts.emeter_1_power).toBe(38.3);
    expect(ts.emeter_0_voltage).toBe(232.7);
    expect(ts.emeter_1_voltage).toBe(231.9);
    expect(ts.emeter_0_current).toBe(3.918);
    expect(ts.emeter_1_frequency).toBe(50);

    expect(states.emeter_0_power).toBe(845.7);
    expect(states.emeter_1_power).toBe(38.3);

    // El factor de potència es ignora i el JSON cru no s'ha de guardar
    expect(ts.emeter_0_pf).toBeUndefined();
    expect(ts.emeter_1_pf).toBeUndefined();
    expect(ts.events_rpc).toBeUndefined();
    expect(states.events_rpc).toBeUndefined();
  });

  test('Shelly EM Gen3: NotifyStatus comptadors em1data:0/em1data:1', () => {
    const payload = JSON.stringify({
      src: 'shellyemg3-ES9999999999999998XX00',
      dst: 'shellyemg3-ES9999999999999998XX00/events',
      method: 'NotifyStatus',
      params: {
        ts: 1795936250.962,
        'em1data:0': {
          total_act_energy: 12346.61,
          total_act_ret_energy: 0
        },
        'em1data:1': {
          total_act_energy: 6789.31,
          total_act_ret_energy: 0
        }
      }
    });

    const res = normalize(
      'shellies/balenya/shellyemg3/ES9999999999999998XX00/events/rpc',
      payload
    );

    expect(res).not.toBeNull();
    expect(res.deviceId).toBe('ES9999999999999998XX00');
    expect(res.deviceType).toBe('SHELLY_SHELLYEM');

    const ts = Object.fromEntries(res.timeSeriesMetrics.map((m) => [m.metricName, m.value]));
    const states = Object.fromEntries(res.stateMetrics.map((m) => [m.metricName, m.value]));

    expect(ts.emeter_0_total).toBe(12346.61);
    expect(ts.emeter_1_total).toBe(6789.31);
    expect(ts.emeter_0_total_returned).toBe(0);
    expect(ts.emeter_1_total_returned).toBe(0);

    expect(states.emeter_0_total).toBe(12346.61);
    expect(states.emeter_1_total).toBe(6789.31);

    expect(ts.events_rpc).toBeUndefined();
    expect(states.events_rpc).toBeUndefined();
  });

  test('generador: device_id = codi, ENERGY_GENERATOR, nodada ignorada', () => {
    const payload = JSON.stringify({
      voltatge: 230,
      potenciaFotovoltaica: 0,
      e_total_fotovoltaica: 179334.5,
      e_total_dia_fotovoltaica: 0,
      nodada1: 0,
      timestamp: '2026-10-11T04:23:06.720Z'
    });
    const res = normalize('balenya/Generacio-simulada', payload);

    expect(res.deviceId).toBe('simulada');
    expect(res.deviceType).toBe('ENERGY_GENERATOR');

    const tsNames = res.timeSeriesMetrics.map((m) => m.metricName);
    expect(tsNames).toContain('e_total_fotovoltaica');
    expect(tsNames).toContain('potenciaFotovoltaica');
    expect(tsNames).not.toContain('nodada1');

    const stateNames = res.stateMetrics.map((m) => m.metricName);
    expect(stateNames).toContain('e_total_dia_fotovoltaica');
  });
});
