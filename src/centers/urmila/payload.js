'use strict';

const { ProviderError } = require('../../shared/utils/errors');

function orderId(event) {
  const value = event.payload.originReferenceId;
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\r\n\0]/.test(value)) {
    throw new ProviderError('URMILA_ORDER_ID_REQUIRED', { requiresReview: true });
  }
  return value; // Preserve the worklist's exact ID, including leading zeros.
}

function reportForm(id, bytes) {
  const form = new FormData();
  form.set('orderid', id); // Urmila's spelling is all lowercase, unlike Jeevandan.
  form.set('multipartFile', new Blob([bytes], { type: 'application/pdf' }), 'report.pdf');
  return form;
}

function markUploadedPayload(event, group) {
  // Match KRJ's PACS input, with Urmila's own lower camelCase HTTP fields.
  // A viewer shareLink is not the ZIP location; never use it as a fallback.
  const value = event.payload[group.zipField];
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\r\n\0]/.test(value)) {
    throw new ProviderError('URMILA_ZIP_PATH_REQUIRED', { requiresReview: true });
  }
  return { orderId: orderId(event), zipFilePath: value };
}

module.exports = { orderId, reportForm, markUploadedPayload };
