const database = require('../utils/database');
const logger = require('../utils/logger');

class SelfConsumptionAgreement {
  constructor(data) {
    this.id = data.id;
    this.plant_cau = data.plant_cau;
    this.plant_owner_name = data.plant_owner_name;
    this.plant_owner_nif = data.plant_owner_nif;
    this.plant_owner_address = data.plant_owner_address;
    this.plant_owner_email = data.plant_owner_email;
    this.plant_power_kwp = data.plant_power_kwp;
    this.plant_commission_year = data.plant_commission_year;
    this.modality = data.modality;
    this.distribution_criterion = data.distribution_criterion;
    this.agreement_date = data.agreement_date;
    this.signing_place = data.signing_place;
    this.created_by = data.created_by;
    this.created_at = data.created_at;
    this.updated_at = data.updated_at;
  }

  static async create(agreementData) {
    try {
      const query = `
        INSERT INTO self_consumption_agreements (
          plant_cau, plant_owner_name, plant_owner_nif, plant_owner_address,
          plant_owner_email, plant_power_kwp, plant_commission_year,
          modality, distribution_criterion, agreement_date, signing_place, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING *
      `;
      const values = [
        agreementData.plant_cau,
        agreementData.plant_owner_name,
        agreementData.plant_owner_nif,
        agreementData.plant_owner_address,
        agreementData.plant_owner_email,
        agreementData.plant_power_kwp,
        agreementData.plant_commission_year,
        agreementData.modality,
        agreementData.distribution_criterion,
        agreementData.agreement_date,
        agreementData.signing_place,
        agreementData.created_by,
      ];
      const result = await database.query(query, values);
      logger.info('Acord d\'autoconsum creat', { agreementId: result.rows[0].id });
      return new SelfConsumptionAgreement(result.rows[0]);
    } catch (error) {
      logger.error('Error creant acord d\'autoconsum:', error);
      throw error;
    }
  }

  static async findById(id) {
    try {
      const query = 'SELECT * FROM self_consumption_agreements WHERE id = $1';
      const result = await database.query(query, [id]);
      if (result.rows.length === 0) return null;
      return new SelfConsumptionAgreement(result.rows[0]);
    } catch (error) {
      logger.error('Error cercant acord per ID:', error);
      throw error;
    }
  }

  static async findAll({ limit = 50, offset = 0 } = {}) {
    try {
      const query = `
        SELECT sa.*, u.name as created_by_name
        FROM self_consumption_agreements sa
        LEFT JOIN users u ON sa.created_by = u.id
        ORDER BY sa.created_at DESC
        LIMIT $1 OFFSET $2
      `;
      const result = await database.query(query, [limit, offset]);
      return result.rows;
    } catch (error) {
      logger.error('Error obtenint acords:', error);
      throw error;
    }
  }
}

module.exports = SelfConsumptionAgreement;
