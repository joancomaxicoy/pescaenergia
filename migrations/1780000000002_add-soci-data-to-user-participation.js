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
  pgm.addColumns('user_participation', {
    full_name: {
      type: 'text',
      comment: 'Nom complet del soci per a l\'acord de repartiment',
    },
    nif: {
      type: 'text',
      comment: 'NIF/CIF del soci',
    },
    cups: {
      type: 'text',
      comment: 'CUPS del subministrament (22 caràcters)',
    },
    supply_address: {
      type: 'text',
      comment: 'Adreça de subministrament del soci',
    },
  });

  // Emplenar les participacions existents amb les dades de l'usuari vinculat
  pgm.sql(`
    UPDATE user_participation up
    SET full_name = COALESCE(up.full_name, u.name),
        nif = COALESCE(up.nif, u.dni),
        cups = COALESCE(up.cups, u.cups)
    FROM users u
    WHERE up.user_id = u.id
      AND (up.full_name IS NULL OR up.nif IS NULL OR up.cups IS NULL)
  `);
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropColumns('user_participation', [
    'full_name',
    'nif',
    'cups',
    'supply_address',
  ]);
};
