'use strict';

// Jeevandan v1.0 (29 November 2026). All records and failure controls are synthetic.
const http = require('node:http');
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const answer = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  if (req.method === 'GET' && url.pathname === '/__requests') return answer(200, await pm.state.get('jeevandan-hims:requests') || []);
  if (req.headers.authorization !== 'Bearer synthetic-jeevandan-token') return answer(401, { error: 'Unauthorized' });
  let detail;
  if (req.method === 'GET' && url.pathname === '/api/v1/worklist') {
    const dates = ['startDate', 'endDate'].map(key => url.searchParams.get(key));
    if (!dates.every(value => /^\d{4}-\d{2}-\d{2}$/.test(value)) || dates[1] < dates[0] ||
        !['CT', 'MRI', 'MR', 'XR', 'US'].includes(url.searchParams.get('modality'))) return answer(400, { error: 'Invalid query' });
    detail = { query: Object.fromEntries(url.searchParams) };
  } else if (req.method === 'POST' && url.pathname === '/api/v1/orders/mark-uploaded') {
    const body = req.body;
    if (!String(req.headers['content-type']).startsWith('application/json') || typeof body?.orderId !== 'string' || !body.orderId ||
        typeof body.shareLink !== 'string' || !body.shareLink.startsWith('https://') || Object.keys(body).sort().join(',') !== 'orderId,shareLink') {
      return answer(400, { error: 'Expected orderId and shareLink JSON' });
    }
    detail = { orderId: body.orderId, body };
  } else if (req.method === 'POST' && url.pathname === '/api/v1/send-report') {
    const type = req.headers['content-type'];
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    try {
      const form = await new Response(raw, { headers: { 'Content-Type': type } }).formData();
      const file = form.get('multipartFile');
      const orderId = form.get('orderId');
      if (typeof orderId !== 'string' || !orderId || !file || file.type !== 'application/pdf' ||
          Buffer.from(await file.arrayBuffer()).subarray(0, 5).toString() !== '%PDF-' || [...form.keys()].join(',') !== 'orderId,multipartFile') throw new Error();
      detail = { orderId, fieldNames: [...form.keys()], fileType: file.type, pdfHeader: '%PDF-' };
    } catch { return answer(400, { error: 'Expected orderId and multipartFile PDF bytes' }); }
  } else return answer(501, { error: 'Endpoint outside the documented integration' });
  const calls = await pm.state.get('jeevandan-hims:requests') || [];
  calls.push({ path: url.pathname, authenticated: true, ...detail });
  await pm.state.set('jeevandan-hims:requests', calls);
  if (req.method === 'GET') return answer(200, url.searchParams.get('modality') === 'US' ? [] : [{
    patientName: 'Synthetic Patient', patientAge: 45, birthDate: '1981-06-15', mobileNumber: '+910000000000',
    referringDoctorName: 'Dr. Synthetic', referringDoctorMobileNumber: '+910000000001',
    modality: url.searchParams.get('modality'), testName: 'Synthetic investigation', orderId: 'SYNTHETIC-0001134',
  }]);
  if (detail.orderId === 'SIM-429') return answer(429, { error: 'Injected rate limit' });
  if (detail.orderId === 'SIM-500') return answer(500, { error: 'Injected uncertain failure' });
  if (detail.orderId === 'SIM-400') return answer(400, { error: 'Injected rejection' });
  if (detail.orderId === 'SIM-401') return answer(401, { error: 'Injected expired token' });
  if (detail.orderId === 'SIM-HTML') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>Login</html>'); }
  if (detail.orderId === 'SIM-REDIRECT') { res.writeHead(302, { Location: 'https://example.invalid/never-follow' }); return res.end(); }
  if (detail.orderId === 'SIM-REJECTED') return answer(200, { success: false });
  if (detail.orderId === 'SIM-UNKNOWN') return answer(200, { message: 'unknown' });
  if (detail.orderId === 'SIM-JSON-SUCCESS') return answer(200, { success: true });
  if (detail.orderId === 'SIM-URMILA-ACK') return answer(200, { status: 'success', data: 'Synthetic upload response from another contract' });
  if (detail.orderId === 'SIM-CONFLICT') return answer(200, { success: true, IsSuccess: false });
  if (detail.orderId === 'SIM-LARGE-ACK') return answer(200, { message: 'x'.repeat(70000) });
  // Report empty-200 success is a UAT assumption; the source PDF omits its ACK.
  return answer(200);
}).listen(process.env.PORT || 4501);
