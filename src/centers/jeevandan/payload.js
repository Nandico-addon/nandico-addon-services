'use strict';

const { ProviderError } = require('../../shared/utils/errors');

function orderId(event) {
  const value = event.payload.originReferenceId;
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\r\n\0]/.test(value)) {
    throw new ProviderError('JEEVANDAN_ORDER_ID_REQUIRED', { requiresReview: true });
  }
  // Retain the worklist orderId byte-for-byte, including leading zeros.
  return value;
}

function markUploadedPayload(event) {
  const id = orderId(event);
  const shareLink = event.payload.shareLink;
  try {
    if (typeof shareLink !== 'string' || !shareLink.trim() || shareLink.length > 4096 || /[\r\n\0]/.test(shareLink)) throw new Error();
    const url = new URL(shareLink);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
  } catch { throw new ProviderError('JEEVANDAN_SHARE_LINK_REQUIRED', { requiresReview: true }); }
  return { orderId: id, shareLink };
}

function reportForm(id, bytes) {
  const form = new FormData();
  form.set('orderId', id);
  form.set('multipartFile', new Blob([bytes], { type: 'application/pdf' }), 'report.pdf');
  return form;
}

module.exports = { orderId, markUploadedPayload, reportForm };
