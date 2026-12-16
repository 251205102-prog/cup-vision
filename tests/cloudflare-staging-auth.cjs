'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyCloudflareStagingCredential: verify } = require('../tools/cloudflare-staging-auth.cjs');

const token = 'fixture-token-never-live';
const expectedVersionId = 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb';
const expectedDeploymentId = 'cccccccc-1111-2222-3333-dddddddddddd';
const now = () => Date.parse('2026-12-16T10:00:00Z');
const auth = { status: 'active', expires_on: '2026-12-16T11:00:00Z' };
const active = { deployments: [{ id: expectedDeploymentId, versions: [{ version_id: expectedVersionId, percentage: 100 }] }] };
const success = result => Response.json({ success: true, result });
function run(responses, overrides = {}) {
  const calls = [];
  const result = verify({ token, accountId:'a'.repeat(32), expectedVersionId, expectedDeploymentId, now,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      const value = responses[calls.length - 1];
      if (value instanceof Error) throw value;
      if (!value) throw Error('Unexpected fixture request');
      return value;
    }, ...overrides,
  });
  return { result, calls };
}
function fail(stage, code) { return { ok: false, stage, code }; }
test('uses only two fixed HTTPS GET routes and returns no token, IDs or raw entity', async () => {
  const { result, calls } = run([success(auth), success(active)]);
  assert.deepEqual(await result, { ok: true, stage: 'deployment', code: 'ACTIVE_STAGING_BASELINE_READ' });
  assert.deepEqual(calls.map(x => x.url), [
    'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/tokens/verify',
    'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/workers/scripts/cup-vision-staging/deployments?per_page=1',
  ]);
  for (const { options } of calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.authorization, 'Bearer ' + token);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.body, undefined);
  }
});
test('token disallows whitespace/control injection and requires exact baseline IDs before network', async () => {
  for (const [props, code] of [[{ token: token + '\n' },'TOKEN_INVALID'], [{ token: '' },'TOKEN_INVALID'], [{ expectedDeploymentId: 'unknown' },'BASELINE_INVALID']]) {
    const { result, calls } = run([], props);
    assert.deepEqual(await result, fail('config', code));
    assert.equal(calls.length, 0);
  }
});
test('reports only the stage of 401/403, never interprets raw vendor messages as policy', async () => {
  for (const [status, code] of [[401,'AUTH_REJECTED'],[403,'FORBIDDEN'],[429,'RATE_LIMITED'],[404,'HTTP_UNEXPECTED']]) {
    for (const stage of ['token','deployment']) {
      const denial = Response.json({ errors: [{ message: token }] }, { status });
      const { result, calls } = run(stage === 'token' ? [denial] : [success(auth), denial]);
      assert.deepEqual(await result, fail(stage, code));
      assert.equal(calls.length, stage === 'token' ? 1 : 2);
    }
  }
});
test('refuses redirects, including cross-origin; no request follows', async () => {
  const { result, calls } = run([Response.redirect('https://ignored.invalid/', 302)]);
  assert.deepEqual(await result, fail('token','UNEXPECTED_REDIRECT'));
  assert.equal(calls.length, 1);
});
test('requires active, explicitly expiring credential with bounded TTL', async () => {
  for (const [diff, code] of [
    [{ status: 'disabled' },'TOKEN_INACTIVE'],
    [{ expires_on: null },'TOKEN_DATES_UNVERIFIED'],
    [{ expires_on: '2026-12-16T09:59:00Z' },'TOKEN_EXPIRED'],
    [{ expires_on: '2026-12-16T10:09:00Z' },'TOKEN_EXPIRING_SOON'],
    [{ not_before: '2026-12-16T10:01:00Z' },'TOKEN_NOT_YET_ACTIVE'],
  ]) {
    const { result, calls } = run([success({ ...auth, ...diff })]);
    assert.deepEqual(await result, fail('token', code)); assert.equal(calls.length, 1);
  }
});
test('TTL also checked after API reads', async () => {
  let calls = 0;
  const x = run([success({ ...auth, expires_on:'2026-12-16T10:10:00Z' }),success(active)], { now: () => now()+calls++ });
  assert.deepEqual(await x.result, fail('token','TOKEN_EXPIRING_SOON'));
});
test('refuses drift in active deployment ID/version/percentage or traffic split', async () => {
  const expected = active.deployments[0];
  for (const variant of [
    { ...expected, id: expectedVersionId },
    { ...expected, versions: [{ version_id: expectedDeploymentId, percentage: 100 }] },
    { ...expected, versions: [{ version_id: expectedVersionId, percentage: '100' }] },
    { ...expected, versions: [{ version_id: expectedVersionId, percentage: 99 }, { version_id: expectedDeploymentId, percentage: 1 }] },
  ]) {
    const { result } = run([success(auth),success({ deployments:[variant, expected] })]);
    assert.deepEqual(await result, fail('deployment','BASELINE_UNVERIFIED'));
  }
});
test('rejects malformed, oversize, API rejection and network failures without leakage', async () => {
  for (const fixture of [
    new Error('runtime private detail '+token),
    new Response('x'.repeat(70_000)),
    new Response('bad'),
    new Response('{}',{headers:{'content-length':'999999999'}}),
  ]) assert.deepEqual(await run([fixture]).result, fail('token','REQUEST_OR_RESPONSE_FAILED'));
  assert.deepEqual(await run([Response.json({success:false,result:auth})]).result,fail('token','API_RESPONSE_INVALID'));
});

test('malformed account cannot redirect bearer credentials',async()=>{
  const {result,calls}=run([],{accountId:'../wrong'});
  assert.deepEqual(await result,fail('config','ACCOUNT_UNVERIFIED'));
  assert.equal(calls.length,0);
});

const {
  discoverCloudflareStagingDeploymentFingerprint: discover,
  recheckCloudflareStagingDeploymentFingerprint: recheck,
} = require('../tools/cloudflare-staging-auth.cjs');
function readOnly(fn, value = active, overrides = {}, tokenState = auth) {
  const accountId = 'a'.repeat(32);
  const calls = [];
  const result = fn({
    token, accountId, expectedVersionId, now,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/tokens/verify')) return success(tokenState);
      if (url.endsWith('/workers/scripts/cup-vision-staging/deployments?per_page=1')) return success(value);
      throw Error('unexpected fixture request');
    },
    ...overrides,
  });
  return { accountId, calls, result };
}
test('discovery returns only domain-separated SHA256 fingerprint, never exact-gate ok, IDs, or token', async () => {
  const { accountId, calls, result } = readOnly(discover);
  const expected = require('node:crypto').createHash('sha256')
    .update(JSON.stringify(['cv-stage-deployment-v1', accountId, 'cup-vision-staging', expectedDeploymentId]))
    .digest('hex');
  assert.deepEqual(await result, {readOnly:true,stage:'deployment',code:'STAGING_DEPLOYMENT_FINGERPRINT_DISCOVERED',fingerprint:expected});
  assert.equal(calls.length,2);
  assert.ok(calls.every(x=>x.options.method==='GET' && x.options.redirect==='manual'));
  const invalidExact=await readOnly(verify).result;
  assert.deepEqual(invalidExact,fail('config','BASELINE_INVALID'));
});
test('discovery rejects malformed UUID, mismatched version, non-100% traffic and token failure', async () => {
  for (const entry of [
    {...active.deployments[0],id:'untrusted-id'},
    {...active.deployments[0],versions:[{version_id:expectedDeploymentId,percentage:100}]},
    {...active.deployments[0],versions:[{version_id:expectedVersionId,percentage:50}]},
  ]) assert.deepEqual(await readOnly(discover,{deployments:[entry,active.deployments[0]]}).result,fail('deployment','BASELINE_UNVERIFIED'));
  const expired = readOnly(discover, active, {}, { ...auth,status:'expired' });
  assert.deepEqual(await expired.result, fail('token','TOKEN_INACTIVE'));
  assert.equal(expired.calls.length,1);
});
test('fingerprint recheck is read-only; rejects deployment UUID replacement even for identical version', async () => {
  const {fingerprint}=await readOnly(discover).result;
  const option={expectedDeploymentFingerprint:fingerprint};
  assert.deepEqual(await readOnly(recheck,active,option).result,{readOnly:true,stage:'deployment',code:'STAGING_DEPLOYMENT_FINGERPRINT_MATCHED',fingerprint});
  const superseding={deployments:[{...active.deployments[0],id:expectedVersionId}]};
  assert.deepEqual(await readOnly(recheck,superseding,option).result,fail('deployment','DEPLOYMENT_FINGERPRINT_MISMATCH'));
  const bad=readOnly(recheck,active,{expectedDeploymentFingerprint:expectedDeploymentId});
  assert.deepEqual(await bad.result,fail('config','BASELINE_INVALID'));
  assert.equal(bad.calls.length,0);
});
