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
const { todayWorklistDates } = require('../../../src/centers/jeevandan/worklist');

const simulation = process.env.HIMS_JEEVANDAN_SIMULATION_URL;
const credentials = { user: 'nandico', password: 'synthetic-password', secret: 'synthetic-secret' };

test('Jeevandan delivery and both Postman collections use authenticated local HTTP simulations', {
  skip: !simulation && 'Run npm run test:jeevandan for local HTTP simulation',
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jeevandan-simulation-'));
  const config = loadConfig({ BASIC_USER: credentials.user, BASIC_PASSWORD: credentials.password, HMAC_SECRET: credentials.secret,
    DATA_DIR: path.join(directory, 'data'), LOG_DIR: path.join(directory, 'logs'),
    HIMS_JEEVANDAN_GROUP_ID: '2396', HIMS_JEEVANDAN_API_TOKEN: 'synthetic-jeevandan-token',
    HIMS_JEEVANDAN_REPORT_HOSTS: 'pacs.example.com', HIMS_JEEVANDAN_SIMULATION_URL: simulation });
  const app = createApplication({ ...config, workerIntervalMs: 20 }, { logger: createLogger({ directory: config.logDir, output: null }) });
  t.after(async () => { await app.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const address = await app.start(0);
  const origin = new URL(simulation).origin;
  const calls = async () => (await fetch(origin + '/jeevandan_hims/__requests')).json();
  let id = 88000;
  const event = (type = 'STUDY_UPLOADED', orderId = 'SYNTHETIC-0001134') => ({
    id: ++id, type, groupId: 2396, reportStatusId: 987654, payload: {
      reportStatusId: 987654, originReferenceId: orderId, hasReport: type === 'SIGNOFF',
      shareLink: 'https://pacs.example.com/share/?link=synthetic-study-token',
      reportPdfLink: type === 'SIGNOFF' ? origin + '/pacs/report.pdf' : undefined,
      ftpPath: 'do-not-send-this.zip',
    },
  });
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
    assert.fail('Jeevandan worker did not settle');
  };
  const jobFor = value => app.repository.listJobs().find(job => job.event_id === value.id);

  await t.test('fetch client and CLI use Bearer worklist queries without creating delivery jobs', async () => {
    const { JeevandanHimsProvider } = require('../../../src/centers/jeevandan');
    const provider = new JeevandanHimsProvider(config);
    const query = { startDate: '2026-12-01', endDate: '2026-12-01', modality: 'CT' };
    const rows = await provider.fetchWorklist(query);
    assert.equal(rows[0].orderId, 'SYNTHETIC-0001134');
    assert.deepEqual((await calls()).at(-1).query, query);
    assert.deepEqual(await provider.fetchWorklist({ ...query, modality: 'US' }), []);
    const wrongToken = new JeevandanHimsProvider({ ...config, providerEnv: { ...config.providerEnv, HIMS_JEEVANDAN_API_TOKEN: 'invalid-token' } });
    await assert.rejects(wrongToken.fetchWorklist(query), { code: 'JEEVANDAN_WORKLIST_HTTP_401', retryable: false });
    const before = (await calls()).length;
    await assert.rejects(provider.fetchWorklist({ ...query, startDate: '2026-02-30' }), { code: 'JEEVANDAN_WORKLIST_DATE_INVALID' });
    assert.equal((await calls()).length, before);
    const { stdout } = await promisify(execFile)(process.execPath, ['src/centers/jeevandan/scripts/fetch-worklist.js',
      '--start-date', query.startDate, '--end-date', query.endDate, '--modality', query.modality], { env: {
      ...process.env, NODE_ENV: 'test', HIMS_JEEVANDAN_API_TOKEN: 'synthetic-jeevandan-token', HIMS_JEEVANDAN_SIMULATION_URL: simulation,
    } });
    assert.equal(JSON.parse(stdout)[0].orderId, 'SYNTHETIC-0001134');
    assert.equal(app.repository.listJobs().length, 0);
  });

  await t.test('default worklist and CLI fetch only today in India; partial custom ranges dispatch nothing', async () => {
    const { JeevandanHimsProvider } = require('../../../src/centers/jeevandan');
    const provider = new JeevandanHimsProvider(config);
    const before = todayWorklistDates();
    await provider.fetchWorklist({ modality: 'CT' });
    const providerCall = (await calls()).at(-1);
    const { stdout } = await promisify(execFile)(process.execPath, ['src/centers/jeevandan/scripts/fetch-worklist.js', '--modality', 'CT'], {
      env: { ...process.env, TZ: 'Pacific/Honolulu', NODE_ENV: 'test', HIMS_JEEVANDAN_API_TOKEN: 'synthetic-jeevandan-token',
        HIMS_JEEVANDAN_SIMULATION_URL: simulation },
    });
    assert.equal(JSON.parse(stdout)[0].orderId, 'SYNTHETIC-0001134');
    for (const call of [providerCall, (await calls()).at(-1)]) {
      assert.ok([before.startDate, todayWorklistDates().startDate].includes(call.query.startDate));
      assert.deepEqual(call.query, { startDate: call.query.startDate, endDate: call.query.startDate, modality: 'CT' });
      assert.equal(call.authenticated, true);
    }
    const count = (await calls()).length;
    await assert.rejects(provider.fetchWorklist({ startDate: '2026-11-01', modality: 'CT' }), { code: 'JEEVANDAN_WORKLIST_DATE_INVALID' });
    assert.equal((await calls()).length, count);
    assert.equal(app.repository.listJobs().length, 0);
  });
  await t.test('upload with multiple recipients sends one Bearer JSON request and duplicate IDs never resend', async () => {
    const before = (await calls()).length;
    const value = event();
    value.payload.recipients = [{ kind: 'PATIENT', mobile: '9876500001' }, { kind: 'REFERRING_DOCTOR', mobile: '9876500002' }];
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal((await calls()).length, before + 1);
    assert.deepEqual((await calls()).at(-1).body, { orderId: value.payload.originReferenceId, shareLink: value.payload.shareLink });
    assert.equal(jobFor(value).status, 'accepted');
    assert.equal((await post({ ...value, id: ++id })).status, 200); await settled();
    assert.equal((await calls()).length, before + 2);
    assert.equal((await calls()).at(-1).authenticated, true);
  });
  await t.test('sign-off without patient data sends PDF bytes and each revised sign-off sends again', async () => {
    const before = (await calls()).length;
    const value = event('SIGNOFF'); delete value.payload.shareLink; delete value.payload.ftpPath;
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal((await post({ ...value, id: ++id })).status, 200); await settled();
    const outgoing = (await calls()).slice(before);
    assert.equal(outgoing.length, 2);
    assert.ok(outgoing.every(call => call.path === '/api/v1/send-report' && call.orderId === value.payload.originReferenceId &&
      call.fieldNames.join(',') === 'orderId,multipartFile' && call.fileType === 'application/pdf' && call.pdfHeader === '%PDF-'));
    assert.equal(jobFor(value).status, 'accepted');
  });
  await t.test('missing vendor fields are durable review jobs and view events make no vendor requests', async () => {
    const before = (await calls()).length;
    for (const [type, field, error] of [
      ['STUDY_UPLOADED', 'originReferenceId', 'JEEVANDAN_ORDER_ID_REQUIRED'],
      ['STUDY_UPLOADED', 'shareLink', 'JEEVANDAN_SHARE_LINK_REQUIRED'],
      ['SIGNOFF', 'reportPdfLink', 'JEEVANDAN_REPORT_REQUIRED'],
    ]) {
      const value = event(type); delete value.payload[field];
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(jobFor(value).status, 'needs_review'); assert.equal(jobFor(value).error_code, error);
    }
    for (const type of ['VIEW_IMAGES_PATIENT', 'VIEW_IMAGES_DOCTOR']) {
      const value = event(type); value.payload.customerReportId = 556677;
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(app.repository.findEvent(value.id).disposition, 'filtered');
    }
    assert.equal((await calls()).length, before);
  });
  await t.test('rate limits retry; uncertain writes require review; authentication and business rejections fail', async () => {
    for (const [order, status] of [['SIM-429', 'retry_wait'], ['SIM-500', 'needs_review'], ['SIM-400', 'failed'],
      ['SIM-401', 'failed'], ['SIM-HTML', 'needs_review'], ['SIM-REDIRECT', 'failed'], ['SIM-REJECTED', 'failed'],
      ['SIM-UNKNOWN', 'needs_review'], ['SIM-JSON-SUCCESS', 'accepted'], ['SIM-URMILA-ACK', 'needs_review'],
      ['SIM-CONFLICT', 'failed'], ['SIM-LARGE-ACK', 'needs_review']]) {
      const value = event('STUDY_UPLOADED', order);
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(jobFor(value).status, status, order);
    }
  });
  await t.test('report acknowledgement errors stay isolated from the upload and do not use Urmila success flags', async () => {
    for (const [order, status] of [['SIM-JSON-SUCCESS', 'accepted'], ['SIM-URMILA-ACK', 'needs_review'],
      ['SIM-CONFLICT', 'failed'], ['SIM-LARGE-ACK', 'needs_review'], ['SIM-500', 'needs_review']]) {
      const value = event('SIGNOFF', order);
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(jobFor(value).status, status, order);
    }
  });
  await t.test('PDF availability retries; HTML, oversized downloads and unapproved hosts never upload', async () => {
    const before = (await calls()).length;
    for (const [suffix, status, error] of [
      ['/not-ready.pdf', 'retry_wait', 'JEEVANDAN_REPORT_HTTP_404'],
      ['/not-pdf', 'failed', 'JEEVANDAN_REPORT_NOT_PDF'],
      ['/too-large.pdf', 'failed', 'JEEVANDAN_REPORT_TOO_LARGE'],
      ['/redirect.pdf', 'retry_wait', 'JEEVANDAN_REPORT_FETCH_FAILED'],
    ]) {
      const value = event('SIGNOFF'); value.payload.reportPdfLink = origin + '/pacs' + suffix;
      assert.equal((await post(value)).status, 200); await settled();
      assert.equal(jobFor(value).status, status); assert.equal(jobFor(value).error_code, error);
    }
    const value = event('SIGNOFF'); value.payload.reportPdfLink = 'https://unapproved.example.com/report.pdf';
    assert.equal((await post(value)).status, 200); await settled();
    assert.equal(jobFor(value).error_code, 'JEEVANDAN_REPORT_HOST_NOT_ALLOWED');
    assert.equal((await calls()).length, before);
  });
  const run = async (file, variables, extra = []) => promisify(execFile)('postman', ['collection', 'run', file,
    '--no-report-events', '--ignore-redirects', '--timeout-request', '5000', '--timeout', '30000',
    ...Object.entries(variables).flatMap(([key, value]) => ['--env-var', key + '=' + value]), ...extra], { timeout: 40000 });
  for (const collection of ['examples/centers/jeevandan/radiology.postman_collection.json', 'examples/centers/jeevandan/radiology-v3']) await t.test('direct collection executes worklist, JSON and file requests with the documented Bearer contract', async () => {
    const before = (await calls()).length;
    const pdf = path.join(directory, 'report.pdf'); fs.writeFileSync(pdf, '%PDF-1.4\n% synthetic fixture\n%%EOF\n');
    const { stdout } = await run(collection, {
      baseUrl: simulation, apiToken: 'synthetic-jeevandan-token', allowLiveHimsWrite: 'true',
      orderId: 'SYNTHETIC-COLLECTION-0001', shareLink: 'https://pacs.example.com/share/?link=synthetic', reportFile: pdf,
    });
    assert.match(stdout, /HTTP 200/);
    const outgoing = (await calls()).slice(before);
    assert.equal(outgoing.length, 3);
    assert.deepEqual(outgoing.map(call => call.path), ['/api/v1/worklist', '/api/v1/orders/mark-uploaded', '/api/v1/send-report']);
    assert.equal(outgoing[2].pdfHeader, '%PDF-');
    assert.equal(outgoing[1].body.orderId, 'SYNTHETIC-COLLECTION-0001');
  });
  await t.test('default write guard skips both POSTs and worklist supports empty results', async () => {
    const before = (await calls()).length;
    await run('examples/centers/jeevandan/radiology.postman_collection.json', { baseUrl: simulation,
      apiToken: 'synthetic-jeevandan-token', modality: 'US' });
    assert.equal((await calls()).length, before + 1);
    assert.equal((await calls()).at(-1).path, '/api/v1/worklist');
  });
  await t.test('invalid date prevents collection HTTP dispatch', async () => {
    const before = (await calls()).length;
    await run('examples/centers/jeevandan/radiology.postman_collection.json', {
      baseUrl: simulation, apiToken: 'synthetic-jeevandan-token', startDate: '2026-02-30',
    });
    assert.equal((await calls()).length, before);
  });
  for (const collection of ['examples/centers/jeevandan/outbox.postman_collection.json', 'examples/centers/jeevandan/outbox-v3']) await t.test('signed outbox collection commits both actions and workers deliver to the Jeevandan simulation', async () => {
    const before = (await calls()).length;
    const jobIds = new Set(app.repository.listJobs().map(job => job.id));
    await run(collection, {
      addonBaseUrl: `http://127.0.0.1:${address.port}`, basicPassword: credentials.password, hmacSecret: credentials.secret,
      groupId: '2396', allowHimsSend: 'true', orderId: 'SYNTHETIC-OUTBOX-0001',
      shareLink: 'https://pacs.example.com/share/?link=synthetic', reportPdfLink: origin + '/pacs/report.pdf',
    });
    await settled();
    const outgoing = (await calls()).slice(before);
    assert.equal(outgoing.length, 2);
    assert.deepEqual(outgoing.map(call => call.path), ['/api/v1/orders/mark-uploaded', '/api/v1/send-report']);
    const jobs = app.repository.listJobs().filter(job => !jobIds.has(job.id));
    assert.equal(jobs.length, 2);
    assert.ok(jobs.every(job => job.status === 'accepted'));
  });
  await t.test('token and report bodies never enter saved group configuration or logs', () => {
    for (const name of fs.readdirSync(config.logDir)) {
      const log = fs.readFileSync(path.join(config.logDir, name), 'utf8');
      for (const sensitive of ['synthetic-jeevandan-token', 'synthetic-study-token', '%PDF-']) assert.equal(log.includes(sensitive), false);
    }
    const snapshots = app.repository.db.prepare('SELECT group_config FROM events').all();
    assert.ok(snapshots.length > 0);
    assert.ok(snapshots.every(row => !row.group_config.includes('synthetic-jeevandan-token')));
  });
});
