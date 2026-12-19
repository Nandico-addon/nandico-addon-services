'use strict';

const { parseArgs } = require('node:util');
const { UrmilaHimsProvider } = require('../provider');

async function main() {
  const { values } = parseArgs({ options: {
    'start-date': { type: 'string' }, 'end-date': { type: 'string' },
  } });
  const provider = new UrmilaHimsProvider({ providerEnv: process.env,
    production: process.env.NODE_ENV === 'production', providerTimeoutMs: 15000 });
  const rows = await provider.fetchWorklist({ startDate: values['start-date'], endDate: values['end-date'] });
  // Only this explicitly invoked command prints records. Service logs do not.
  process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
}

main().catch(error => { console.error(error.code || 'URMILA_WORKLIST_FAILED'); process.exitCode = 1; });
