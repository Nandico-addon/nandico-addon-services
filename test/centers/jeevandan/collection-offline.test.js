'use strict';

// Offline sandbox checks only. No HTTP, report file reads or uploads.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const collection = require('../../../examples/centers/jeevandan/radiology.postman_collection.json');
const { validateWorklist } = require('../../../src/centers/jeevandan/worklist');

function prepare(overrides = {}, requestName = 'Mark uploaded') {
  const values = new Map(collection.variable.map(value => [value.key, value.value]));
  for (const [key, value] of Object.entries(overrides)) values.set(key, value);
  const state = { skipped: false, messages: [] };
  const context = { URL, pm: {
    request: { method: 'POST' }, info: { requestName },
    variables: { get: key => values.get(key), set: (key, value) => values.set(key, value) },
    execution: { skipRequest: () => { state.skipped = true; } },
  }, console: { warn: message => state.messages.push(message), error: message => state.messages.push(message) } };
  try { vm.runInNewContext(collection.event[0].script.exec.join('\n'), context); }
  catch (error) { state.error = error.message; }
  return { ...state, values };
}

test('both writes skip with a clear diagnostic while the write switch is off', () => {
  for (const name of ['Mark uploaded', 'Send report PDF']) {
    const result = prepare({}, name);
    assert.equal(result.skipped, true);
    assert.match(result.messages.join('\n'), /allowLiveHimsWrite/);
    assert.equal(result.values.has('markUploadedBody'), false);
  }
});

test('missing shareLink blocks mark-uploaded and diagnostics do not expose token or order', () => {
  const result = prepare({ allowLiveHimsWrite: 'true', apiToken: 'synthetic-private-token', orderId: 'SYNTHETIC-0001134' });
  assert.equal(result.skipped, true);
  assert.match(result.error, /HTTPS imaging shareLink/);
  assert.equal(result.messages.join('\n').includes('synthetic-private-token'), false);
  assert.equal(result.messages.join('\n').includes('SYNTHETIC-0001134'), false);
});

test('enabled mark-uploaded prepares exact JSON in memory without a transport', () => {
  const result = prepare({ allowLiveHimsWrite: 'true', apiToken: 'synthetic-token', orderId: '0001134', shareLink: 'https://pacs.example.com/synthetic' });
  assert.equal(result.skipped, false);
  assert.equal(result.error, undefined);
  assert.deepEqual(JSON.parse(result.values.get('markUploadedBody')), { orderId: '0001134', shareLink: 'https://pacs.example.com/synthetic' });
});

function expect(value) {
  const equal = other => assert.equal(value, other);
  return { to: { equal, match: pattern => assert.match(value, pattern),
    include: other => assert.ok(value.includes(other)), be: { a: type => assert.equal(typeof value, type) } },
    not: { to: { equal: other => assert.notEqual(value, other) } } };
}

test('saved response assertions accept both observed wrapper and documented arrays offline', () => {
  const rows = [{ patientName: 'Synthetic Patient', patientAge: 45, birthDate: '1981-06-15',
    mobileNumber: '+910000000000', referringDoctorName: 'Dr. Synthetic', referringDoctorMobileNumber: '+910000000001',
    modality: 'CT', testName: 'Synthetic investigation', orderId: '0001134' }];
  for (const body of [rows, { orders: rows, count: 1 }, [], { orders: [], count: 0 }]) {
    const tests = [];
    vm.runInNewContext(collection.item[0].event[0].script.exec.join('\n'), { pm: {
      expect, test: (name, callback) => { callback(); tests.push(name); },
      response: { json: () => body, headers: { get: () => 'application/json' }, to: { have: { status: value => assert.equal(value, 200) } } },
    } });
    assert.equal(tests.length, 4);
    assert.equal(validateWorklist(body).length, Array.isArray(body) ? body.length : body.orders.length);
  }
});
