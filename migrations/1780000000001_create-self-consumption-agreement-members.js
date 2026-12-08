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
  // Taula de socis/membres de cada acord d'autoconsum compartit
  pgm.createTable('self_consumption_agreement_members', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('uuid_generate_v4()'),
    },
    agreement_id: {
      type: 'uuid',
      notNull: true,
      references: 'self_consumption_agreements(id)',
      onDelete: 'CASCADE',
    },
    user_id: {
      type: 'uuid',
      references: 'users(id)',
      onDelete: 'SET NULL',
      comment: 'Usuari registrat al sistema (opcional)',
    },
    cups: {
      type: 'text',
      notNull: true,
      comment: 'CUPS del subministrament (22 caràcters)',
    },
    nif: {
      type: 'text',
      notNull: true,
      comment: 'NIF/CIF del soci',
    },
    full_name: {
      type: 'text',
      notNull: true,
      comment: 'Nom complet del soci',
    },
    supply_address: {
      type: 'text',
      notNull: true,
      comment: 'Adreça de subministrament',
    },
    distribution_coefficient: {
      type: 'decimal(10,6)',
      notNull: true,
      comment: 'Coeficient de repartiment fix (β)',
    },
    created_at: {
      type: 'timestamptz',
      default: pgm.func('NOW()'),
      notNull: true,
    },
  });

  pgm.createIndex('self_consumption_agreement_members', 'agreement_id');
  pgm.createIndex('self_consumption_agreement_members', 'cups');

  pgm.addConstraint('self_consumption_agreement_members', 'unique_agreement_cups', {
    unique: ['agreement_id', 'cups'],
  });

  pgm.sql(`
    COMMENT ON TABLE self_consumption_agreement_members IS
    'Socis i coeficients de repartiment de cada acord autoconsum compartit'
  `);
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable('self_consumption_agreement_members');
};
