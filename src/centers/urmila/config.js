'use strict';

const BASE_URL = 'https://rdinterface.umhraipur.com/api/v1';

function urmilaConfig(env) {
  const value = env.HIMS_URMILA_GROUP_ID;
  if (value === undefined || value === '') return null;
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new Error('HIMS_URMILA_GROUP_ID must be a positive PACS group ID');
  }
  return {
    centerId: 'urmila', clientName: 'Urmila Hospital', groupId: Number(value),
    provider: 'urmila_hims', enabled: true, jobMode: 'hims',
    events: ['STUDY_UPLOADED', 'SIGNOFF'], allowPatientlessSignoff: true,
    baseUrl: BASE_URL, zipField: 'ftpPath',
  };
}

function validateEnvironment(env) {
  if (env.NODE_ENV === 'production' && env.HIMS_URMILA_SIMULATION_URL) {
    throw new Error('Remove HIMS_URMILA_SIMULATION_URL before production startup');
  }
  const maximum = env.HIMS_URMILA_MAX_PDF_BYTES === undefined ? 20 * 1024 * 1024 : Number(env.HIMS_URMILA_MAX_PDF_BYTES);
  if (!Number.isInteger(maximum) || maximum < 1024 || maximum > 50 * 1024 * 1024) {
    throw new Error('Invalid HIMS_URMILA_MAX_PDF_BYTES');
  }
  return { urmilaMaxPdfBytes: maximum };
}

module.exports = { BASE_URL, urmilaConfig, validateEnvironment };
