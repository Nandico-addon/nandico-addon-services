'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../../../src/shared/config/env');
const { getGroupConfig, planCenterJobs } = require('../../../src/centers');
const { jeevandanConfig, JeevandanHimsProvider } = require('../../../src/centers/jeevandan');
const { markUploadedPayload, orderId } = require('../../../src/centers/jeevandan/payload');
const { OutboxRepository } = require('../../../src/shared/repositories/outbox.repository');
const { todayWorklistDates, worklistQuery, validateWorklist } = require('../../../src/centers/jeevandan/worklist');

const env = { BASIC_PASSWORD: 'synthetic-password', HMAC_SECRET: 'synthetic-secret',
  HIMS_JEEVANDAN_GROUP_ID: '2396', HIMS_JEEVANDAN_API_TOKEN: 'synthetic-jeevandan-token',
  HIMS_JEEVANDAN_REPORT_HOSTS: 'pacs.example.com' };
const group = jeevandanConfig(env);
const event = { id: 88001, groupId: 2396, type: 'STUDY_UPLOADED', reportStatusId: 987654,
  payload: { reportStatusId: 987654, hasReport: false, originReferenceId: '0001134',
    shareLink: 'https://pacs.example.com/share/?token=synthetic', ftpPath: 'never-send-this.zip' } };

test('Jeevandan activates only with its own positive group and leaves existing configurations intact', () => {
  assert.equal(jeevandanConfig({}), null);
  assert.equal(jeevandanConfig({ HIMS_JEEVANDAN_GROUP_ID: '' }), null);
  for (const id of ['0', '-1', '01', 'wrong', '9007199254740992']) {
    assert.throws(() => jeevandanConfig({ HIMS_JEEVANDAN_GROUP_ID: id }));
  }
  const config = loadConfig(env);
  assert.deepEqual(getGroupConfig(27919, config), getGroupConfig(27919));
  assert.deepEqual(getGroupConfig(48991, config), getGroupConfig(48991));
  assert.equal(getGroupConfig(2396), null);
  assert.equal(getGroupConfig(2396, config).provider, 'jeevandan_hims');
  for (const id of ['27919', '48991']) {
    assert.throws(() => loadConfig({ ...env, HIMS_JEEVANDAN_GROUP_ID: id }), /unique positive PACS group ID/);
  }
  const snapshot = getGroupConfig(2396, config);
  assert.equal(JSON.stringify(snapshot).includes(env.HIMS_JEEVANDAN_API_TOKEN), false);
  snapshot.events.length = 0;
  assert.deepEqual(getGroupConfig(2396, config).events, ['STUDY_UPLOADED', 'SIGNOFF']);
  assert.throws(() => loadConfig({ ...env, NODE_ENV: 'production', HIMS_JEEVANDAN_SIMULATION_URL: 'http://127.0.0.1:4900/jeevandan_hims/api/v1' }), /Remove HIMS_JEEVANDAN_SIMULATION_URL/);
  assert.throws(() => loadConfig({ ...env, HIMS_JEEVANDAN_MAX_PDF_BYTES: '0' }), /Invalid HIMS_JEEVANDAN_MAX_PDF_BYTES/);
});

test('Jeevandan requires its own Bearer token, confines endpoints and PDF downloads', () => {
  const provider = new JeevandanHimsProvider(loadConfig(env));
  assert.equal(provider.isConfigured(group, 'STUDY_UPLOADED'), true);
  assert.equal(provider.isConfigured(group, 'SIGNOFF'), true);
  assert.equal(provider.isConfigured(group, 'VIEW_IMAGES_PATIENT'), false);
  assert.equal(provider.isConfigured({ ...group, provider: 'urmila_hims' }, 'SIGNOFF'), false);
  assert.equal(provider.endpoint('mark_uploaded').href, 'https://api.jeevandanhealth.org/api/v1/orders/mark-uploaded');
  assert.equal(provider.endpoint('send_report').href, 'https://api.jeevandanhealth.org/api/v1/send-report');
  for (const value of ['', 'Bearer invalid', 'bad\r\ntoken']) {
    assert.equal(new JeevandanHimsProvider(loadConfig({ ...env, HIMS_JEEVANDAN_API_TOKEN: value })).isConfigured(group, 'STUDY_UPLOADED'), false);
  }
  assert.equal(new JeevandanHimsProvider(loadConfig({ ...env, HIMS_JEEVANDAN_REPORT_HOSTS: '' })).isConfigured(group, 'SIGNOFF'), false);
  assert.equal(provider.isConfigured({ ...group, groupId: 0 }, 'STUDY_UPLOADED'), false);
  assert.equal(provider.reportUrl('https://pacs.example.com/report.pdf?token=synthetic').hostname, 'pacs.example.com');
  for (const url of ['http://pacs.example.com/report.pdf', 'https://other.example.com/report.pdf',
    'https://user:pass@pacs.example.com/report.pdf', 'https://pacs.example.com:444/report.pdf', 'http://127.0.0.1/private']) {
    assert.throws(() => provider.reportUrl(url));
  }
  for (const url of ['http://localhost:4900/jeevandan_hims/api/v1', 'https://example.com/api/v1',
    'http://127.0.0.1:4900/krj_hims/hmserp/api/Patient', 'http://127.0.0.1:4900/jeevandan_hims/api/v1?x=1']) {
    const unsafe = new JeevandanHimsProvider(loadConfig({ ...env, HIMS_JEEVANDAN_SIMULATION_URL: url }));
    assert.equal(unsafe.isConfigured(group, 'STUDY_UPLOADED'), false);
  }
});

test('Jeevandan uses a separate group while the live Urmila group remains unchanged', () => {
  const baseline = loadConfig({ ...env, HIMS_JEEVANDAN_GROUP_ID: '', HIMS_URMILA_GROUP_ID: '2396' });
  const config = loadConfig({ ...env, HIMS_JEEVANDAN_GROUP_ID: '900002', HIMS_URMILA_GROUP_ID: '2396' });
  for (const id of [2396, 27919, 48991]) assert.deepEqual(getGroupConfig(id, config), getGroupConfig(id, baseline));
  assert.equal(getGroupConfig(900002, config).provider, 'jeevandan_hims');
  assert.throws(() => loadConfig({ ...env, HIMS_URMILA_GROUP_ID: '2396' }), /unique positive PACS group ID/);
});

test('Jeevandan rejects mismatched event actions before any HTTP dispatch', async () => {
  const provider = new JeevandanHimsProvider(loadConfig(env));
  for (const [type, action] of [['STUDY_UPLOADED', 'send_report'], ['SIGNOFF', 'mark_uploaded'], ['VIEW_IMAGES_PATIENT', 'mark_uploaded']]) {
    await assert.rejects(provider.send({ group, action, event: { ...event, type } }), { code: 'JEEVANDAN_ACTION_INVALID' });
  }
});

test('Jeevandan today default follows Indian midnight, year rollover and leap days', () => {
  for (const [instant, day] of [['2026-12-19T18:29:59Z', '2026-12-19'], ['2026-12-19T18:30:00Z', '2026-12-20'],
    ['2026-12-31T18:30:00Z', '2027-01-01'], ['2028-02-28T18:30:00Z', '2028-02-29']]) {
    assert.deepEqual(todayWorklistDates(new Date(instant)), { startDate: day, endDate: day });
  }
  for (const query of [{ startDate: '2026-11-01', modality: 'CT' }, { endDate: '2026-11-01', modality: 'CT' }]) {
    assert.throws(() => worklistQuery(query), { code: 'JEEVANDAN_WORKLIST_DATE_INVALID' });
  }
});

test('worklist order identifiers remain unchanged and upload sends only lower camelCase share-link fields', () => {
  assert.equal(orderId(event), '0001134');
  assert.deepEqual(markUploadedPayload(event), { orderId: '0001134', shareLink: event.payload.shareLink });
  for (const value of [undefined, '', 1134, 'bad\nvalue']) {
    assert.throws(() => orderId({ payload: { originReferenceId: value } }), { code: 'JEEVANDAN_ORDER_ID_REQUIRED', requiresReview: true });
  }
  for (const value of [undefined, '', 'http://pacs.example.com/view', 'https://user:pass@pacs.example.com/view']) {
    assert.throws(() => markUploadedPayload({ payload: { ...event.payload, shareLink: value } }), { code: 'JEEVANDAN_SHARE_LINK_REQUIRED', requiresReview: true });
  }
});

test('saved jobs preserve their center, configuration and envelope deduplication across restart', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jeevandan-unit-'));
  let repository = new OutboxRepository(directory);
  t.after(() => { repository.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const accept = value => repository.accept(value, group, Buffer.from(JSON.stringify(value)), 'synthetic-request');
  accept(event);
  assert.equal(accept(event).duplicate, true);
  accept({ ...event, id: 88002 });
  repository.close(); repository = new OutboxRepository(directory);
  assert.equal(repository.listJobs().length, 2);
  const job = repository.claimJob();
  assert.deepEqual(job.group, group);
  assert.equal(job.event.payload.originReferenceId, '0001134');
  assert.deepEqual(planCenterJobs({ ...event, type: 'SIGNOFF' }, group).map(job => job.action), ['send_report']);
  assert.deepEqual(planCenterJobs({ ...event, type: 'VIEW_IMAGES_PATIENT' }, group), []);
  assert.equal(repository.recoverInterruptedJobs(), 1);
  assert.equal(repository.getJob(job.id).status, 'needs_review');
});

test('worklist dates are real inclusive ranges and responses preserve string order IDs', () => {
  assert.equal(worklistQuery({ startDate: '2026-12-01', endDate: '2026-12-01', modality: 'CT' }).toString(),
    'startDate=2026-12-01&endDate=2026-12-01&modality=CT');
  for (const query of [undefined, { startDate: '2026-02-30', endDate: '2026-12-01', modality: 'CT' },
    { startDate: '2026-12-02', endDate: '2026-12-01', modality: 'CT' },
    { startDate: '2026-12-01', endDate: '2026-12-01', modality: 'UNKNOWN' }]) {
    assert.throws(() => worklistQuery(query));
  }
  const rows = [{ patientName: 'Synthetic Patient', patientAge: '45', birthDate: '1981-06-15', mobileNumber: '+910000000000',
    referringDoctorName: 'Dr. Synthetic', referringDoctorMobileNumber: '+910000000001', modality: 'CT', testName: 'Synthetic test', orderId: '0001134' }];
  assert.equal(validateWorklist(rows), rows);
  assert.equal(validateWorklist({ orders: rows, count: 1 }), rows);
  assert.equal(validateWorklist(rows)[0].orderId, '0001134');
  assert.deepEqual(validateWorklist([]), []);
  assert.deepEqual(validateWorklist({ orders: [], count: 0 }), []);
  for (const invalid of [null, {}, { orders: null }, { orders: {} }, { orders: [null] }, [null], [{ ...rows[0], orderId: 1134 }], [{ ...rows[0], orderId: '' }]]) {
    assert.throws(() => validateWorklist(invalid), { code: 'JEEVANDAN_WORKLIST_RESPONSE_INVALID' });
  }
});
