'use strict';

const { ProviderError } = require('../../shared/utils/errors');

function todayWorklistDates(now = new Date()) {
  // Urmila is in India; a UTC/server timezone must not shift the hospital day.
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now).map(part => [part.type, part.value]));
  const today = `${parts.year}/${parts.month}/${parts.day}`;
  return { startDate: today, endDate: today };
}

function worklistQuery({ startDate, endDate } = {}) {
  // Normal use fetches only today. Supply both dates explicitly for testing;
  // never silently fill half a custom range from the current date.
  if (startDate === undefined && endDate === undefined) {
    ({ startDate, endDate } = todayWorklistDates());
  }
  for (const value of [startDate, endDate]) {
    const iso = typeof value === 'string' ? value.replaceAll('/', '-') : '';
    const date = new Date(iso + 'T00:00:00Z');
    if (typeof value !== 'string' || !/^\d{4}\/\d{2}\/\d{2}$/.test(value) ||
        !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
      throw new ProviderError('URMILA_WORKLIST_DATE_INVALID');
    }
  }
  if (endDate < startDate) throw new ProviderError('URMILA_WORKLIST_DATE_RANGE_INVALID');
  // No modality parameter is documented or present in the working cURL.
  return new URLSearchParams({ startDate, endDate });
}

function validateWorklist(response) {
  // The existing user-run Postman response displays a JSON-encoded array
  // string. Accept bounded JSON string wrappers as well as a normal array;
  // do not guess envelopes or normalize vendor fields and identifiers.
  let rows = response;
  try {
    for (let depth = 0; typeof rows === 'string' && depth < 3; depth++) rows = JSON.parse(rows);
  } catch { throw new ProviderError('URMILA_WORKLIST_RESPONSE_INVALID'); }
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) ||
      typeof row.orderId !== 'string' || !row.orderId.trim() || row.orderId.length > 256 || /[\r\n\0]/.test(row.orderId))) {
    throw new ProviderError('URMILA_WORKLIST_RESPONSE_INVALID');
  }
  return rows;
}

module.exports = { todayWorklistDates, worklistQuery, validateWorklist };
