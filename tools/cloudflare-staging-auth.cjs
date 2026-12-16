'use strict';

const { createHash } = require('node:crypto');

// Deployment authorization preflight only. An OK result proves a scoped read,
// not asset-upload permission or authorization to promote a new version.
const API = 'https://api.cloudflare.com/client/v4';
const WORKER = 'cup-vision-staging';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const MIN_TTL = 10 * 60_000;
const MAX_BODY = 64 * 1024;
const TIMEOUT = 6000;

function failure(stage, code) { return { ok: false, stage, code }; }
function timestamp(value) {
  return typeof value === 'string' && ISO.test(value) ? Date.parse(value) : NaN;
}
async function boundedJson(response) {
  const len = response.headers?.get('content-length');
  if (len != null && (!/^\d+$/.test(len) || Number(len) > MAX_BODY)) throw Error();
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  const text = new TextDecoder('utf-8', { fatal: true });
  let total = 0, decoded = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw Error();
      total += value.byteLength;
      if (total > MAX_BODY) throw Error();
      decoded += text.decode(value, { stream: true });
    }
    return JSON.parse(decoded + text.decode());
  } catch (e) {
    void reader.cancel().catch(() => {});
    throw e;
  } finally { reader.releaseLock(); }
}
async function read(fetchImpl, url, token, stage) {
  const signal = AbortSignal.timeout(TIMEOUT);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      redirect: 'manual',
      cache: 'no-store',
      signal,
    });
    const status = response.status;
    if (status !== 200 || response.redirected) {
      if (response.body) void response.body.cancel().catch(() => {});
      if (response.redirected || (status >= 300 && status < 400)) return failure(stage, 'UNEXPECTED_REDIRECT');
      if (status === 401) return failure(stage, 'AUTH_REJECTED');
      if (status === 403) return failure(stage, 'FORBIDDEN');
      if (status === 429) return failure(stage, 'RATE_LIMITED');
      return failure(stage, 'HTTP_UNEXPECTED');
    }
    const document = await boundedJson(response);
    if (!document || document.success !== true || !document.result || typeof document.result !== 'object' || Array.isArray(document.result)) {
      return failure(stage, 'API_RESPONSE_INVALID');
    }
    return { ok: true, data: document.result };
  } catch {
    return failure(stage, signal.aborted ? 'TIMEOUT' : 'REQUEST_OR_RESPONSE_FAILED');
  }
}

async function readActiveStagingBaseline({
  token,
  accountId, // Independently configured on the trusted controller, never sourced from a PR.
  expectedVersionId,
  expectedDeploymentId,
  expectedDeploymentFingerprint,
  fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}, mode) {
  if (typeof token !== 'string' || !/^[\x21-\x7e]{16,512}$/.test(token)) return failure('config', 'TOKEN_INVALID');
  if (typeof expectedVersionId !== 'string' || !UUID.test(expectedVersionId) ||
      (mode === 'exact' && (typeof expectedDeploymentId !== 'string' || !UUID.test(expectedDeploymentId))) ||
      (mode === 'fingerprint' && (typeof expectedDeploymentFingerprint !== 'string' ||
          !/^[a-f0-9]{64}$/.test(expectedDeploymentFingerprint))) ||
      typeof fetchImpl !== 'function' || typeof now !== 'function') return failure('config', 'BASELINE_INVALID');
  if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/.test(accountId)) return failure('config', 'ACCOUNT_UNVERIFIED');
  const path = API + '/accounts/' + accountId;
  const auth = await read(fetchImpl, path + '/tokens/verify', token, 'token');
  if (!auth.ok) return auth;
  if (auth.data.status !== 'active') return failure('token', 'TOKEN_INACTIVE');
  const expires = timestamp(auth.data.expires_on);
  const notBefore = auth.data.not_before == null ? -Infinity : timestamp(auth.data.not_before);
  const current = now();
  if (!Number.isFinite(expires) || Number.isNaN(notBefore) || !Number.isFinite(current)) return failure('token', 'TOKEN_DATES_UNVERIFIED');
  if (current < notBefore) return failure('token', 'TOKEN_NOT_YET_ACTIVE');
  if (expires <= current) return failure('token', 'TOKEN_EXPIRED');
  if (expires - current < MIN_TTL) return failure('token', 'TOKEN_EXPIRING_SOON');

  const deployment = await read(fetchImpl, path + '/workers/scripts/' + WORKER + '/deployments?per_page=1', token, 'deployment');
  if (!deployment.ok) return deployment;
  const entry = Array.isArray(deployment.data.deployments) ? deployment.data.deployments[0] : null;
  if (!entry || typeof entry.id !== 'string' || !UUID.test(entry.id) ||
      (mode === 'exact' && entry.id !== expectedDeploymentId) ||
      !Array.isArray(entry.versions) || entry.versions.length !== 1 ||
      entry.versions[0]?.version_id !== expectedVersionId || entry.versions[0]?.percentage !== 100) {
    return failure('deployment', 'BASELINE_UNVERIFIED');
  }
  const finished = now();
  if (!Number.isFinite(finished) || finished < current) return failure('token', 'TOKEN_DATES_UNVERIFIED');
  if (expires - finished < MIN_TTL) return failure('token', 'TOKEN_EXPIRING_SOON');
  if (mode === 'exact') return { ok: true, stage: 'deployment', code: 'ACTIVE_STAGING_BASELINE_READ' };
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(['cv-stage-deployment-v1', accountId, WORKER, entry.id.toLowerCase()]))
    .digest('hex');
  if (mode === 'fingerprint' && fingerprint !== expectedDeploymentFingerprint) {
    return failure('deployment', 'DEPLOYMENT_FINGERPRINT_MISMATCH');
  }
  // Deliberately no 'ok' or deployment ID: a consumer of the exact-mode
  // contract cannot mistake either metadata read for its successful gate.
  return {
    readOnly: true,
    stage: 'deployment',
    code: mode === 'fingerprint' ? 'STAGING_DEPLOYMENT_FINGERPRINT_MATCHED' : 'STAGING_DEPLOYMENT_FINGERPRINT_DISCOVERED',
    fingerprint,
  };
}

function verifyCloudflareStagingCredential(options) { return readActiveStagingBaseline(options, 'exact'); }
function discoverCloudflareStagingDeploymentFingerprint(options) { return readActiveStagingBaseline(options, 'discover'); }
function recheckCloudflareStagingDeploymentFingerprint(options) { return readActiveStagingBaseline(options, 'fingerprint'); }

module.exports = {
  verifyCloudflareStagingCredential,
  discoverCloudflareStagingDeploymentFingerprint,
  recheckCloudflareStagingDeploymentFingerprint,
};
