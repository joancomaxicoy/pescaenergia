const logger = require('../../utils/logger');
const configLoader = require('../../utils/configLoader');
const { getDeviceTypeFromTopic, classifyMetric, isTimeSeriesMetric, isStateMetric, isIgnoredMetric } = require('../../config/device-metrics-config');

class NormalizerService {
  constructor() {
    this.parsers = new Map();
    this.dynamicParsers = new Map();
    this.dynamicPatterns = [];
    this.setupStaticParsers();
    this.setupDynamicParsers();
    
    // Estadísticas
    this.stats = {
      messagesProcessed: 0,
      messagesNormalized: 0,
      messagesSkipped: 0,
      messagesErrored: 0,
      parserStats: new Map()
    };
  }

  /**
   * Configura los parsers estáticos para tipos de topics fijos
   */
  setupStaticParsers() {
    // Shelly EM Gen3 - Els events arriben en un JSON RPC al topic events/rpc.
    // Ha d'anar registrat ABANS del parser genèric de shellies (Map s'itera
    // en ordre d'inserció i el genèric capturaria el topic).
    this.parsers.set(
      /^shellies\/(?:(?:[^/]+)\/)*shellyemg3\/(ES[A-Z0-9]{20})\/events\/rpc$/i,
      this.parseShellyGen3Rpc.bind(this)
    );

    // Dispositivos Shelly - Cualquier métrica de forma dinámica
    this.parsers.set(
      /^shellies\/(.+)$/,
      this.parseShelly.bind(this)
    );

    // Datos de consumo por CUPS
    this.parsers.set(
      /^ConsumCups\/(.+)$/,
      this.parseConsumCups.bind(this)
    );

    // Parser genérico para PLUGs - Cualquier prefijo + CUPS válido
    this.parsers.set(
      /^([^\/]+)\/(ES[A-Z0-9]{20})(?:\/(.*))?$/i,
      this.parseGenericPlug.bind(this)
    );

    logger.info('Parsers estáticos configurados', { 
      totalStaticParsers: this.parsers.size 
    });
  }

  /**
   * Configura los parsers dinámicos basándose en la configuración YAML
   */
  setupDynamicParsers() {
    try {
      this.dynamicParsers.clear();
      this.dynamicPatterns = [];
      const generators = configLoader.getActiveGenerators();

      for (const generator of generators) {
        const topics = (generator.topics && generator.topics.length)
          ? generator.topics
          : (generator.topic ? [generator.topic] : []);
        for (const t of topics) {
          if (t && !/[+#]/.test(t)) {
            this.dynamicParsers.set(t, {
              id: generator.id,
              name: generator.name,
              parser: this.parseEnergyGenerator.bind(this)
            });
          }
        }
        if (generator.topic_pattern) {
          try {
            const re = new RegExp(generator.topic_pattern);
            this.dynamicPatterns.push({
              re,
              id: generator.id,
              name: generator.name,
              parser: this.parseEnergyGenerator.bind(this)
            });
          } catch (e) {
            logger.warn('topic_pattern inválido en generador', { id: generator.id, pattern: generator.topic_pattern, error: e.message });
          }
        }
      }

      logger.info('Parsers dinámicos configurados', {
        totalDynamicParsers: this.dynamicParsers.size,
        totalDynamicPatterns: this.dynamicPatterns.length,
        generators: generators.map(g => ({ id: g.id, topic: g.topic, topic_pattern: g.topic_pattern }))
      });

    } catch (error) {
      logger.error('Error configurando parsers dinámicos:', error);
    }
  }

  /**
   * Recarga los parsers dinámicos (útil cuando cambia la configuración)
   */
  reloadDynamicParsers() {
    logger.info('Recargando parsers dinámicos...');
    this.setupDynamicParsers();
  }

  /**
   * Normaliza un mensaje MQTT
   * @param {Object} messageData - Datos del mensaje MQTT
   * @returns {Object|null} - Objeto normalizado o null si no se puede procesar
   */
  normalize(messageData) {
    this.stats.messagesProcessed++;

    try {
      const { topic, payload, timestamp } = messageData;

      // Primero buscar en parsers dinámicos exactos (generadores)
      let dynamicParser = this.dynamicParsers.has(topic) ? this.dynamicParsers.get(topic) : null;
      // Si no hay coincidencia exacta, probar patrones (regex)
      if (!dynamicParser && this.dynamicPatterns && this.dynamicPatterns.length) {
        const matched = this.dynamicPatterns.find(p => {
          try { return p.re.test(topic); } catch (e) { return false; }
        });
        if (matched) dynamicParser = matched;
      }
      if (dynamicParser) {
        const parserName = `dynamic_${dynamicParser.id}`;

        // Actualizar estadísticas del parser
        this.updateParserStats(parserName);

        const result = dynamicParser.parser(dynamicParser, payload, timestamp);

        if (result) {
          this.stats.messagesNormalized++;

          // Clasificar métricas en estados y series temporales
          const classifiedResult = this.classifyMetrics(result);

          logger.debug('Mensaje normalizado (dinámico)', {
            topic,
            generatorId: dynamicParser.id,
            deviceId: result.deviceId,
            metricsCount: result.metrics?.length || 0,
            stateMetrics: classifiedResult.stateMetrics.length,
            timeSeriesMetrics: classifiedResult.timeSeriesMetrics.length
          });
          return classifiedResult;
        } else {
          this.stats.messagesSkipped++;
          logger.debug('Mensaje omitido por parser dinámico', { topic, generator: dynamicParser.id });
          return null;
        }
      }

      // Luego buscar en parsers estáticos
      for (const [pattern, parser] of this.parsers) {
        const match = topic.match(pattern);
        if (match) {
          const parserName = parser.name || 'unknown';
          
          // Actualizar estadísticas del parser
          this.updateParserStats(parserName);

          const result = parser(match, payload, timestamp, topic);
          
          if (result) {
            this.stats.messagesNormalized++;
            
            // Clasificar métricas en estados y series temporales
            const classifiedResult = this.classifyMetrics(result);
            
            logger.debug('Mensaje normalizado (estático)', { 
              topic, 
              deviceId: result.deviceId,
              metricsCount: result.metrics?.length || 0,
              stateMetrics: classifiedResult.stateMetrics.length,
              timeSeriesMetrics: classifiedResult.timeSeriesMetrics.length
            });
            return classifiedResult;
          } else {
            this.stats.messagesSkipped++;
            logger.debug('Mensaje omitido por parser estático', { topic, parser: parserName });
            return null;
          }
        }
      }

      // No se encontró parser
      this.stats.messagesSkipped++;
      logger.debug('No se encontró parser para el topic', { topic });
      return null;

    } catch (error) {
      this.stats.messagesErrored++;
      logger.error('Error normalizando mensaje', { 
        topic: messageData.topic,
        error: error.message 
      });
      return null;
    }
  }

  /**
   * Actualiza las estadísticas de un parser
   */
  updateParserStats(parserName) {
    if (!this.stats.parserStats.has(parserName)) {
      this.stats.parserStats.set(parserName, 0);
    }
    this.stats.parserStats.set(parserName, this.stats.parserStats.get(parserName) + 1);
  }

  /**
   * Parser per als events RPC del Shelly EM Gen3.
   *
   * El dispositiu publica tot l'estat en un sol JSON a `.../events/rpc`:
   *   { method: 'NotifyStatus', params: { ts, 'em1:0': {...}, 'em1data:0': {...} } }
   *
   * - `em1:N`     -> valors instantanis (act_power, voltage, current, freq, pf)
   * - `em1data:N` -> comptadors acumulats (total_act_energy, total_act_ret_energy)
   *
   * Es tradueixen als mateixos noms que feia servir el Shelly EM antic
   * (`emeter_N_power`, `emeter_N_total`, ...) perquè la resta del programa
   * (buffer, BD, MemoryCache, dashboard i balanç) no hagi de canviar.
   */
  parseShellyGen3Rpc(match, payload, timestamp) {
    const [, cups] = match;

    let data;
    try {
      data = JSON.parse(payload);
    } catch (error) {
      logger.debug('Payload Gen3 no és JSON vàlid', { cups, error: error.message });
      return null;
    }

    if (!data || typeof data !== 'object' || !data.params || typeof data.params !== 'object') {
      return null;
    }

    const metrics = [];

    const addMetric = (name, value, unit, index) => {
      if (typeof value === 'number' && !isNaN(value)) {
        metrics.push({ name, value, unit, index });
      }
    };

    for (const [key, component] of Object.entries(data.params)) {
      // Suporta em:0 / em1:0 (instantani) i emdata:0 / em1data:0 (comptadors)
      const componentMatch = key.match(/^(em1?data|em1?):(\d+)$/i);
      if (!componentMatch || !component || typeof component !== 'object') {
        continue;
      }

      const componentName = componentMatch[1].toLowerCase();
      const index = parseInt(componentMatch[2], 10);

      if (componentName.endsWith('data')) {
        addMetric(`emeter_${index}_total`, component.total_act_energy, 'Wh', index);
        addMetric(`emeter_${index}_total_returned`, component.total_act_ret_energy, 'Wh', index);
      } else {
        addMetric(`emeter_${index}_power`, component.act_power, 'W', index);
        addMetric(`emeter_${index}_voltage`, component.voltage, 'V', index);
        addMetric(`emeter_${index}_current`, component.current, 'A', index);
        addMetric(`emeter_${index}_frequency`, component.freq, 'Hz', index);
        addMetric(`emeter_${index}_pf`, component.pf, 'ratio', index);
      }
    }

    if (metrics.length === 0) {
      return null;
    }

    const eventTs = Number(data.params.ts);
    const eventTimestamp = Number.isFinite(eventTs)
      ? new Date(eventTs * 1000)
      : new Date(timestamp);

    logger.debug('Mensaje Gen3 normalizado', {
      cups,
      metricsCount: metrics.length,
      ts: data.params.ts
    });

    return {
      deviceId: cups,
      deviceType: 'SHELLY_SHELLYEM',
      timestamp: eventTimestamp,
      metrics
    };
  }

  /**
   * Parser universal para dispositivos Shelly - Maneja cualquier métrica dinámicamente
   */
  parseShelly(match, payload, timestamp, fullTopic) {
    const [, topicPath] = match;

    // Estructures suportades:
    //   {deviceName}/{CUPS}/emeter/0/{metric}          (p. ex. shellyem/ES003.../...)
    //   balenya/{deviceName}/{CUPS}/emeter/0/{metric}  (namespace nou)
    //   balenyaem/{CUPS}/emeter/0/{metric}             (nom antic del mateix comptador)
    //   shellyem/{DEVICE_ID}/...                       (antics, sense CUPS)
    //   announce (global)
    const topicParts = topicPath.split('/');

    let deviceId, deviceType, metricInfo;

    if (topicParts[0] === 'announce') {
      // Topic global de announce
      try {
        const data = JSON.parse(payload);
        deviceId = data.id || 'unknown';
        deviceType = 'SHELLY_ANNOUNCE';
        metricInfo = {
          name: 'device_announce',
          value: payload,
          unit: 'json'
        };
      } catch (error) {
        return null;
      }
    } else {
      // Localitzar el CUPS dins del topic (primer segment amb format de CUPS).
      // Això permet ignorar el namespace opcional (`balenya/`) i el nom del
      // dispositiu (`shellyem`, `balenyaem`, `BombaDepuradora`, ...).
      const cupsIdx = topicParts.findIndex((part) => this.isValidCups(part));

      if (cupsIdx >= 1) {
        const cups = topicParts[cupsIdx].trim();
        const deviceName = topicParts[cupsIdx - 1].trim();
        const subtopicParts = topicParts.slice(cupsIdx + 1);

        // Identitat del dispositiu segons el nom que apareix just abans del CUPS
        const poolTypes = {
          BombaDepuradora: 'SHELLY_BOMBADEPURADORA',
          BombaNet: 'SHELLY_BOMBANETEJA',
          CloradorSali: 'SHELLY_CLORADORSALI'
        };

        if (deviceName === 'shellyem' || deviceName === 'balenyaem' || deviceName === 'shellyemg3') {
          // `balenyaem` és el nom antic del mateix comptador Shelly EM
          // `shellyemg3` és el Shelly EM Gen3 (events RPC)
          deviceId = cups;
          deviceType = 'SHELLY_SHELLYEM';
        } else if (poolTypes[deviceName]) {
          deviceId = `${deviceName}/${cups}`;
          deviceType = poolTypes[deviceName];
        } else {
          deviceId = `${deviceName}/${cups}`;
          deviceType = `SHELLY_${deviceName.toUpperCase()}`;
        }

        if (subtopicParts.length === 0) {
          // {deviceName}/{CUPS} (sense subtopic)
          metricInfo = {
            name: 'device_info',
            value: payload,
            unit: 'string'
          };
        } else {
          // Subtopics com emeter/0/power, relay/0, online, etc.
          metricInfo = this.parseShellySubtopic(subtopicParts.join('/'), payload);
        }
      } else if (topicParts.length >= 2) {
        // Fallback llegat (sense CUPS): {tipus}/{id}[/subtopic]
        const shellyType = topicParts[0];
        const poolTypes = ['BombaDepuradora', 'BombaNet', 'CloradorSali'];
        deviceId = poolTypes.includes(shellyType)
          ? `${shellyType}/${topicParts[1].trim()}`
          : topicParts[1].trim();
        deviceType = `SHELLY_${shellyType.toUpperCase()}`;

        if (topicParts.length === 2) {
          metricInfo = {
            name: 'device_info',
            value: payload,
            unit: 'string'
          };
        } else {
          metricInfo = this.parseShellySubtopic(topicParts.slice(2).join('/'), payload);
        }
      } else {
        return null;
      }
    }

    if (!metricInfo) {
      return null;
    }

    return {
      deviceId,
      deviceType,
      timestamp: new Date(timestamp),
      metrics: [metricInfo]
    };
  }

  /**
   * Parsea subtopics de Shelly de forma dinámica
   */
  parseShellySubtopic(subtopic, payload) {
    const parts = subtopic.split('/');
    
    // Intentar parsear como número primero
    let value = payload;
    const numericValue = parseFloat(payload);
    if (!isNaN(numericValue)) {
      value = numericValue;
    } else if (payload.toLowerCase() === 'true' || payload.toLowerCase() === 'false') {
      value = payload.toLowerCase() === 'true' ? 1 : 0;
    } else if (payload.toLowerCase() === 'on' || payload.toLowerCase() === 'off') {
      value = payload.toLowerCase() === 'on' ? 1 : 0;
    } else {
      // Intentar parsear como JSON
      try {
        const jsonData = JSON.parse(payload);
        value = jsonData;
      } catch (error) {
        // Mantener como string
        value = payload;
      }
    }

    // Crear nombre de métrica basado en el subtopic
    const metricName = parts.join('_');
    
    // Determinar unidad basada en el nombre y valor
    let unit = this.determineUnit(metricName, value);
    
    // Agregar información adicional si es un subtopic estructurado
    const metricInfo = {
      name: metricName,
      value: value,
      unit: unit
    };

    // Agregar índices si están presentes (ej: emeter/0/power)
    if (parts.length >= 2 && !isNaN(parseInt(parts[1]))) {
      metricInfo.index = parseInt(parts[1]);
    }

    return metricInfo;
  }

  /**
   * Verifica si un string es una dirección IP válida
   * @param {string} str - String a verificar
   * @returns {boolean}
   */
  isIpAddress(str) {
    // Regex simple para IPv4
    const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
    return ipv4Regex.test(str);
  }

  /**
   * Determina la unidad basándose en el nombre de la métrica y su valor
   */
  determineUnit(metricName, value) {
    const lowerName = metricName.toLowerCase();
    
    // Unidades basadas en nombres conocidos
    if (lowerName.includes('power')) return 'W';
    if (lowerName.includes('voltage')) return 'V';
    if (lowerName.includes('current') || lowerName.includes('intensitat')) return 'A';
    if (lowerName.includes('frequency') || lowerName.includes('frequencia')) return 'Hz';
    if (lowerName.includes('energy') || lowerName.includes('total')) return 'Wh';
    if (lowerName.includes('reactive')) return 'VAR';
    if (lowerName.includes('pf') || lowerName.includes('factor')) return 'ratio';
    if (lowerName.includes('temperature') || lowerName.includes('temp')) return 'C';
    
    // Unidades basadas en el tipo de valor
    if (typeof value === 'boolean' || value === 0 || value === 1) {
      if (lowerName.includes('online') || lowerName.includes('relay') || lowerName.includes('switch')) {
        return 'boolean';
      }
    }
    
    if (typeof value === 'object') return 'json';
    if (typeof value === 'string' && isNaN(parseFloat(value))) return 'string';
    if (typeof value === 'number') return 'numeric';
    
    return 'unknown';
  }

  /**
   * Parser para datos de consumo por CUPS
   */
  parseConsumCups(match, payload, timestamp) {
    const [, cups] = match;

    try {
      const data = JSON.parse(payload);
      const metrics = [];

      // Procesar todos los campos del JSON dinámicamente
      for (const [key, value] of Object.entries(data)) {
        if (typeof value === 'number') {
          let normalizedValue = value;
          let unit = 'numeric';
          
          // Convertir kW a W si es potencia
          if (key.toLowerCase().includes('potencia') && value < 100) {
            normalizedValue = value * 1000;
            unit = 'W';
          } else if (key.toLowerCase().includes('voltatge') || key.toLowerCase().includes('voltage')) {
            unit = 'V';
          } else if (key.toLowerCase().includes('intensitat') || key.toLowerCase().includes('current')) {
            unit = 'A';
          } else if (key.toLowerCase().includes('frequencia') || key.toLowerCase().includes('frequency')) {
            unit = 'Hz';
          }

          metrics.push({
            name: key,
            value: normalizedValue,
            unit: unit
          });
        }
      }

      if (metrics.length === 0) {
        return null;
      }

      return {
        deviceId: cups,
        deviceType: 'CIRCUTOR',
        timestamp: new Date(timestamp),
        metrics
      };

    } catch (error) {
      logger.warn('Error parseando JSON de ConsumCups', { cups, payload, error: error.message });
      return null;
    }
  }

  /**
   * Parser universal para PLUGs (incluyendo ACS)
   * Maneja tanto valores simples como JSONs complejos de status
   */
  parseAcs(match, payload, timestamp, fullTopic) {
    const [, acsPath] = match;
    const pathParts = acsPath.split('/');
    
    if (pathParts.length < 1) {
      return null;
    }

    // Para dispositivos PLUG, el deviceId debe incluir el prefijo completo
    // Ejemplo: acs/ES0031446458360006JY0F/status/switch:0 -> deviceId = "acs/ES0031446458360006JY0F"
    // El deviceId se construye desde el topic original, no del path parseado
    const topicParts = fullTopic.split('/');
    const deviceId = topicParts.length >= 2 ? `${topicParts[0]}/${topicParts[1]}` : topicParts[0];
    const subtopic = pathParts.slice(1).join('/');
    
    // Determinar el tipo de dispositivo usando la nueva función
    const deviceType = getDeviceTypeFromTopic(fullTopic);
    
    let metrics = [];
    
    try {
      // Intentar parsear como JSON primero
      const data = JSON.parse(payload);
      
      // Si es un JSON complejo (como el status de un PLUG), extraer métricas anidadas
      if (typeof data === 'object' && data !== null) {
        metrics = this.extractNestedMetrics(data, subtopic.replace(/\//g, '_'));
      } else {
        // JSON simple, tratar como una sola métrica
        metrics.push({
          name: subtopic.replace(/\//g, '_'),
          value: data,
          unit: this.determineUnit(subtopic, data)
        });
      }
    } catch (error) {
      // Si no es JSON, tratar como valor simple
      let value = payload;
      if (!isNaN(parseFloat(payload))) {
        value = parseFloat(payload);
      } else if (payload.toLowerCase() === 'true' || payload.toLowerCase() === 'false') {
        value = payload.toLowerCase() === 'true';
      }
      
      metrics.push({
        name: subtopic.replace(/\//g, '_'),
        value: value,
        unit: this.determineUnit(subtopic, value)
      });
    }

    if (metrics.length === 0) {
      return null;
    }

    return {
      deviceId,
      deviceType,
      timestamp: new Date(timestamp),
      metrics
    };
  }

  /**
   * Extrae métricas de objetos JSON anidados (para PLUGs)
   * @param {Object} data - Objeto JSON a procesar
   * @param {string} prefix - Prefijo para los nombres de métricas
   * @returns {Array} - Array de métricas extraídas
   */
  extractNestedMetrics(data, prefix = '') {
    const metrics = [];
    
    const processObject = (obj, currentPrefix) => {
      for (const [key, value] of Object.entries(obj)) {
        const metricName = currentPrefix ? `${currentPrefix}_${key}` : key;
        
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
          // Objeto anidado, procesar recursivamente
          processObject(value, metricName);
        } else if (Array.isArray(value)) {
          // Array, procesar elementos si son primitivos
          value.forEach((item, index) => {
            if (typeof item !== 'object') {
              metrics.push({
                name: `${metricName}_${index}`,
                value: item,
                unit: this.determineUnit(`${metricName}_${index}`, item)
              });
            }
          });
        } else {
          // Valor primitivo
          let processedValue = value;
          
          // Convertir strings booleanos a boolean
          if (typeof value === 'string') {
            if (value.toLowerCase() === 'true') {
              processedValue = true;
            } else if (value.toLowerCase() === 'false') {
              processedValue = false;
            } else if (this.isIpAddress(value)) {
              // Mantener direcciones IP como strings
              processedValue = value;
            } else if (!isNaN(parseFloat(value))) {
              processedValue = parseFloat(value);
            }
          }
          
          metrics.push({
            name: metricName,
            value: processedValue,
            unit: this.determineUnit(metricName, processedValue)
          });
        }
      }
    };
    
    processObject(data, prefix);
    return metrics;
  }

  /**
   * Parser genérico para PLUGs - Cualquier prefijo + CUPS válido
   * Maneja topics como: endoll1/ES0031446458360006JY0F/status/switch:0
   */
  parseGenericPlug(match, payload, timestamp, fullTopic) {
    const [, prefix, cups, subtopic] = match;
    
    // Validar que el CUPS sea válido (ya validado por la regex, pero doble verificación)
    if (!this.isValidCups(cups)) {
      logger.debug('CUPS inválido en topic genérico', { fullTopic, cups });
      return null;
    }

    // Construir el deviceId como prefijo/cups
    const deviceId = `${prefix}/${cups}`;
    
    // Determinar el tipo de dispositivo (siempre PLUG para este parser)
    const deviceType = 'PLUG';
    
    let metrics = [];
    
    if (!subtopic) {
      // Topic sin subtopic (ej: endoll1/ES0031446458360006JY0F)
      // Tratar el payload como información general del dispositivo
      metrics.push({
        name: 'device_info',
        value: payload,
        unit: this.determineUnit('device_info', payload)
      });
    } else {
      // Topic con subtopic (ej: endoll1/ES0031446458360006JY0F/status/switch:0)
      try {
        // Intentar parsear como JSON primero
        const data = JSON.parse(payload);
        
        // Si es un JSON complejo, extraer métricas anidadas
        if (typeof data === 'object' && data !== null) {
          metrics = this.extractNestedMetrics(data, subtopic.replace(/\//g, '_'));
        } else {
          // JSON simple, tratar como una sola métrica
          metrics.push({
            name: subtopic.replace(/\//g, '_'),
            value: data,
            unit: this.determineUnit(subtopic, data)
          });
        }
      } catch (error) {
        // Si no es JSON, tratar como valor simple
        let value = payload;
        if (!isNaN(parseFloat(payload))) {
          value = parseFloat(payload);
        } else if (payload.toLowerCase() === 'true' || payload.toLowerCase() === 'false') {
          value = payload.toLowerCase() === 'true';
        } else if (payload.toLowerCase() === 'on' || payload.toLowerCase() === 'off') {
          value = payload.toLowerCase() === 'on';
        }
        
        metrics.push({
          name: subtopic.replace(/\//g, '_'),
          value: value,
          unit: this.determineUnit(subtopic, value)
        });
      }
    }

    if (metrics.length === 0) {
      return null;
    }

    logger.debug('Mensaje parseado por parser genérico PLUG', {
      fullTopic,
      deviceId,
      prefix,
      cups,
      subtopic,
      metricsCount: metrics.length
    });

    return {
      deviceId,
      deviceType,
      timestamp: new Date(timestamp),
      metrics
    };
  }

  /**
   * Valida si un string es un CUPS español válido
   * @param {string} cups - String a validar
   * @returns {boolean}
   */
  isValidCups(cups) {
    // CUPS español: ES + 20 caracteres alfanuméricos
    // Formato real: ES + 20 caracteres (dígitos y letras)
    return /^ES[A-Z0-9]{20}$/i.test(cups);
  }

  /**
   * Parser dinámico para generadores de energía
   */
  parseEnergyGenerator(generatorConfig, payload, timestamp) {
    try {
      const data = JSON.parse(payload);
      const metrics = [];

      // Procesar todos los campos del JSON dinámicamente
      for (const [key, value] of Object.entries(data)) {
        if (typeof value === 'number') {
          let normalizedValue = value;
          let unit = 'numeric';
          
          // Convertir kW a W si parece ser potencia
          if (key.toLowerCase().includes('potencia') && value < 100) {
            normalizedValue = value * 1000;
            unit = 'W';
          } else {
            unit = this.determineUnit(key, value);
          }

          metrics.push({
            name: key,
            value: normalizedValue,
            unit: unit
          });
        }
      }

      if (metrics.length === 0) {
        logger.debug('No se encontraron campos numéricos en generador', { 
          generatorId: generatorConfig.id,
          payload: payload.substring(0, 100)
        });
        return null;
      }

      return {
        deviceId: generatorConfig.id,
        deviceType: 'ENERGY_GENERATOR',
        generatorName: generatorConfig.name,
        timestamp: new Date(timestamp),
        metrics
      };

    } catch (error) {
      logger.warn('Error parseando JSON de generador de energía', { 
        generatorId: generatorConfig.id,
        payload: payload.substring(0, 100), 
        error: error.message 
      });
      return null;
    }
  }

  /**
   * Clasifica las métricas en estados y series temporales
   * @param {Object} normalizedData - Datos normalizados del parser
   * @returns {Object} - Objeto con stateMetrics y timeSeriesMetrics separados
   */
  classifyMetrics(normalizedData) {
    const { deviceId, deviceType, timestamp, metrics, generatorName } = normalizedData;
    
    const stateMetrics = [];
    const timeSeriesMetrics = [];
    const ignoredMetrics = [];
    
    for (const metric of metrics) {
      const { name: metricName, value, unit } = metric;
      
      // Ignoradas → skip
      if (isIgnoredMetric(deviceType, metricName)) {
        ignoredMetrics.push(metricName);
        continue;
      }
      
      const isTS = isTimeSeriesMetric(deviceType, metricName);
      const isST = isStateMetric(deviceType, metricName);
      
      // Timeseries: añadir si es numérico
      if (isTS && typeof value === 'number' && !isNaN(value)) {
        timeSeriesMetrics.push({ metricName, value, unit, deviceType });
      }
      
      // State: añadir siempre
      if (isST) {
        stateMetrics.push({ metricName, value, unit, deviceType });
      }
      
      // Desconocidas
      if (!isTS && !isST) {
        if (typeof value === 'number' && !isNaN(value)) {
          timeSeriesMetrics.push({ metricName, value, unit, deviceType });
        } else {
          stateMetrics.push({ metricName, value, unit, deviceType });
        }
      }
    }
    
    // Log del resumen de clasificación
    if (ignoredMetrics.length > 0) {
      logger.debug('Métricas ignoradas según configuración', {
        deviceId,
        deviceType,
        ignoredMetrics
      });
    }
    
    return {
      deviceId,
      deviceType,
      timestamp,
      generatorName,
      stateMetrics,
      timeSeriesMetrics,
      // Mantener métricas originales para compatibilidad
      metrics
    };
  }

  /**
   * Obtiene las estadísticas del normalizador
   */
  getStats() {
    return {
      ...this.stats,
      parserStats: Object.fromEntries(this.stats.parserStats),
      successRate: this.stats.messagesProcessed > 0 
        ? (this.stats.messagesNormalized / this.stats.messagesProcessed * 100).toFixed(2) + '%'
        : '0%',
      totalParsers: this.parsers.size + this.dynamicParsers.size + (this.dynamicPatterns ? this.dynamicPatterns.length : 0)
    };
  }

  /**
   * Resetea las estadísticas
   */
  resetStats() {
    this.stats = {
      messagesProcessed: 0,
      messagesNormalized: 0,
      messagesSkipped: 0,
      messagesErrored: 0,
      parserStats: new Map()
    };
    logger.info('Estadísticas del normalizador reseteadas');
  }
}

module.exports = NormalizerService;
