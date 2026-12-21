'use strict';

const { ProviderError } = require('../../shared/utils/errors');

function todayWorklistDates(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now).map(part => [part.type, part.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  return { startDate: today, endDate: today };
}

function worklistQuery({ startDate, endDate, modality } = {}) {
  // Normal use requests only today's hospital day. Testing can supply both dates.
  if (startDate === undefined && endDate === undefined) {
    ({ startDate, endDate } = todayWorklistDates());
  }
  for (const value of [startDate, endDate]) {
    const date = new Date(value + 'T00:00:00Z');
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new ProviderError('JEEVANDAN_WORKLIST_DATE_INVALID');
    }
  }
  if (endDate < startDate) throw new ProviderError('JEEVANDAN_WORKLIST_DATE_RANGE_INVALID');
  if (!['CT', 'MRI', 'MR', 'XR', 'US'].includes(modality)) throw new ProviderError('JEEVANDAN_WORKLIST_MODALITY_INVALID');
  return new URLSearchParams({ startDate, endDate, modality });
}

function validateWorklist(response) {
  // The supplied PDF shows a bare array; the user's existing Postman GET on
  // 1 December returned { orders: [...], count: ... }. Accept both explicitly.
  const rows = Array.isArray(response) ? response : response?.orders;
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) ||
      ['patientName', 'birthDate', 'mobileNumber', 'referringDoctorName', 'referringDoctorMobileNumber', 'modality', 'testName', 'orderId']
        .some(key => typeof row[key] !== 'string') || !row.orderId.trim() ||
      row.orderId.length > 256 || /[\r\n\0]/.test(row.orderId) ||
      !(typeof row.patientAge === 'string' || (typeof row.patientAge === 'number' && Number.isFinite(row.patientAge))))) {
    throw new ProviderError('JEEVANDAN_WORKLIST_RESPONSE_INVALID');
  }
  // Return the vendor values unchanged. The calling PACS uses each orderId as
  // its accession / originReferenceId; fetching never selects orders for writes.
  return rows;
}

module.exports = { todayWorklistDates, worklistQuery, validateWorklist };
