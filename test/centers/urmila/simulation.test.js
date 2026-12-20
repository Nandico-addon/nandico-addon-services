'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createApplication } = require('../../../src/shared/app');
const { loadConfig } = require('../../../src/shared/config/env');
const { createLogger } = require('../../../src/shared/utils/logger');
const { sign, send } = require('../../../scripts/send-event');
const { UrmilaHimsProvider, urmilaConfig } = require('../../../src/centers/urmila');
const { todayWorklistDates } = require('../../../src/centers/urmila/worklist');

const simulation = process.env.HIMS_URMILA_SIMULATION_URL;
const credentials = { user: 'nandico', password: 'synthetic-password', secret: 'synthetic-secret' };

test('Urmila real receiver, datastore, worker, fetch CLI and saved collections use only local simulations', {
  skip: !simulation && 'Run npm run test:urmila for local HTTP simulation',
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'urmila-simulation-'));
  const config = loadConfig({ BASIC_USER: credentials.user, BASIC_PASSWORD: credentials.password, HMAC_SECRET: credentials.secret,
    DATA_DIR: path.join(directory, 'data'), LOG_DIR: path.join(directory, 'logs'),
    HIMS_URMILA_GROUP_ID: '900003', HIMS_URMILA_REPORT_HOSTS: 'pacs.example.com', HIMS_URMILA_SIMULATION_URL: simulation,
    // These unrelated private values must never be sent to Urmila or its PDF host.
    HIMS_JEEVANDAN_API_TOKEN: 'synthetic-unrelated-token', GROUP_48991_ICLOUDSMS_AUTH_KEY: 'synthetic-unrelated-key' });
  const app = createApplication({ ...config, workerIntervalMs: 20 }, { logger: createLogger({ directory: config.logDir, output: null }) });
  t.after(async () => { await app.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const address = await app.start(0);
  const origin = new URL(simulation).origin;
  const calls = async () => (await fetch(origin + '/urmila_hims/__requests')).json();
  let id = 89000;
  const event = (orderId = '0001134') => ({ id: ++id, type: 'SIGNOFF', groupId: 900003, reportStatusId: 987654,
    payload: { reportStatusId: 987654, originReferenceId: orderId, hasReport: true, reportPdfLink: origin + '/pacs/report.pdf' } });
  const upload = (orderId = '0001134') => ({ id: ++id, type: 'STUDY_UPLOADED', groupId: 900003, reportStatusId: 987654,
    payload: { reportStatusId: 987654, originReferenceId: orderId, hasReport: false,
      ftpPath: 'https://pacs.example.com/reports/0001134.zip', shareLink: 'https://pacs.example.com/view/not-a-zip' } });
  const post = value => {
    const raw = Buffer.from(JSON.stringify(value));
    return send(`http://127.0.0.1:${address.port}/outbox`, raw, sign(raw, credentials));
  };
  const settled = async () => {
    for (let i = 0; i < 150; i++) {
      await app.worker.wake();
      if (app.repository.listJobs().every(job => !['pending', 'processing'].includes(job.status))) return;
      await delay(10);
    }
    assert.fail('Urmila worker did not settle');
  };
  const jobFor = value => app.repository.listJobs().find(job => job.event_id === value.id);

  await t.test('worklist and CLI use exact encoded slash dates, no modality/auth, and unwrap JSON strings', async () => {
    const provider = new UrmilaHimsProvider(config);
    const query = { startDate: '2026/11/01', endDate: '2026/12/11' };
    const rows = await provider.fetchWorklist(query);
    assert.equal(rows[0].orderId, '0001134');
    assert.equal(rows[0].birthDate, '15/06/1981');
    assert.equal(rows[0].modality, '');
    const call = (await calls()).at(-1);
    assert.deepEqual(call.query, query);
    assert.equal(call.rawQuery, '?startDate=2026%2F11%2F01&endDate=2026%2F12%2F11');
    assert.equal(call.noCredentials, true);
    assert.deepEqual(await provider.fetchWorklist({ ...query, startDate: '2026/01/01' }), []);
    await assert.rejects(provider.fetchWorklist({ ...query, startDate: '2026/02/01' }), { code: 'URMILA_WORKLIST_RESPONSE_INVALID' });
    const before = (await calls()).length;
    await assert.rejects(provider.fetchWorklist({ ...query, startDate: '2026-11-01' }), { code: 'URMILA_WORKLIST_DATE_INVALID' });
    assert.equal((await calls()).length, before);
    const { stdout } = await promisify(execFile)(process.execPath, ['src/centers/urmila/scripts/fetch-worklist.js',
      '--start-date', query.startDate, '--end-date', query.endDate], { env: {
      ...process.env, NODE_ENV: 'test', HIMS_URMILA_SIMULATION_URL: simulation,
    } });
    assert.equal(JSON.parse(stdout)[0].orderId, '0001134');
    assert.equal(app.repository.listJobs().length, 0);
  });
  await t.test('normal worklist fetch and CLI request only today; partial testing ranges send nothing', async () => {
    const provider = new UrmilaHimsProvider(config);
    const before = todayWorklistDates();
    await provider.fetchWorklist();
    const providerCall = (await calls()).at(-1);
    const { stdout } = await promisify(execFile)(process.execPath, ['src/centers/urmila/scripts/fetch-worklist.js'], {
      env: { ...process.env, TZ: 'Pacific/Honolulu', NODE_ENV: 'test', HIMS_URMILA_SIMULATION_URL: simulation },
    });
    assert.equal(JSON.parse(stdout)[0].orderId, '0001134');
    const cliCall = (await calls()).at(-1);
    const validDays = [before.startDate, todayWorklistDates().startDate];
    for (const call of [providerCall, cliCall]) {
      assert.equal(call.path, '/api/v1/worklist');
      assert.equal(call.method, 'GET');
      assert.ok(validDays.includes(call.query.startDate));
      assert.deepEqual(call.query, { startDate: call.query.startDate, endDate: call.query.startDate });
      assert.equal(call.noCredentials, true);
    }
    const callCount = (await calls()).length;
    await assert.rejects(promisify(execFile)(process.execPath, ['src/centers/urmila/scripts/fetch-worklist.js',
      '--start-date', '2026/11/01'], { env: {
      ...process.env, NODE_ENV: 'test', HIMS_URMILA_SIMULATION_URL: simulation,
    } }), error => error.code === 1 && error.stderr.includes('URMILA_WORKLIST_DATE_INVALID'));
    assert.equal((await calls()).length, callCount);
    assert.equal(app.repository.listJobs().length, 0);
  });
  await t.test('incoming Basic/HMAC auth remains required before any job or vendor call', async () => {
    const before = (await calls()).length;
    const value = event(), raw = Buffer.from(JSON.stringify(value));
    const wrong = sign(raw, { ...credentials, secret: 'wrong-secret' });
    assert.equal((await send(`http://127.0.0.1:${address.port}/outbox`, raw, wrong)).status, 401);
    assert.equal(app.repository.findEvent(value.id), undefined);
    assert.equal((await calls()).length, before);
  });
  await t.test('SIGNOFF sends one exact multipart PDF per envelope despite recipients, retries, and revisions', async () => {
    const before = (await calls()).length;
    const value = event();
    value.payload.recipients = [{ kind: 'PATIENT', mobile: '9876500001' }, { kind: 'REFERRING_DOCTOR', mobile: '9876500002' }];
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal((await calls()).length, before + 1);
    assert.equal(jobFor(value).status, 'accepted');
    const revised = { ...value, id: ++id }; delete revised.payload.recipients;
    assert.equal((await post(revised)).status, 200); await settled();
    const outgoing = (await calls()).slice(before);
    assert.equal(outgoing.length, 2);
    assert.ok(outgoing.every(call => call.path === '/api/v1/send-report' && call.orderId === '0001134' &&
      call.fieldNames.join(',') === 'orderid,multipartFile' && call.pdfHeader === '%PDF-' && call.noCredentials));
  });
  await t.test('STUDY_UPLOADED sends exact orderId/zipFilePath JSON once per envelope and preserves re-uploads', async () => {
    const before = (await calls()).length;
    const value = upload();
    value.payload.recipients = [{ kind: 'PATIENT', mobile: '9876500001' }, { kind: 'REFERRING_DOCTOR', mobile: '9876500002' }];
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal((await calls()).length, before + 1);
    assert.equal(jobFor(value).status, 'accepted');
    const revised = { ...value, id: ++id, payload: { ...value.payload, ftpPath: 'https://pacs.example.com/reports/revised.zip' } };
    assert.equal((await post(revised)).status, 200); await settled();
    const outgoing = (await calls()).slice(before);
    assert.equal(outgoing.length, 2);
    assert.deepEqual(outgoing[0].body, { orderId: '0001134', zipFilePath: value.payload.ftpPath });
    assert.deepEqual(outgoing[1].body, { orderId: '0001134', zipFilePath: revised.payload.ftpPath });
    assert.ok(outgoing.every(call => call.path === '/api/v1/mark-uploaded' && call.noCredentials));
    const missing = upload(); delete missing.payload.ftpPath;
    assert.equal((await post(missing)).status, 200); await settled();
    assert.equal(jobFor(missing).status, 'needs_review');
    assert.equal(jobFor(missing).error_code, 'URMILA_ZIP_PATH_REQUIRED');
    assert.equal((await calls()).length, before + 2);
    const report = event();
    assert.equal((await post(report)).status, 200); await settled();
    assert.equal(jobFor(report).status, 'accepted');
  });
  await t.test('missing order or report stays in review; view events are filtered without vendor traffic', async () => {
    const before = (await calls()).length;
    for (const [field, code] of [['originReferenceId', 'URMILA_ORDER_ID_REQUIRED'], ['reportPdfLink', 'URMILA_REPORT_REQUIRED']]) {
      const value = event(); delete value.payload[field];
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(jobFor(value).status, 'needs_review'); assert.equal(jobFor(value).error_code, code);
    }
    for (const type of ['VIEW_IMAGES_PATIENT', 'VIEW_IMAGES_DOCTOR']) {
      const value = event(); value.type = type; value.payload.hasReport = false;
      delete value.payload.reportPdfLink; value.payload.customerReportId = 556677;
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(app.repository.findEvent(value.id).disposition, 'filtered');
    }
    assert.equal((await calls()).length, before);
  });
  await t.test('known rate limits retry; uncertain writes and unknown acknowledgements require review', async () => {
    for (const [order, status] of [['SIM-429', 'retry_wait'], ['SIM-500', 'needs_review'], ['SIM-400', 'failed'],
      ['SIM-401', 'failed'], ['SIM-HTML', 'needs_review'], ['SIM-REDIRECT', 'failed'], ['SIM-REJECTED', 'failed'],
      ['SIM-UNKNOWN', 'needs_review'], ['SIM-LARGE-ACK', 'needs_review'], ['SIM-JSON-SUCCESS', 'accepted'],
      ['SIM-STATUS-SUCCESS', 'needs_review'], ['SIM-CONFLICT-STATUS', 'failed']]) {
      const value = event(order);
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(jobFor(value).status, status, order);
    }
    const provider = new UrmilaHimsProvider({ ...config, providerTimeoutMs: 50 });
    await assert.rejects(provider.send({ group: urmilaConfig(config.providerEnv),
      action: 'send_report', event: event('SIM-TIMEOUT') }), { code: 'URMILA_CONNECTION_UNKNOWN', ambiguous: true });
    for (const [order, status] of [['SIM-429', 'retry_wait'], ['SIM-500', 'needs_review'], ['SIM-UNKNOWN', 'needs_review'],
      ['SIM-400', 'failed'], ['SIM-JSON-SUCCESS', 'accepted'], ['SIM-STATUS-SUCCESS', 'accepted'],
      ['SIM-CONFLICT-STATUS', 'failed'], ['SIM-ERROR-STATUS', 'needs_review'], ['SIM-EMPTY-ACK', 'accepted']]) {
      const value = upload(order);
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(jobFor(value).status, status, order);
    }
  });
  await t.test('unsafe PDFs fail before any hospital POST; download availability retries safely', async () => {
    const before = (await calls()).length;
    for (const [suffix, status, error] of [
      ['/not-ready.pdf', 'retry_wait', 'URMILA_REPORT_HTTP_404'], ['/not-pdf', 'failed', 'URMILA_REPORT_NOT_PDF'],
      ['/too-large.pdf', 'failed', 'URMILA_REPORT_TOO_LARGE'], ['/redirect.pdf', 'retry_wait', 'URMILA_REPORT_FETCH_FAILED'],
    ]) {
      const value = event(); value.payload.reportPdfLink = origin + '/pacs' + suffix;
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(jobFor(value).status, status); assert.equal(jobFor(value).error_code, error);
    }
    const value = event(); value.payload.reportPdfLink = 'https://unapproved.example.com/report.pdf';
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal(jobFor(value).error_code, 'URMILA_REPORT_HOST_NOT_ALLOWED');
    assert.equal((await calls()).length, before);
  });
  const run = async (file, variables) => promisify(execFile)('postman', ['collection', 'run', file,
    '--no-report-events', '--ignore-redirects', '--timeout-request', '5000', '--timeout', '30000',
    ...Object.entries(variables).flatMap(([key, value]) => ['--env-var', key + '=' + value])], { timeout: 40000 });
  await t.test('saved hospital collection executes exact GET, mark-uploaded JSON and report file contracts', async () => {
    const before = (await calls()).length;
    const pdf = path.join(directory, 'report.pdf'); fs.writeFileSync(pdf, '%PDF-1.4\n% synthetic fixture\n%%EOF\n');
    const { stdout } = await run('examples/centers/urmila/radiology-v3', { baseUrl: simulation,
      allowLiveHimsWrite: 'true', orderid: 'SYNTHETIC-COLLECTION-0001', zipFilePath: 'https://pacs.example.com/reports/synthetic.zip', reportFile: pdf });
    assert.match(stdout, /Worklist HTTP 200/);
    const outgoing = (await calls()).slice(before);
    assert.deepEqual(outgoing.map(call => call.path), ['/api/v1/worklist', '/api/v1/mark-uploaded', '/api/v1/send-report']);
    assert.equal(outgoing[1].orderId, 'SYNTHETIC-COLLECTION-0001');
    assert.equal(outgoing[1].body.zipFilePath, 'https://pacs.example.com/reports/synthetic.zip');
    assert.equal(outgoing[2].pdfHeader, '%PDF-');
  });
  await t.test('default write guard sends only GET; invalid dates prevent every HTTP dispatch', async () => {
    let before = (await calls()).length;
    const { stdout } = await run('examples/centers/urmila/radiology-v3', { baseUrl: simulation, startDate: '2026/01/01' });
    assert.match(stdout, /SKIPPED hospital write/);
    assert.equal((await calls()).length, before + 1);
    assert.equal((await calls()).at(-1).path, '/api/v1/worklist');
    before = (await calls()).length;
    await run('examples/centers/urmila/radiology-v3', { baseUrl: simulation, startDate: '2026/02/30' });
    assert.equal((await calls()).length, before);
  });
  await t.test('saved signed PACS collection creates upload and independent report jobs', async () => {
    const before = (await calls()).length;
    await run('examples/centers/urmila/outbox-v3', {
      addonBaseUrl: `http://127.0.0.1:${address.port}`, basicPassword: credentials.password, hmacSecret: credentials.secret,
      groupId: '900003', allowHimsSend: 'true', orderId: 'SYNTHETIC-OUTBOX-0001', ftpPath: 'https://pacs.example.com/reports/synthetic.zip', reportPdfLink: origin + '/pacs/report.pdf',
    });
    await settled();
    const outgoing = (await calls()).slice(before);
    assert.equal(outgoing.length, 2);
    assert.deepEqual(outgoing.map(call => call.path), ['/api/v1/mark-uploaded', '/api/v1/send-report']);
    assert.equal(outgoing[0].orderId, 'SYNTHETIC-OUTBOX-0001');
  });
  await t.test('Postman desktop JSON exports execute the same HTTP contracts and keep writes guarded', async () => {
    const before = (await calls()).length;
    await run('examples/centers/urmila/radiology.postman_collection.json', { baseUrl: simulation,
      allowLiveHimsWrite: 'true', orderid: 'SYNTHETIC-DESKTOP-0001', zipFilePath: 'https://pacs.example.com/reports/synthetic.zip', reportFile: path.join(directory, 'report.pdf') });
    await run('examples/centers/urmila/outbox.postman_collection.json', { addonBaseUrl: `http://127.0.0.1:${address.port}` });
    const outgoing = (await calls()).slice(before);
    assert.equal(outgoing.length, 3);
    assert.deepEqual(outgoing.map(call => call.path), ['/api/v1/worklist', '/api/v1/mark-uploaded', '/api/v1/send-report']);
    assert.equal(outgoing[1].orderId, 'SYNTHETIC-DESKTOP-0001');
  });
  await t.test('sensitive tokens, report bytes and download URLs do not enter logs or snapshots', () => {
    for (const name of fs.readdirSync(config.logDir)) {
      const log = fs.readFileSync(path.join(config.logDir, name), 'utf8');
      for (const sensitive of ['synthetic-unrelated-token', 'synthetic-unrelated-key', '%PDF-', '/pacs/report.pdf']) assert.equal(log.includes(sensitive), false);
    }
    const snapshots = app.repository.db.prepare('SELECT group_config FROM events').all();
    assert.ok(snapshots.length > 0);
    assert.ok(snapshots.every(row => JSON.parse(row.group_config).centerId === 'urmila' && !row.group_config.includes('synthetic-unrelated')));
  });
});
