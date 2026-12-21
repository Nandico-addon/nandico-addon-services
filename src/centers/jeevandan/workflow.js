'use strict';

function planJobs(event, group) {
  if (!group.events.includes(event.type)) return [];
  const action = event.type === 'STUDY_UPLOADED' ? 'mark_uploaded' : event.type === 'SIGNOFF' ? 'send_report' : null;
  // One action per envelope, regardless of recipients. Envelope IDs handle
  // deduplication; new upload/sign-off IDs retain revised links and reports.
  return action ? [{ mobile: '', kind: 'HIMS', action, operationKey: null }] : [];
}

module.exports = { planJobs };
