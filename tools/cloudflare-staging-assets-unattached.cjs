'use strict';
const { createHash } = require('node:crypto');
const { recheckCloudflareStagingDeploymentFingerprint } = require('./cloudflare-staging-auth.cjs');
const ORIGIN = 'https://api.cloudflare.com';
const WORKER = 'cup-vision-staging';
const SHA = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const CHANGED_SHA256 = '18db475779b94fd198f461941b3cd6fcbb791865479f6345c5893d8c4bc00e53';
const CHANGED_PATH = '/operations.'+CHANGED_SHA256+'.js';
const CHANGED_HASH = '85c2a01455178b76282dc9a6282526d6';
const CHANGED_SIZE = 38937;
const CHANGED_MIME = 'text/javascript; charset=utf-8';
const MAX_BODY_BYTES = 64*1024, ATTEMPT_TIMEOUT_MS = 6000, VERSION_PAGE_SIZE = 25, MAX_VERSION_PAGES = 4;
const hash = value => createHash('sha256').update(value).digest('hex');

function safeOpaqueAssetBearer(value) {
  // RFC 6750 b64token syntax, ASCII only, bounded before placing in a header.
  // These are opaque credentials received over the pinned Cloudflare TLS route.
  return typeof value === 'string' && value.length > 0 && value.length <= 16000 &&
    /^[A-Za-z0-9._~+\/-]+=*$/.test(value) && !/[^\x21-\x7e]/.test(value);
}

function assetBearerHints(value, now) {
  // Pinned Wrangler only best-effort decodes a known upload-mode hint.
  // Use unverified numeric expiry solely to fail closed, never to grant access.
  // Do not log, return or otherwise trust raw claims, alg, or signature.
  try {
    const parts=value.split('.');
    if(parts.length!==3 || !/^[A-Za-z0-9_-]+$/.test(parts[1]))return {};
    const bytes=Buffer.from(parts[1],'base64url');
    if(bytes.toString('base64url')!==parts[1])return {};
    const claims=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(!claims || typeof claims!=='object' || Array.isArray(claims))return {};
    const current=Math.floor(now()/1000);
    return {
      singleOnly:Object.hasOwn(claims,'wrangler_single_asset_uploads') && claims.wrangler_single_asset_uploads===true,
      expired:Object.hasOwn(claims,'exp') && Number.isSafeInteger(claims.exp) &&
        claims.exp>=0 && Number.isFinite(current) && claims.exp<=current,
    };
  } catch { return {}; }
}

async function boundedSessionJson(response) {
  const len = response.headers?.get('content-length');
  if (len != null && (!/^\d+$/.test(len) || Number(len) > MAX_BODY_BYTES)) throw Error();
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let total=0,text='';
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || (total+=value.length) > MAX_BODY_BYTES) throw Error();
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  } catch (e) {
    void reader.cancel().catch(()=>{});
    throw e;
  } finally { reader.releaseLock(); }
}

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



async function mutate(fetchImpl,url,body,bearer,allowed,overall,contentType) {
  const signal = AbortSignal.any([overall,AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]);
  if (signal.aborted) return { code:'POST_BUDGET_EXHAUSTED' };
  try {
    const headers = {authorization:'Bearer '+bearer,accept:'application/json'};
    if (contentType) headers['content-type']=contentType;
    const reply=await fetchImpl(url,{method:'POST',headers,body,redirect:'manual',cache:'no-store',signal});
    if (reply.redirected || !allowed.includes(reply.status)) {
      if (reply.body) void reply.body.cancel().catch(()=>{});
      const labels={401:'POST_AUTH_REJECTED',403:'POST_FORBIDDEN',429:'POST_RATE_LIMITED'};
      return {code:!reply.redirected && labels[reply.status] || 'POST_HTTP_UNEXPECTED'};
    }
    const data=await boundedSessionJson(reply);
    if (data?.success!==true || !data.result || typeof data.result!=='object' || Array.isArray(data.result)) return {code:'POST_SCHEMA_INVALID'};
    return {status:reply.status,data:data.result};
  } catch { return {code:signal.aborted?'POST_TIMEOUT':'POST_REQUEST_OR_RESPONSE_FAILED'}; }
}

async function transfer(fetchImpl, accountId, token, base64, now) {
  const api=ORIGIN+'/client/v4/accounts/'+accountId+'/workers';
  const overall=AbortSignal.timeout(40000);
  const session=await mutate(fetchImpl,api+'/scripts/'+WORKER+'/assets-upload-session',
    JSON.stringify({manifest:{[CHANGED_PATH]:{hash:CHANGED_HASH,size:CHANGED_SIZE}}}),token,[200],overall,'application/json');
  if (session.code) return {code:session.code,batchesAttempted:0};
  if (!safeOpaqueAssetBearer(session.data.jwt)) return {code:'SESSION_BEARER_UNSAFE_OR_MISSING',batchesAttempted:0};
  if (!Object.hasOwn(session.data,'buckets')) return {code:'SESSION_BUCKETS_MISSING',batchesAttempted:0};
  const buckets=session.data.buckets;
  if (!Array.isArray(buckets)) return {code:'SESSION_BUCKETS_SHAPE_INVALID',batchesAttempted:0};
  const hints=assetBearerHints(session.data.jwt,now);
  if (hints.expired) return {code:'SESSION_EXPIRED',batchesAttempted:0};
  if (!buckets.length) return {code:'ASSET_BYTES_ALREADY_PRESENT',batchesAttempted:0};
  if (buckets.length!==1) return {code:'SESSION_BUCKET_COUNT_INVALID',batchesAttempted:0};
  if (!Array.isArray(buckets[0])) return {code:'SESSION_BUCKETS_SHAPE_INVALID',batchesAttempted:0};
  if (buckets[0].length!==1) return {code:'SESSION_BUCKET_COUNT_INVALID',batchesAttempted:0};
  if (buckets[0][0]!==CHANGED_HASH) return {code:'SESSION_BUCKET_HASH_INVALID',batchesAttempted:0};
  if (hints.singleOnly) return {code:'SESSION_MULTIPART_UNSUPPORTED',batchesAttempted:0};
  const data=new FormData();
  data.append(CHANGED_HASH,new Blob([base64],{type:CHANGED_MIME}),CHANGED_HASH);
  const reply=await mutate(fetchImpl,api+'/assets/upload?base64=true',data,session.data.jwt,[201,202],overall);
  if (reply.code) return {code:reply.code,batchesAttempted:1};
  if (reply.status!==201 || !safeOpaqueAssetBearer(reply.data.jwt) || assetBearerHints(reply.data.jwt,now).expired) {
    return {code:'COMPLETION_UNVERIFIED',batchesAttempted:1};
  }
  // Completion token is discarded. This module cannot attach to any version.
  return {code:'ASSET_BYTES_COMPLETED_UNATTACHED',batchesAttempted:1};
}

const READY = result => result?.readOnly===true && result.code==='STAGING_DEPLOYMENT_FINGERPRINT_MATCHED';
async function uploadSingleChangedStagingAssetUnattached({
  rawPublicAsset, approvedChangedAssetSha256, accountId, expectedVersionId,
  expectedDeploymentFingerprint, credentialProvider, fetchImpl=globalThis.fetch, now=Date.now,
}={}) {
  if (approvedChangedAssetSha256 !== CHANGED_SHA256 || !Buffer.isBuffer(rawPublicAsset) ||
      rawPublicAsset.length !== CHANGED_SIZE || hash(rawPublicAsset) !== CHANGED_SHA256) {
    return {code:'CHANGED_ASSET_PIN_UNVERIFIED',attempted:false};
  }
  // Snapshot the exact approved payload before any asynchronous credential operation.
  const base64=rawPublicAsset.toString('base64');
  if (typeof credentialProvider!=='function' || typeof fetchImpl!=='function' || typeof now!=='function' ||
      typeof accountId!=='string' || !/^[a-f0-9]{32}$/.test(accountId) ||
      typeof expectedVersionId!=='string' || !UUID.test(expectedVersionId) ||
      typeof expectedDeploymentFingerprint!=='string' || !SHA.test(expectedDeploymentFingerprint)) {
    return {code:'TRUSTED_CONTROL_INPUT_INVALID',attempted:false};
  }
  let token;
  try {token=await credentialProvider();}
  catch {return {code:'CREDENTIAL_UNAVAILABLE',attempted:false};}
  try {
    const proof={token,accountId,expectedVersionId,expectedDeploymentFingerprint,fetchImpl,now};
    const before=await recheckCloudflareStagingDeploymentFingerprint(proof);
    if (!READY(before)) return {code:'BASELINE_BEFORE_UNVERIFIED',attempted:false};
    const inventory=await readVersionListDigest(fetchImpl,accountId,token,expectedVersionId);
    if (!inventory.digest) return {code:'VERSIONS_BEFORE_UNVERIFIED',attempted:false};
    let x;
    try { x=await transfer(fetchImpl,accountId,token,base64,now); }
    catch { x={code:'TRANSFER_OUTCOME_UNKNOWN',batchesAttempted:null}; }
    // Always use fresh independently bounded readbacks, even after transport ambiguity.
    const versionsAfter=await readVersionListDigest(fetchImpl,accountId,token,expectedVersionId);
    const after=await recheckCloudflareStagingDeploymentFingerprint(proof);
    if (!READY(after) || !versionsAfter.digest || inventory.digest!==versionsAfter.digest) {
      return {code:'READBACK_UNVERIFIED',transferStatus:x.code,batchesAttempted:x.batchesAttempted,attempted:true};
    }
    return {...x,attempted:true,baselineAndVersionInventoryMatched:true};
  } catch { return {code:'CONTROL_CHECK_FAILED',attempted:null}; }
  finally {token=undefined;}
}

module.exports={uploadSingleChangedStagingAssetUnattached};
