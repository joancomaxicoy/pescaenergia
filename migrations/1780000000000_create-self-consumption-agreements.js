/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const up = (pgm) => {
  // Taula d'acords legals d'autoconsum compartit (RD 244/2019)
  pgm.createTable('self_consumption_agreements', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('uuid_generate_v4()'),
    },
    plant_cau: {
      type: 'text',
      notNull: true,
      comment: 'Codi d\'Autoconsum (CAU) de la planta',
    },
    plant_owner_name: {
      type: 'text',
      notNull: true,
      comment: 'Nom legal del productor/titular de la planta',
    },
    plant_owner_nif: {
      type: 'text',
      notNull: true,
      comment: 'NIF/CIF del productor/titular',
    },
    plant_owner_address: {
      type: 'text',
      notNull: true,
      comment: 'Adreça del productor/titular',
    },
    plant_owner_email: {
      type: 'text',
      notNull: true,
      comment: 'Email de contacte del productor/titular',
    },
    plant_power_kwp: {
      type: 'decimal(10,2)',
      notNull: true,
      comment: 'Potència instalada en kWp',
    },
    plant_commission_year: {
      type: 'integer',
      notNull: true,
      comment: 'Any de posada en marxa',
    },
    modality: {
      type: 'text',
      notNull: true,
      comment: 'amb_excedents o sense_excedents',
    },
    distribution_criterion: {
      type: 'text',
      notNull: true,
      comment: 'Criteri de repartiment explicatiu',
    },
    agreement_date: {
      type: 'date',
      notNull: true,
      comment: 'Data de l\'acord',
    },
    signing_place: {
      type: 'text',
      notNull: true,
      comment: 'Lloc de signatura',
    },
    created_by: {
      type: 'uuid',
      references: 'users(id)',
      comment: 'Admin que va crear l\'acord',
    },
    created_at: {
      type: 'timestamptz',
      default: pgm.func('NOW()'),
      notNull: true,
    },
    updated_at: {
      type: 'timestamptz',
      default: pgm.func('NOW()'),
      notNull: true,
    },
  });

  pgm.createIndex('self_consumption_agreements', 'plant_cau');
  pgm.createIndex('self_consumption_agreements', 'created_by');

  pgm.sql(`
    COMMENT ON TABLE self_consumption_agreements IS
    'Acords legals de repartiment autoconsum compartit segons RD 244/2019'
  `);
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable('self_consumption_agreements');
};
