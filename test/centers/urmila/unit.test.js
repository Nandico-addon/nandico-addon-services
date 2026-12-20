'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../../../src/shared/config/env');
const { getGroupConfig, planCenterJobs } = require('../../../src/centers');
const { urmilaConfig, UrmilaHimsProvider } = require('../../../src/centers/urmila');
const { orderId, reportForm, markUploadedPayload } = require('../../../src/centers/urmila/payload');
const { todayWorklistDates, worklistQuery, validateWorklist } = require('../../../src/centers/urmila/worklist');
const { OutboxRepository } = require('../../../src/shared/repositories/outbox.repository');

const env = { BASIC_PASSWORD: 'synthetic-password', HMAC_SECRET: 'synthetic-secret',
  HIMS_URMILA_GROUP_ID: '900003', HIMS_URMILA_REPORT_HOSTS: 'pacs.example.com', HIMS_JEEVANDAN_GROUP_ID: '2396' };
const group = urmilaConfig(env);
const event = { id: 89001, groupId: 900003, type: 'SIGNOFF', reportStatusId: 987654,
  payload: { reportStatusId: 987654, hasReport: true, originReferenceId: '0001134',
    reportPdfLink: 'https://pacs.example.com/report.pdf' } };

test('Urmila stays inactive without its own group; every existing center keeps its configuration', () => {
  assert.equal(urmilaConfig({}), null);
  assert.equal(urmilaConfig({ HIMS_URMILA_GROUP_ID: '' }), null);
  for (const id of ['0', '-1', '01', 'wrong', '9007199254740992']) {
    assert.throws(() => urmilaConfig({ HIMS_URMILA_GROUP_ID: id }));
  }
  const config = loadConfig(env);
  const existing = loadConfig({ ...env, HIMS_URMILA_GROUP_ID: '' });
  for (const id of [27919, 48991, 2396].filter(id => getGroupConfig(id, existing))) {
    assert.deepEqual(getGroupConfig(id, config), getGroupConfig(id, loadConfig({ ...env, HIMS_URMILA_GROUP_ID: '' })));
    assert.throws(() => loadConfig({ ...env, HIMS_URMILA_GROUP_ID: String(id) }), /unique positive PACS group ID/);
  }
  assert.equal(getGroupConfig(900003), null);
  assert.equal(getGroupConfig(900003, config).provider, 'urmila_hims');
  const snapshot = getGroupConfig(900003, config); snapshot.events.length = 0;
  assert.deepEqual(getGroupConfig(900003, config).events, ['STUDY_UPLOADED', 'SIGNOFF']);
  assert.throws(() => loadConfig({ ...env, NODE_ENV: 'production', HIMS_URMILA_SIMULATION_URL: 'http://127.0.0.1:4900/urmila_hims/api/v1' }), /Remove HIMS_URMILA_SIMULATION_URL/);
  assert.throws(() => loadConfig({ ...env, HIMS_URMILA_MAX_PDF_BYTES: '0' }), /Invalid HIMS_URMILA_MAX_PDF_BYTES/);
});

test('Urmila confines endpoints and report hosts without inheriting another hospital token', () => {
  const provider = new UrmilaHimsProvider(loadConfig(env));
  assert.equal(provider.isConfigured(group, 'SIGNOFF'), true);
  assert.equal(provider.isConfigured(group, 'STUDY_UPLOADED'), true);
  assert.equal(provider.endpoint('send_report').href, 'https://rdinterface.umhraipur.com/api/v1/send-report');
  assert.equal(provider.endpoint('fetch_worklist').href, 'https://rdinterface.umhraipur.com/api/v1/worklist');
  assert.equal(provider.endpoint('mark_uploaded').href, 'https://rdinterface.umhraipur.com/api/v1/mark-uploaded');
  assert.throws(() => provider.endpoint('unknown'), { code: 'URMILA_ACTION_INVALID' });
  assert.equal(new UrmilaHimsProvider(loadConfig({ ...env, HIMS_URMILA_REPORT_HOSTS: '' })).isConfigured(group, 'STUDY_UPLOADED'), true);
  assert.equal(new UrmilaHimsProvider(loadConfig({ ...env, HIMS_URMILA_REPORT_HOSTS: '' })).isConfigured(group, 'SIGNOFF'), false);
  assert.equal(provider.isConfigured({ ...group, provider: 'jeevandan_hims' }, 'SIGNOFF'), false);
  assert.equal(provider.reportUrl('https://pacs.example.com/report.pdf?token=synthetic').hostname, 'pacs.example.com');
  for (const url of ['http://pacs.example.com/report.pdf', 'https://other.example.com/report.pdf',
    'https://user:pass@pacs.example.com/report.pdf', 'https://pacs.example.com:444/report.pdf', 'http://127.0.0.1/private',
    'https://pacs.example.com/report.pdf#fragment']) assert.throws(() => provider.reportUrl(url));
  for (const url of ['http://localhost:4900/urmila_hims/api/v1', 'https://example.com/api/v1',
    'http://127.0.0.1:4900/jeevandan_hims/api/v1', 'http://127.0.0.1:4900/urmila_hims/api/v1?x=1']) {
    assert.equal(new UrmilaHimsProvider(loadConfig({ ...env, HIMS_URMILA_SIMULATION_URL: url })).isConfigured(group, 'SIGNOFF'), false);
  }
});

test('Urmila study uploads map exact PACS ftpPath into lower camelCase zipFilePath without viewer fallback', () => {
  const upload = { ...event, type: 'STUDY_UPLOADED', payload: { ...event.payload, ftpPath: 'https://pacs.example.com/reports/0001134.zip',
    shareLink: 'https://pacs.example.com/view/not-a-zip' } };
  assert.deepEqual(markUploadedPayload(upload, group), { orderId: '0001134', zipFilePath: upload.payload.ftpPath });
  for (const ftpPath of [undefined, '', 133, 'bad\npath', 'x'.repeat(4097)]) {
    assert.throws(() => markUploadedPayload({ ...upload, payload: { ...upload.payload, ftpPath } }, group),
      { code: 'URMILA_ZIP_PATH_REQUIRED', requiresReview: true });
  }
  const historical = { ...group, events: ['SIGNOFF'] }; delete historical.zipField;
  assert.equal(new UrmilaHimsProvider(loadConfig(env)).isConfigured(historical, 'SIGNOFF'), true);
  assert.deepEqual(planCenterJobs(event, historical).map(job => job.action), ['send_report']);
});

test('Urmila sends exact lowercase orderid and actual PDF bytes with leading zeros preserved', async () => {
  assert.equal(orderId(event), '0001134');
  for (const value of [undefined, '', 1134, 'bad\nvalue']) {
    assert.throws(() => orderId({ payload: { originReferenceId: value } }), { code: 'URMILA_ORDER_ID_REQUIRED', requiresReview: true });
  }
  const bytes = Buffer.from('%PDF-1.4\n% synthetic\n%%EOF');
  const form = reportForm(orderId(event), bytes);
  assert.deepEqual([...form.keys()], ['orderid', 'multipartFile']);
  assert.equal(form.get('orderid'), '0001134');
  assert.equal(form.has('orderId'), false);
  assert.deepEqual(Buffer.from(await form.get('multipartFile').arrayBuffer()), bytes);
});

test('Urmila today-only worklist uses the hospital day across Indian midnight and year boundaries', () => {
  for (const [instant, day] of [
    ['2026-12-19T18:29:59Z', '2026/12/19'],
    ['2026-12-19T18:30:00Z', '2026/12/20'],
    ['2026-12-31T18:30:00Z', '2027/01/01'],
    ['2028-02-28T18:30:00Z', '2028/02/29'],
  ]) {
    assert.deepEqual(todayWorklistDates(new Date(instant)), { startDate: day, endDate: day });
  }
});

test('Urmila worklist encodes real slash dates, unwraps JSON string arrays, and preserves vendor fields', () => {
  assert.equal(worklistQuery({ startDate: '2026/11/01', endDate: '2026/12/11' }).toString(),
    'startDate=2026%2F11%2F01&endDate=2026%2F12%2F11');
  for (const query of [{ startDate: '2026/11/01' }, { endDate: '2026/12/11' },
    { startDate: '', endDate: '' }, { startDate: '2026/02/30', endDate: '2026/12/11' },
    { startDate: '2026-11-01', endDate: '2026/12/11' }, { startDate: '2026/12/12', endDate: '2026/12/11' }]) {
    assert.throws(() => worklistQuery(query));
  }
  const rows = [{ orderId: '0001134', patientName: 'Synthetic Patient', birthDate: '15/06/1981', modality: '', extra: 'retain' }];
  assert.equal(validateWorklist(rows), rows);
  assert.deepEqual(validateWorklist(JSON.stringify(rows)), rows);
  assert.deepEqual(validateWorklist(JSON.stringify(JSON.stringify(rows))), rows);
  assert.deepEqual(validateWorklist('[]'), []);
  for (const invalid of [null, {}, { orders: rows }, [null], [{ orderId: 1134 }], [{ orderId: '' }], 'invalid',
    JSON.stringify(JSON.stringify(JSON.stringify(JSON.stringify(rows))))]) {
    assert.throws(() => validateWorklist(invalid), { code: 'URMILA_WORKLIST_RESPONSE_INVALID' });
  }
});

test('Urmila jobs survive restart with immutable snapshots and envelope deduplication', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'urmila-unit-'));
  let repository = new OutboxRepository(directory);
  t.after(() => { repository.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const accept = value => repository.accept(value, group, Buffer.from(JSON.stringify(value)), 'synthetic-request');
  accept(event); assert.equal(accept(event).duplicate, true); accept({ ...event, id: 89002 });
  repository.close(); repository = new OutboxRepository(directory);
  assert.equal(repository.listJobs().length, 2);
  const job = repository.claimJob();
  assert.deepEqual(job.group, group);
  assert.equal(job.event.payload.originReferenceId, '0001134');
  assert.deepEqual(planCenterJobs(event, group).map(job => job.action), ['send_report']);
  assert.deepEqual(planCenterJobs({ ...event, type: 'STUDY_UPLOADED' }, group).map(job => job.action), ['mark_uploaded']);
  for (const type of ['VIEW_IMAGES_PATIENT', 'VIEW_IMAGES_DOCTOR']) {
    assert.deepEqual(planCenterJobs({ ...event, type }, group), []);
  }
  assert.equal(repository.recoverInterruptedJobs(), 1);
  assert.equal(repository.getJob(job.id).status, 'needs_review');
});
