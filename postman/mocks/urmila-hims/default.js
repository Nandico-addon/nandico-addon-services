'use strict';

// Derived from API_Documentation.pdf and the user's working cURL. All records,
// acknowledgements and failure controls here are synthetic, never live evidence.
const http = require('node:http');
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const answer = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  if (req.method === 'GET' && url.pathname === '/__requests') return answer(200, await pm.state.get('urmila-hims:requests') || []);
  if (req.headers.authorization || req.headers['x-api-key']) return answer(400, { error: 'Unexpected outbound credentials' });
  let detail;
  if (req.method === 'GET' && url.pathname === '/api/v1/worklist') {
    const dates = ['startDate', 'endDate'].map(key => url.searchParams.get(key));
    if (!dates.every(value => /^\d{4}\/\d{2}\/\d{2}$/.test(value)) || dates[1] < dates[0] ||
        [...url.searchParams.keys()].sort().join(',') !== 'endDate,startDate') return answer(400, { error: 'Invalid query' });
    detail = { query: Object.fromEntries(url.searchParams), rawQuery: url.search };
  } else if (req.method === 'POST' && url.pathname === '/api/v1/mark-uploaded') {
    const body = req.body;
    if (!String(req.headers['content-type']).startsWith('application/json') ||
        typeof body?.orderId !== 'string' || !body.orderId || typeof body.zipFilePath !== 'string' || !body.zipFilePath ||
        Object.keys(body).sort().join(',') !== 'orderId,zipFilePath') return answer(400, { error: 'Expected orderId and zipFilePath JSON' });
    detail = { orderId: body.orderId, body };
  } else if (req.method === 'POST' && url.pathname === '/api/v1/send-report') {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    try {
      const form = await new Response(raw, { headers: { 'Content-Type': req.headers['content-type'] } }).formData();
      const file = form.get('multipartFile'), id = form.get('orderid');
      if (typeof id !== 'string' || !id || !file || file.type !== 'application/pdf' ||
          Buffer.from(await file.arrayBuffer()).subarray(0, 5).toString() !== '%PDF-' || [...form.keys()].join(',') !== 'orderid,multipartFile') throw new Error();
      detail = { orderId: id, fieldNames: [...form.keys()], fileType: file.type, pdfHeader: '%PDF-' };
    } catch { return answer(400, { error: 'Expected lowercase orderid and multipartFile PDF bytes' }); }
  } else return answer(501, { error: 'Endpoint outside the documented Urmila API' });
  const calls = await pm.state.get('urmila-hims:requests') || [];
  calls.push({ method: req.method, path: url.pathname, noCredentials: true, ...detail });
  await pm.state.set('urmila-hims:requests', calls);
  if (req.method === 'GET') {
    const rows = [{ patientName: 'Synthetic Patient', patientAge: '45Y0M', birthDate: '15/06/1981',
      mobileNumber: '+910000000000', referringDoctorName: 'Dr. Synthetic', referringDoctorMobileNumber: '+910000000001',
      modality: '', testName: 'Synthetic investigation', orderId: '0001134' }];
    if (datesForEmpty(url)) return answer(200, []);
    if (url.searchParams.get('startDate') === '2026/02/01') return answer(200, { unexpected: true });
    // Model the JSON-encoded string seen in the user's existing response.
    return answer(200, JSON.stringify(rows));
  }
  if (detail.orderId === 'SIM-429') return answer(429, { error: 'Injected rate limit' });
  if (detail.orderId === 'SIM-500') return answer(500, { error: 'Injected uncertain failure' });
  if (detail.orderId === 'SIM-400') return answer(400, { error: 'Injected rejection' });
  if (detail.orderId === 'SIM-401') return answer(401, { error: 'Injected auth failure' });
  if (detail.orderId === 'SIM-HTML') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>Login</html>'); }
  if (detail.orderId === 'SIM-REDIRECT') { res.writeHead(302, { Location: 'https://example.invalid/never-follow' }); return res.end(); }
  if (detail.orderId === 'SIM-REJECTED') return answer(200, { success: false });
  if (detail.orderId === 'SIM-UNKNOWN') return answer(200, { message: 'unconfirmed' });
  if (detail.orderId === 'SIM-LARGE-ACK') return answer(200, { message: 'x'.repeat(70000) });
  if (detail.orderId === 'SIM-JSON-SUCCESS') return answer(200, { success: true });
  if (detail.orderId === 'SIM-STATUS-SUCCESS') return answer(200, { status: 'success', data: 'Marked as Uploaded' });
  if (detail.orderId === 'SIM-CONFLICT-STATUS') return answer(200, { status: 'success', success: false, data: 'Marked as Uploaded' });
  if (detail.orderId === 'SIM-ERROR-STATUS') return answer(200, { status: 'error', data: 'Synthetic failure' });
  if (detail.orderId === 'SIM-EMPTY-ACK') return answer(200);
  if (detail.orderId === 'SIM-TIMEOUT') { setTimeout(() => answer(200), 500); return; }
  // Match the user's already-received successful upload response. Other
  // failure controls above remain synthetic; report ACK is still provisional.
  if (url.pathname === '/api/v1/mark-uploaded') return answer(200, { status: 'success', data: 'Marked as Uploaded' });
  return answer(200);
}).listen(process.env.PORT || 4503);

function datesForEmpty(url) { return url.searchParams.get('startDate') === '2026/01/01'; }
