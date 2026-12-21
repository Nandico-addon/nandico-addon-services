'use strict';

const BASE_URL = 'https://api.jeevandanhealth.org/api/v1';

function jeevandanConfig(env) {
  const value = env.HIMS_JEEVANDAN_GROUP_ID;
  // No guessed production group: the new center is optional until configured.
  if (value === undefined || value === '') return null;
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new Error('HIMS_JEEVANDAN_GROUP_ID must be a positive PACS group ID');
  }
  return {
    centerId: 'jeevandan', clientName: 'Jeevandan Hospital', groupId: Number(value),
    provider: 'jeevandan_hims', enabled: true, jobMode: 'hims',
    events: ['STUDY_UPLOADED', 'SIGNOFF'], allowPatientlessSignoff: true,
    baseUrl: BASE_URL, credentialRefs: { token: 'HIMS_JEEVANDAN_API_TOKEN' },
  };
}

function validateEnvironment(env) {
  if (env.NODE_ENV === 'production' && env.HIMS_JEEVANDAN_SIMULATION_URL) {
    throw new Error('Remove HIMS_JEEVANDAN_SIMULATION_URL before production startup');
  }
  const maximum = env.HIMS_JEEVANDAN_MAX_PDF_BYTES === undefined ? 20 * 1024 * 1024 : Number(env.HIMS_JEEVANDAN_MAX_PDF_BYTES);
  if (!Number.isInteger(maximum) || maximum < 1024 || maximum > 50 * 1024 * 1024) {
    throw new Error('Invalid HIMS_JEEVANDAN_MAX_PDF_BYTES');
  }
  return { jeevandanMaxPdfBytes: maximum };
}

module.exports = { BASE_URL, jeevandanConfig, validateEnvironment };
