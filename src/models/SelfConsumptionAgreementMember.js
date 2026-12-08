const database = require('../utils/database');
const logger = require('../utils/logger');

class SelfConsumptionAgreementMember {
  constructor(data) {
    this.id = data.id;
    this.agreement_id = data.agreement_id;
    this.user_id = data.user_id;
    this.cups = data.cups;
    this.nif = data.nif;
    this.full_name = data.full_name;
    this.supply_address = data.supply_address;
    this.distribution_coefficient = data.distribution_coefficient;
    this.created_at = data.created_at;
  }

  static async create(memberData) {
    try {
      const query = `
        INSERT INTO self_consumption_agreement_members (
          agreement_id, user_id, cups, nif, full_name, supply_address, distribution_coefficient
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *
      `;
      const values = [
        memberData.agreement_id,
        memberData.user_id || null,
        memberData.cups,
        memberData.nif,
        memberData.full_name,
        memberData.supply_address,
        memberData.distribution_coefficient,
      ];
      const result = await database.query(query, values);
      return new SelfConsumptionAgreementMember(result.rows[0]);
    } catch (error) {
      logger.error('Error creant membre d\'acord:', error);
      throw error;
    }
  }

  static async findByAgreementId(agreementId) {
    try {
      const query = `
        SELECT * FROM self_consumption_agreement_members
        WHERE agreement_id = $1
        ORDER BY full_name
      `;
      const result = await database.query(query, [agreementId]);
      return result.rows.map(row => new SelfConsumptionAgreementMember(row));
    } catch (error) {
      logger.error('Error obtenint membres de l\'acord:', error);
      throw error;
    }
  }

  static async deleteByAgreementId(agreementId) {
    try {
      const query = 'DELETE FROM self_consumption_agreement_members WHERE agreement_id = $1';
      await database.query(query, [agreementId]);
    } catch (error) {
      logger.error('Error esborrant membres de l\'acord:', error);
      throw error;
    }
  }
}

module.exports = SelfConsumptionAgreementMember;
