'use strict';

// Dedicated staging permission probe. This creates a Cloudflare upload session
// (a small provider-side mutation). It never sends asset bytes, uses a returned
// JWT, creates a Worker version, or changes traffic. Not a deployment gate.
const { createHash } = require('node:crypto');
const { recheckCloudflareStagingDeploymentFingerprint } = require('./cloudflare-staging-auth.cjs');

const ORIGIN = 'https://api.cloudflare.com';
const WORKER = 'cup-vision-staging';
const MAX_BODY_BYTES = 32 * 1024;
const ATTEMPT_TIMEOUT_MS = 6000;
const MATCHED = 'STAGING_DEPLOYMENT_FINGERPRINT_MATCHED';

// From SHA-256-attested candidate dist-staging-https/public.css:
// bytes SHA256 25a131a186919d8b2b7c32381f2ace54cf4c0b9a1a729dbd8219365915226fba.
// Wrangler 4.173.1 uses BLAKE3(base64(bytes) + 'css'), truncated to 32 hex.
// These two manifest metadata fields are the only asset information sent.
const SAMPLE_HASH = 'c52b7d50134e42b1e7839e62a021e129';
const REQUEST = JSON.stringify({ manifest: { '/public.css': { hash: SAMPLE_HASH, size: 6051 } } });
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const VERSION_PAGE_SIZE = 25;
const MAX_VERSION_PAGES = 4;
const REPORTABLE_GET_CODES = new Set([
  'TOKEN_INVALID','BASELINE_INVALID','ACCOUNT_UNVERIFIED','AUTH_REJECTED','FORBIDDEN','RATE_LIMITED',
  'UNEXPECTED_REDIRECT','HTTP_UNEXPECTED','API_RESPONSE_INVALID','TIMEOUT','REQUEST_OR_RESPONSE_FAILED',
  'TOKEN_INACTIVE','TOKEN_DATES_UNVERIFIED','TOKEN_NOT_YET_ACTIVE','TOKEN_EXPIRED','TOKEN_EXPIRING_SOON',
  'BASELINE_UNVERIFIED','DEPLOYMENT_FINGERPRINT_MISMATCH',
]);

async function boundedSessionJson(response) {
  const len = response.headers?.get('content-length');
  if (len != null && (!/^\d+$/.test(len) || Number(len) > MAX_BODY_BYTES)) throw Error();
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  const decoder = new TextDecoder('utf-8',{ fatal: true });
  let total = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw Error();
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) throw Error();
      text += decoder.decode(value,{ stream:true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

async function attemptSession(fetchImpl, accountId, token) {
  const signal = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
  try {
    const response = await fetchImpl(
      ORIGIN + '/client/v4/accounts/' + accountId + '/workers/scripts/' + WORKER + '/assets-upload-session',
      {
        method: 'POST',
        headers: { authorization:'Bearer '+token, 'content-type':'application/json', accept:'application/json' },
        body: REQUEST,
        redirect:'manual',
        cache:'no-store',
        signal,
      });
    const status = response.status;
    if (status !== 200 || response.redirected) {
      if (response.body) void response.body.cancel().catch(() => {});
      if (response.redirected || (status >= 300 && status < 400)) return 'SESSION_REDIRECT';
      if (status === 401) return 'SESSION_AUTH_REJECTED';
      if (status === 403) return 'SESSION_FORBIDDEN';
      if (status === 429) return 'SESSION_RATE_LIMITED';
      return 'SESSION_HTTP_UNEXPECTED';
    }
    const data = await boundedSessionJson(response);
    if (data?.success !== true || !Array.isArray(data.result?.buckets) ||
        !data.result.buckets.every(bucket => Array.isArray(bucket) && bucket.every(hash => hash === SAMPLE_HASH)) ||
        typeof data.result.jwt !== 'string' || data.result.jwt.length > 16000 ||
        !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}$/.test(data.result.jwt)) return 'SESSION_RESPONSE_INVALID';
    return 'SESSION_GRANTED';
  } catch {
    return signal.aborted ? 'SESSION_TIMEOUT' : 'SESSION_REQUEST_OR_RESPONSE_FAILED';
  }
}

// Official legacy versions-list endpoint returns only version metadata
// (result.items). Its documented order is latest first. Read complete state or
// fail closed at the page cap. Do not log metadata or the resulting digest.
async function readVersionListDigest(fetchImpl, accountId, token, expectedVersionId) {
  const path = ORIGIN + '/client/v4/accounts/' + accountId + '/workers/scripts/' + WORKER + '/versions';
  const versions = [];
  const seen = new Set();
  for (let page = 1; page <= MAX_VERSION_PAGES; page++) {
    const signal = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
    try {
      const response = await fetchImpl(path + '?page=' + page + '&per_page=' + VERSION_PAGE_SIZE, {
        method: 'GET', headers: { authorization:'Bearer '+token, accept:'application/json' },
        redirect:'manual', cache:'no-store', signal,
      });
      if (response.status !== 200 || response.redirected) {
        if (response.body) void response.body.cancel().catch(() => {});
        const labels = {401:'VERSION_LIST_AUTH_REJECTED',403:'VERSION_LIST_FORBIDDEN',429:'VERSION_LIST_RATE_LIMITED'};
        return { code: !response.redirected && labels[response.status] || 'VERSION_LIST_HTTP_UNEXPECTED' };
      }
      const doc = await boundedSessionJson(response);
      const items = doc?.result?.items;
      if (doc?.success !== true || !Array.isArray(items) || items.length > VERSION_PAGE_SIZE) {
        return { code:'VERSION_LIST_INVALID' };
      }
      for (const item of items) {
        if (typeof item?.id !== 'string' || !UUID.test(item.id)) return { code:'VERSION_LIST_INVALID' };
        const id = item.id.toLowerCase();
        if (seen.has(id)) return { code:'VERSION_LIST_INVALID' };
        seen.add(id);
        versions.push(id);
      }
      if (items.length < VERSION_PAGE_SIZE) {
        if (!seen.has(expectedVersionId.toLowerCase())) return { code:'VERSION_LIST_ACTIVE_MISSING' };
        return { digest:createHash('sha256').update(JSON.stringify(versions)).digest('hex') };
      }
    } catch {
      return { code: signal.aborted ? 'VERSION_LIST_TIMEOUT' : 'VERSION_LIST_REQUEST_OR_RESPONSE_FAILED' };
    }
  }
  return { code:'VERSION_LIST_PAGE_LIMIT' };
}

function validMatch(result, expected) {
  return result?.readOnly === true && result.code === MATCHED && result.fingerprint === expected;
}
function getCode(result) { return REPORTABLE_GET_CODES.has(result?.code) ? result.code : 'BASELINE_CHECK_FAILED'; }

async function probeCloudflareStagingAssetSession({
  token, accountId, expectedVersionId, expectedDeploymentFingerprint,
  fetchImpl = globalThis.fetch, now = Date.now,
} = {}) {
  const proof = { token, accountId, expectedVersionId, expectedDeploymentFingerprint, fetchImpl, now };
  // The imported verifier validates exact account syntax, this Worker, supplied
  // version/100% and deployment fingerprint, and finite TTL before any POST.
  const before = await recheckCloudflareStagingDeploymentFingerprint(proof);
  if (!validMatch(before, expectedDeploymentFingerprint)) {
    return { baselineReadProof: false, permissionProven: false, attempted: false, stage:'before', code:getCode(before) };
  }
  const versionsBefore = await readVersionListDigest(fetchImpl, accountId, token, expectedVersionId);
  if (!versionsBefore.digest) {
    return { baselineReadProof: false, permissionProven: false, attempted: false, stage:'versions_before', code:versionsBefore.code };
  }
  const code = await attemptSession(fetchImpl, accountId, token);
  // Recheck both state surfaces even on denial/transport ambiguity; never retry.
  const versionsAfter = await readVersionListDigest(fetchImpl, accountId, token, expectedVersionId);
  const after = await recheckCloudflareStagingDeploymentFingerprint(proof);
  if (!validMatch(after, expectedDeploymentFingerprint)) {
    return { baselineReadProof: false, permissionProven: false, attempted: true, stage:'after', code:getCode(after), sessionStatus:code };
  }
  if (!versionsAfter.digest || versionsAfter.digest !== versionsBefore.digest) {
    return {
      baselineReadProof: false, permissionProven: false, attempted: true, stage:'versions_after',
      code:versionsAfter.code ?? 'VERSION_LIST_CHANGED', sessionStatus:code,
    };
  }
  return { baselineReadProof: true, permissionProven: code === 'SESSION_GRANTED', attempted: true, stage:'session', code };
}

module.exports = { probeCloudflareStagingAssetSession };
