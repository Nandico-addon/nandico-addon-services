'use strict';

const http = require('node:http');
const https = require('node:https');
const { ProviderError } = require('../../shared/utils/errors');
const { orderId, markUploadedPayload, reportForm } = require('./payload');
const { BASE_URL } = require('./config');
const { worklistQuery, validateWorklist } = require('./worklist');

class JeevandanHimsProvider {
  constructor(config) { this.config = config; }

  endpoint(action) {
    const suffix = action === 'fetch_worklist' ? '/worklist' : action === 'mark_uploaded' ? '/orders/mark-uploaded' : action === 'send_report' ? '/send-report' : null;
    if (!suffix) throw new ProviderError('JEEVANDAN_ACTION_INVALID');
    const override = this.config.providerEnv.HIMS_JEEVANDAN_SIMULATION_URL;
    if (!override) return new URL(BASE_URL + suffix);
    try {
      const url = new URL(override);
      if (this.config.production || this.config.providerEnv.NODE_ENV === 'production' || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
          !url.port || url.pathname !== '/jeevandan_hims/api/v1' || url.username || url.password || url.search || url.hash) throw new Error();
      return new URL(override + suffix);
    } catch { throw new ProviderError('JEEVANDAN_SIMULATION_URL_INVALID'); }
  }

  isConfigured(group, eventType) {
    try {
      if (!['STUDY_UPLOADED', 'SIGNOFF'].includes(eventType)) return false;
      this.endpoint(eventType === 'SIGNOFF' ? 'send_report' : 'mark_uploaded');
      return Number.isSafeInteger(group.groupId) && group.groupId > 0 && group.provider === 'jeevandan_hims' &&
        Boolean(this.token(group)) && group.baseUrl === BASE_URL && group.jobMode === 'hims' && group.events.includes(eventType) &&
        (eventType !== 'SIGNOFF' || Boolean(this.config.providerEnv.HIMS_JEEVANDAN_REPORT_HOSTS?.trim()));
    } catch { return false; }
  }

  token(group) {
    const value = this.config.providerEnv[group.credentialRefs?.token];
    return typeof value === 'string' && /^[A-Za-z0-9._~+\/-]+=*$/.test(value) ? value : null;
  }

  async fetchWorklist(query) {
    const parameters = worklistQuery(query);
    const token = this.token({ credentialRefs: { token: 'HIMS_JEEVANDAN_API_TOKEN' } });
    if (!token) throw new ProviderError('JEEVANDAN_NOT_CONFIGURED');
    const url = this.endpoint('fetch_worklist');
    url.search = parameters.toString();
    let response;
    try {
      response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(this.config.providerTimeoutMs) });
    } catch { throw new ProviderError('JEEVANDAN_WORKLIST_FETCH_FAILED', { retryable: true }); }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new ProviderError(`JEEVANDAN_WORKLIST_HTTP_${response.status}`, {
        retryable: response.status === 408 || response.status === 429 || response.status >= 500,
      });
    }
    if (!/application\/json/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      throw new ProviderError('JEEVANDAN_WORKLIST_RESPONSE_INVALID');
    }
    const maximum = 5 * 1024 * 1024;
    if (Number(response.headers.get('content-length')) > maximum) {
      await response.body?.cancel();
      throw new ProviderError('JEEVANDAN_WORKLIST_TOO_LARGE');
    }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of response.body || []) {
        size += chunk.length;
        if (size > maximum) throw new ProviderError('JEEVANDAN_WORKLIST_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError('JEEVANDAN_WORKLIST_FETCH_FAILED', { retryable: true });
    }
    let rows;
    try { rows = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { throw new ProviderError('JEEVANDAN_WORKLIST_RESPONSE_INVALID'); }
    return validateWorklist(rows);
  }

  reportUrl(value) {
    let url;
    try { url = new URL(value); } catch { throw new ProviderError('JEEVANDAN_REPORT_URL_INVALID'); }
    if (url.username || url.password || url.hash) throw new ProviderError('JEEVANDAN_REPORT_URL_INVALID');
    const simulation = this.config.providerEnv.HIMS_JEEVANDAN_SIMULATION_URL;
    if (simulation && !this.config.production) {
      const base = this.endpoint('send_report');
      if (url.origin === base.origin && url.pathname.startsWith('/pacs/')) return url;
    }
    const hosts = String(this.config.providerEnv.HIMS_JEEVANDAN_REPORT_HOSTS || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
    if (url.protocol !== 'https:' || (url.port && url.port !== '443') || !hosts.includes(url.hostname.toLowerCase())) {
      throw new ProviderError('JEEVANDAN_REPORT_HOST_NOT_ALLOWED');
    }
    return url;
  }

  async downloadPdf(value) {
    const url = this.reportUrl(value);
    const maximum = this.config.jeevandanMaxPdfBytes || 20 * 1024 * 1024;
    let response;
    try {
      response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(this.config.providerTimeoutMs) });
    } catch { throw new ProviderError('JEEVANDAN_REPORT_FETCH_FAILED', { retryable: true }); }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderError(`JEEVANDAN_REPORT_HTTP_${response.status}`, {
        retryable: [404, 408, 429].includes(response.status) || response.status >= 500,
      });
    }
    if (Number(response.headers.get('content-length')) > maximum) {
      await response.body?.cancel();
      throw new ProviderError('JEEVANDAN_REPORT_TOO_LARGE');
    }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of response.body || []) {
        size += chunk.length;
        if (size > maximum) throw new ProviderError('JEEVANDAN_REPORT_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError('JEEVANDAN_REPORT_FETCH_FAILED', { retryable: true });
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-') throw new ProviderError('JEEVANDAN_REPORT_NOT_PDF');
    return bytes;
  }

  async post(action, body, contentType, group) {
    const url = this.endpoint(action);
    const response = await new Promise((resolve, reject) => {
      const transport = url.protocol === 'https:' ? https : http;
      const request = transport.request(url, {
        method: 'POST', signal: AbortSignal.timeout(this.config.providerTimeoutMs),
        rejectUnauthorized: true,
        headers: { 'Content-Type': contentType, 'Content-Length': body.length, Accept: 'application/json',
          Authorization: `Bearer ${this.token(group)}` },
      }, res => {
        const chunks = [];
        let size = 0;
        res.on('data', chunk => {
          size += chunk.length;
          if (size > 65536) {
            reject(new ProviderError('JEEVANDAN_ACK_TOO_LARGE', { ambiguous: true })); res.destroy();
          } else chunks.push(chunk);
        });
        res.on('end', () => resolve({ code: res.statusCode, contentType: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', () => reject(new ProviderError('JEEVANDAN_ACK_UNKNOWN', { ambiguous: true })));
      });
      request.on('error', error => {
        const certificate = ['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID', 'SELF_SIGNED_CERT_IN_CHAIN'].includes(error.code);
        reject(new ProviderError(certificate ? 'JEEVANDAN_TLS_CERTIFICATE' : 'JEEVANDAN_CONNECTION_UNKNOWN', { ambiguous: !certificate }));
      });
      request.end(body);
    });
    if (response.code < 200 || response.code >= 300) {
      throw new ProviderError(`JEEVANDAN_HTTP_${response.code}`, {
        retryable: response.code === 429, ambiguous: response.code === 408 || response.code >= 500,
      });
    }
    if (response.body.trim()) {
      // Empty 200 is documented for mark-uploaded. Report acknowledgements
      // still need UAT confirmation; retain KRJ's conservative JSON checks.
      let acknowledgement;
      try { acknowledgement = JSON.parse(response.body); }
      catch { throw new ProviderError('JEEVANDAN_ACK_UNKNOWN', { ambiguous: true }); }
      if (!acknowledgement || typeof acknowledgement !== 'object' || Array.isArray(acknowledgement)) {
        throw new ProviderError('JEEVANDAN_ACK_UNKNOWN', { ambiguous: true });
      }
      if (acknowledgement.success === false || acknowledgement.status === false || acknowledgement.error || acknowledgement.IsSuccess === false) {
        throw new ProviderError('JEEVANDAN_REJECTED');
      }
      if (acknowledgement.success !== true && acknowledgement.IsSuccess !== true) throw new ProviderError('JEEVANDAN_ACK_UNKNOWN', { ambiguous: true });
    }
    return { status: 'accepted' };
  }

  async send(job) {
    const expected = job.event.type === 'STUDY_UPLOADED' ? 'mark_uploaded' : job.event.type === 'SIGNOFF' ? 'send_report' : null;
    if (!expected || job.action !== expected) throw new ProviderError('JEEVANDAN_ACTION_INVALID');
    if (!this.isConfigured(job.group, job.event.type)) throw new ProviderError('JEEVANDAN_NOT_CONFIGURED', { requiresReview: true });
    const id = orderId(job.event);
    if (job.action === 'mark_uploaded') {
      return this.post(job.action, Buffer.from(JSON.stringify(markUploadedPayload(job.event))), 'application/json', job.group);
    }
    if (job.action !== 'send_report') throw new ProviderError('JEEVANDAN_ACTION_INVALID');
    if (!job.event.payload.hasReport || !job.event.payload.reportPdfLink) {
      throw new ProviderError('JEEVANDAN_REPORT_REQUIRED', { requiresReview: true });
    }
    const bytes = await this.downloadPdf(job.event.payload.reportPdfLink);
    const form = reportForm(id, bytes);
    const encoded = new Request(this.endpoint(job.action), { method: 'POST', body: form });
    return this.post(job.action, Buffer.from(await encoded.arrayBuffer()), encoded.headers.get('content-type'), job.group);
  }
}

module.exports = { JeevandanHimsProvider };
