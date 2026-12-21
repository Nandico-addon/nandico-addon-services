'use strict';

const { parseArgs } = require('node:util');
const { JeevandanHimsProvider } = require('../provider');

async function main() {
  const { values } = parseArgs({ options: {
    'start-date': { type: 'string' }, 'end-date': { type: 'string' }, modality: { type: 'string' },
  } });
  const provider = new JeevandanHimsProvider({ providerEnv: process.env,
    production: process.env.NODE_ENV === 'production', providerTimeoutMs: 15000 });
  const rows = await provider.fetchWorklist({ startDate: values['start-date'], endDate: values['end-date'], modality: values.modality });
  // Explicit CLI output for the user; patient records do not enter service logs.
  process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
}

main().catch(error => { console.error(error.code || 'JEEVANDAN_WORKLIST_FAILED'); process.exitCode = 1; });
