'use strict';

function planJobs(event, group) {
  // One action per envelope, independent of recipient count. Revised sign-offs
  // have new envelope IDs; the existing repository handles deduplication.
  if (!group.events.includes(event.type)) return [];
  const action = event.type === 'STUDY_UPLOADED' ? 'mark_uploaded' : event.type === 'SIGNOFF' ? 'send_report' : null;
  return action ? [{ mobile: '', kind: 'HIMS', action, operationKey: null }] : [];
}

module.exports = { planJobs };
