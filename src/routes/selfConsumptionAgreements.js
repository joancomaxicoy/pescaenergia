const express = require('express');
const { body, param, validationResult } = require('express-validator');
const SelfConsumptionAgreement = require('../models/SelfConsumptionAgreement');
const SelfConsumptionAgreementMember = require('../models/SelfConsumptionAgreementMember');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const logger = require('../utils/logger');
const path = require('path');
const fs = require('fs');
const os = require('os');
const AdmZip = require('adm-zip');
const PDFDocument = require('pdfkit');

const router = express.Router();

const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      error: 'Errors de validació',
      details: errors.array(),
      timestamp: new Date().toISOString(),
    });
  }
  next();
};

const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

function validarNIF(nif) {
  if (!nif) return false;
  const limpio = nif.trim().toUpperCase();
  const nifRegex = /^[0-9]{8}[TRWAGMYFPDXBNJZSQVHLCKE]$/;
  const cifRegex = /^[ABCDEFGHJKLMNPQRSUVW][0-9]{7}[0-9A-J]$/;
  if (!nifRegex.test(limpio) && !cifRegex.test(limpio)) return false;
  if (nifRegex.test(limpio)) {
    const letras = 'TRWAGMYFPDXBNJZSQVHLCKE';
    const numeros = limpio.substring(0, 8);
    const letra = limpio.substring(8, 9);
    return letras[numeros % 23] === letra;
  }
  return true;
}

function validarCUPS(cups) {
  if (!cups) return false;
  const limpio = cups.trim();
  return /^[A-Z0-9]{22}$/.test(limpio);
}

function validarSumaCoeficients(members) {
  const suma = members.reduce((acc, m) => acc + parseFloat(m.distribution_coefficient || 0), 0);
  return Math.abs(suma - 1) <= 0.0001;
}

router.get(
  '/',
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const limit = parseInt(req.query.limit) || 50;
    const offset = parseInt(req.query.offset) || 0;
    const acords = await SelfConsumptionAgreement.findAll({ limit, offset });
    res.json({ acords, total: acords.length, timestamp: new Date().toISOString() });
  })
);

router.post(
  '/',
  authenticateToken,
  requireAdmin,
  [
    body('plant_cau').notEmpty().withMessage('El CAU és obligatori'),
    body('plant_owner_name').notEmpty().withMessage('El nom del productor és obligatori'),
    body('plant_owner_nif').notEmpty().withMessage('El NIF del productor és obligatori'),
    body('plant_owner_address').notEmpty().withMessage('L\'adreça del productor és obligatòria'),
    body('plant_owner_email').isEmail().withMessage('Email del productor invàlid'),
    body('plant_power_kwp').isNumeric().withMessage('La potència instalada és obligatòria'),
    body('plant_commission_year').isNumeric().withMessage('L\'any de posada en marxa és obligatori'),
    body('modality').isIn(['amb_excedents', 'sense_excedents']).withMessage('Modalitat invàlida'),
    body('distribution_criterion').notEmpty().withMessage('El criteri de repartiment és obligatori'),
    body('agreement_date').notEmpty().withMessage('La data de l\'acord és obligatòria'),
    body('signing_place').notEmpty().withMessage('El lloc de signatura és obligatori'),
    body('members').isArray({ min: 1 }).withMessage('Cal almenys un soci'),
  ],
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const {
      plant_cau, plant_owner_name, plant_owner_nif, plant_owner_address,
      plant_owner_email, plant_power_kwp, plant_commission_year,
      modality, distribution_criterion, agreement_date, signing_place,
      members,
    } = req.body;

    for (const m of members) {
      if (!validarCUPS(m.cups)) {
        return res.status(400).json({
          error: 'CUPS invàlid',
          detail: `El CUPS "${m.cups}" ha de tenir 22 caràcters alfanumèrics`,
          timestamp: new Date().toISOString(),
        });
      }
      if (!validarNIF(m.nif)) {
        return res.status(400).json({
          error: 'NIF/CIF invàlid',
          detail: `El NIF/CIF "${m.nif}" del soci ${m.full_name} no és vàlid`,
          timestamp: new Date().toISOString(),
        });
      }
    }

    if (!validarSumaCoeficients(members)) {
      const suma = members.reduce((acc, m) => acc + parseFloat(m.distribution_coefficient || 0), 0);
      return res.status(400).json({
        error: 'Suma de coeficients incorrecta',
        detail: `La suma dels coeficients ha de ser 1,000. Actual: ${suma.toFixed(6)}`,
        timestamp: new Date().toISOString(),
      });
    }

    try {
      const agreement = await SelfConsumptionAgreement.create({
        plant_cau, plant_owner_name, plant_owner_nif, plant_owner_address,
        plant_owner_email, plant_power_kwp, plant_commission_year,
        modality, distribution_criterion, agreement_date, signing_place,
        created_by: req.user.userId,
      });

      for (const m of members) {
        await SelfConsumptionAgreementMember.create({
          agreement_id: agreement.id,
          user_id: m.user_id || null,
          cups: m.cups.trim().toUpperCase(),
          nif: m.nif.trim().toUpperCase(),
          full_name: m.full_name.trim(),
          supply_address: m.supply_address.trim(),
          distribution_coefficient: m.distribution_coefficient,
        });
      }

      const membres = await SelfConsumptionAgreementMember.findByAgreementId(agreement.id);

      res.status(201).json({
        message: 'Acord creat correctament',
        agreement,
        members: membres,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      logger.error('Error creant acord:', error);
      res.status(500).json({ error: 'Error creant l\'acord', timestamp: new Date().toISOString() });
    }
  })
);

router.get(
  '/:id',
  authenticateToken,
  requireAdmin,
  [param('id').isUUID().withMessage('ID d\'acord invàlid')],
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const agreement = await SelfConsumptionAgreement.findById(req.params.id);
    if (!agreement) {
      return res.status(404).json({ error: 'Acord no trobat', timestamp: new Date().toISOString() });
    }
    const members = await SelfConsumptionAgreementMember.findByAgreementId(req.params.id);
    res.json({ agreement, members, timestamp: new Date().toISOString() });
  })
);

module.exports = router;

// POST /api/agreements/:id/generate-pdf - generar PDF per soci (zip amb tots els PDFs)
router.post(
  '/:id/generate-pdf',
  authenticateToken,
  requireAdmin,
  [param('id').isUUID().withMessage('ID d\'acord invàlid')],
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const agreement = await SelfConsumptionAgreement.findById(req.params.id);
    if (!agreement) {
      return res.status(404).json({ error: 'Acord no trobat', timestamp: new Date().toISOString() });
    }
    const members = await SelfConsumptionAgreementMember.findByAgreementId(req.params.id);
    if (members.length === 0) {
      return res.status(400).json({ error: 'L\'acord no té socis', timestamp: new Date().toISOString() });
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pescaenergia-pdf-'));
    const zip = new AdmZip();

    try {
      for (const member of members) {
        const doc = new PDFDocument({ size: 'A4', margin: 50 });
        const pdfFileName = `acord_${member.nif}.pdf`;
        const pdfFilePath = path.join(tmpDir, pdfFileName);
        const stream = fs.createWriteStream(pdfFilePath);
        doc.pipe(stream);

        doc.fontSize(18).font('Helvetica-Bold').fillColor('#1b4444');
        doc.text('Acord de repartiment d\'autoconsum compartit', { align: 'center' });
        doc.fontSize(12).font('Helvetica').fillColor('#000');
        doc.text('– PescaEnergia –', { align: 'center' });
        doc.moveDown();

        doc.font('Helvetica-Bold').text('Dades del productor i de la planta', { underline: true });
        doc.font('Helvetica').moveDown(0.5);
        doc.text(`Productor: ${agreement.plant_owner_name}`);
        doc.text(`NIF/CIF: ${agreement.plant_owner_nif}`);
        doc.text(`Adreça: ${agreement.plant_owner_address}`);
        doc.text(`Email: ${agreement.plant_owner_email}`);
        doc.text(`CAU: ${agreement.plant_cau}`);
        doc.text(`Potència instalada: ${agreement.plant_power_kwp} kWp`);
        doc.text(`Any de posada en marxa: ${agreement.plant_commission_year}`);
        doc.moveDown();

        doc.font('Helvetica-Bold').text('Dades del soci', { underline: true });
        doc.font('Helvetica').moveDown(0.5);
        doc.text(`Nom: ${member.full_name}`);
        doc.text(`NIF/CIF: ${member.nif}`);
        doc.text(`CUPS: ${member.cups}`);
        doc.text(`Adreça de subministrament: ${member.supply_address}`);
        doc.moveDown();

        doc.font('Helvetica-Bold').text('Coeficient de repartiment', { underline: true });
        doc.font('Helvetica').moveDown(0.5);
        const coef = parseFloat(member.distribution_coefficient).toFixed(6).replace('.', ',');
        doc.text(`Coeficient assignat (β): ${coef}`);
        doc.text(`Criteri emprat: ${agreement.distribution_criterion}`);
        doc.moveDown();

        doc.font('Helvetica-Bold').text('Modalitat d\'autoconsum', { underline: true });
        doc.font('Helvetica').moveDown(0.5);
        const modalitatText = agreement.modality === 'amb_excedents'
          ? 'Autoconsum compartit amb excedents – compensació simplificada (RD 244/2019)'
          : 'Autoconsum compartit sense excedents (RD 244/2019)';
        doc.text(modalitatText);
        doc.moveDown();

        doc.font('Helvetica-Bold').text('Clàusula de sol·licitud de modificació de l\'ATR', { underline: true });
        doc.font('Helvetica').moveDown(0.5);
        doc.text(
          'El soci sol·licita a la distribuïdora la modificació del seu Contracte d\'Accés a la Xarxa (ATR) ' +
          'per donar d\'alta l\'autoconsum compartit, amb el coeficient de repartiment indicat en aquest acord.'
        );
        doc.moveDown();

        doc.font('Helvetica-Bold').text('Clàusula de protecció de dades (RGPD)', { underline: true });
        doc.font('Helvetica').moveDown(0.5);
        doc.text(
          'Les dades personals recollides en aquest acord seran tractades per PescaEnergia ' +
          'únicament amb la finalitat de gestionar l\'autoconsum compartit i presentar la documentació ' +
          'a la distribuïdora, conforme al Reglament General de Protecció de Dades (RGPD).'
        );
        doc.moveDown();

        doc.font('Helvetica-Bold').text('Signatures', { underline: true });
        doc.font('Helvetica').moveDown(0.5);
        doc.text(`Data de l'acord: ${agreement.agreement_date}`);
        doc.text(`Lloc: ${agreement.signing_place}`);
        doc.moveDown(1);
        doc.text('Signat per el soci: ___________________________    Nom: ___________________________');
        doc.moveDown(0.5);
        doc.text('Signat pel representant de PescaEnergia: ___________________________    Nom: ___________________________');

        doc.end();

        await new Promise((resolve, reject) => {
          stream.on('finish', resolve);
          stream.on('error', reject);
        });

        zip.addLocalFile(pdfFilePath, pdfFileName);
        fs.unlinkSync(pdfFilePath);
      }

      const zipFileName = `acords_${agreement.plant_cau || 'sense-cau'}_${new Date().toISOString().slice(0, 10)}.zip`;
      const zipFilePath = path.join(tmpDir, zipFileName);
      zip.writeZip(zipFilePath);

      res.download(zipFilePath, zipFileName, (err) => {
        if (err) logger.error('Error enviant ZIP de PDFs:', err);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      });
    } catch (error) {
      logger.error('Error generant PDFs:', error);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      res.status(500).json({ error: 'Error generant els PDFs', timestamp: new Date().toISOString() });
    }
  })
);

// POST /api/agreements/:id/generate-txt - generar fitxer .txt per a la distribuïdora
router.post(
  '/:id/generate-txt',
  authenticateToken,
  requireAdmin,
  [param('id').isUUID().withMessage('ID d\'acord invàlid')],
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const agreement = await SelfConsumptionAgreement.findById(req.params.id);
    if (!agreement) {
      return res.status(404).json({ error: 'Acord no trobat', timestamp: new Date().toISOString() });
    }
    const members = await SelfConsumptionAgreementMember.findByAgreementId(req.params.id);
    if (members.length === 0) {
      return res.status(400).json({ error: 'L\'acord no té socis', timestamp: new Date().toISOString() });
    }

    if (!validarSumaCoeficients(members)) {
      const suma = members.reduce((acc, m) => acc + parseFloat(m.distribution_coefficient || 0), 0);
      return res.status(400).json({
        error: 'Suma de coeficients incorrecta',
        detail: `La suma ha de ser 1,000. Actual: ${suma.toFixed(6)}`,
        timestamp: new Date().toISOString(),
      });
    }

    const cau = agreement.plant_cau || 'SENSE-CAU';
    const any = new Date(agreement.agreement_date).getFullYear();
    const txtFileName = `${cau}_${any}.txt`;

    const lines = [];
    lines.push(`# Acord de repartiment autoconsum compartit - RD 244/2019`);
    lines.push(`# CAU: ${cau} | Any: ${any} | Modalitat: ${agreement.modality}`);
    lines.push(`# Generat: ${new Date().toISOString()}`);
    lines.push('');

    for (const member of members) {
      const coef = parseFloat(member.distribution_coefficient).toFixed(6).replace('.', ',');
      for (let hora = 1; hora <= 8760; hora++) {
        lines.push(`${member.cups};${hora};${coef}`);
      }
    }

    const txtContent = lines.join('\n') + '\n';

    const resumLines = ['NIF;CUPS;COEFICIENT'];
    for (const member of members) {
      const coef = parseFloat(member.distribution_coefficient).toFixed(6).replace('.', ',');
      resumLines.push(`${member.nif};${member.cups};${coef}`);
    }
    const resumContent = resumLines.join('\n') + '\n';

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pescaenergia-txt-'));
    const txtPath = path.join(tmpDir, txtFileName);
    const resumPath = path.join(tmpDir, `${cau}_${any}_resum.csv`);

    fs.writeFileSync(txtPath, txtContent, 'utf8');
    fs.writeFileSync(resumPath, resumContent, 'utf8');

    const zip = new AdmZip();
    zip.addLocalFile(txtPath, txtFileName);
    zip.addLocalFile(resumPath, path.basename(resumPath));

    const zipFileName = `${cau}_${any}.zip`;
    const zipFilePath = path.join(tmpDir, zipFileName);
    zip.writeZip(zipFilePath);

    res.download(zipFilePath, zipFileName, (err) => {
      if (err) logger.error('Error enviant fitxer .txt:', err);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  })
);

module.exports = router;
