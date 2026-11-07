const yaml = require('yaml');
const fs = require('fs');
const path = require('path');
const logger = require('./logger');

class ConfigLoader {
  constructor() {
    this.energyGeneratorsPath = path.join(__dirname, '../config/energy-generators.yml');
    this.lastModified = null;
    this.cachedConfig = null;
  }

  /**
   * Carga la configuración de generadores de energía desde el archivo YAML
   * @returns {Object} Configuración de generadores
   */
  loadEnergyGenerators() {
    try {
      const stats = fs.statSync(this.energyGeneratorsPath);
      
      // Si el archivo no ha cambiado, devolver la configuración cacheada
      if (this.lastModified && stats.mtime <= this.lastModified && this.cachedConfig) {
        return this.cachedConfig;
      }

      const fileContent = fs.readFileSync(this.energyGeneratorsPath, 'utf8');
      const config = yaml.parse(fileContent);
      
      // Actualizar cache
      this.lastModified = stats.mtime;
      this.cachedConfig = config;
      
      logger.info('Configuración de generadores de energía cargada', { 
        generators: Object.keys(config).length,
        path: this.energyGeneratorsPath 
      });
      
      return config;
    } catch (error) {
      logger.error('Error cargando configuración de generadores:', error);
      throw error;
    }
  }

  /**
   * Extrae los topics MQTT de los generadores activos
   * @returns {Array<string>} Array de topics MQTT
   */
  getActiveGeneratorTopics() {
    try {
      const config = this.loadEnergyGenerators();

      const activeTopics = [];
      for (const [key, value] of Object.entries(config || {})) {
        if (!value || value.active !== true) continue;
        const topics = Array.isArray(value.mqtt_topics)
          ? value.mqtt_topics
          : [value.mqtt_topic];
        for (const t of topics) {
          if (t) activeTopics.push(t);
        }
        // Si se define un topic_pattern que es un topic MQTT válido con wildcards, suscribirse también
        if (value.topic_pattern && /[+#]/.test(value.topic_pattern)) {
          activeTopics.push(value.topic_pattern);
        }
      }

      logger.debug('Topics de generadores activos extraídos', {
        topics: activeTopics,
        count: activeTopics.length
      });

      return activeTopics;
    } catch (error) {
      logger.error('Error extrayendo topics de generadores activos:', error);
      return [];
    }
  }

  /**
   * Obtiene información detallada de todos los generadores activos
   * @returns {Array<Object>} Array de objetos con información de generadores
   */
  getActiveGenerators() {
    try {
      const config = this.loadEnergyGenerators();

      const activeGenerators = Object.entries(config || {})
        .filter(([key, value]) => value && value.active === true)
        .map(([key, value]) => ({
          id: key,
          name: value.name,
          topic: value.mqtt_topic,
          topics: Array.isArray(value.mqtt_topics) ? value.mqtt_topics : (value.mqtt_topic ? [value.mqtt_topic] : []),
          topic_pattern: value.topic_pattern || null,
          scale: (typeof value.scale === 'number') ? value.scale : 1,
          power_unit: (value.power_unit === 'W' || value.power_unit === 'kW') ? value.power_unit : 'kW',
          active: value.active
        }));

      logger.debug('Generadores activos obtenidos', {
        generators: activeGenerators.length
      });

      return activeGenerators;
    } catch (error) {
      logger.error('Error obteniendo generadores activos:', error);
      return [];
    }
  }

  /**
   * Obtiene la scale (factor) de un generador. Default 1 si no está definida.
   * @param {string} code - Código del generador
   * @returns {number}
   */
  getGeneratorScale(code) {
    try {
      const config = this.loadEnergyGenerators();
      const g = config && config[code];
      return (g && typeof g.scale === 'number') ? g.scale : 1;
    } catch (error) {
      logger.error('Error obteniendo scale del generador:', error);
      return 1;
    }
  }

  /**
   * Obtiene la unidad de potencia de un generador ('kW' o 'W'). Default 'kW'.
   * @param {string} code - Código del generador
   * @returns {string}
   */
  getGeneratorPowerUnit(code) {
    try {
      const config = this.loadEnergyGenerators();
      const g = config && config[code];
      const unit = g && g.power_unit;
      return (unit === 'W' || unit === 'kW') ? unit : 'kW';
    } catch (error) {
      logger.error('Error obteniendo power_unit del generador:', error);
      return 'kW';
    }
  }

  /**
   * Resuelve el generador (config) a partir del topic MQTT.
   * Soporta coincidencia exacta y, si se define, topic_pattern (RegExp).
   * @param {string} topic - Topic MQTT
   * @returns {Object|null} - { code, config } o null
   */
  getGeneratorByTopic(topic) {
    try {
      const config = this.loadEnergyGenerators();
      // Coincidencia exacta primero
      for (const [code, g] of Object.entries(config || {})) {
        if (!g || g.active !== true) continue;
        const topics = Array.isArray(g.mqtt_topics) ? g.mqtt_topics : [g.mqtt_topic];
        if (topics.filter(Boolean).includes(topic)) {
          return { code, config: g };
        }
      }
      // Patrones (regex) si se definen
      for (const [code, g] of Object.entries(config || {})) {
        if (!g || g.active !== true) continue;
        if (g.topic_pattern) {
          try {
            const re = new RegExp(g.topic_pattern);
            if (re.test(topic)) {
              return { code, config: g };
            }
          } catch (e) {
            logger.warn('topic_pattern inválido en generador', { code, pattern: g.topic_pattern, error: e.message });
          }
        }
      }
      return null;
    } catch (error) {
      logger.error('Error resolviendo generador por topic:', error);
      return null;
    }
  }

  /**
   * Verifica si el archivo de configuración ha cambiado
   * @returns {boolean} True si ha cambiado
   */
  hasConfigChanged() {
    try {
      const stats = fs.statSync(this.energyGeneratorsPath);
      return !this.lastModified || stats.mtime > this.lastModified;
    } catch (error) {
      logger.error('Error verificando cambios en configuración:', error);
      return false;
    }
  }

  /**
   * Fuerza la recarga de la configuración
   */
  forceReload() {
    this.lastModified = null;
    this.cachedConfig = null;
    logger.info('Forzando recarga de configuración de generadores');
  }
}

// Singleton instance
const configLoader = new ConfigLoader();

module.exports = configLoader;
