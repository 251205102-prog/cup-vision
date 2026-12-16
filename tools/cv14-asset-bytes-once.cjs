'use strict';
// Trusted control wrapper. Bound to the dedicated protected ref, exact run,
// commit and one specific re-run. The exported seam is for fixture testing only.
const {readFileSync}=require('node:fs');
const {uploadSingleChangedStagingAssetUnattached}=require('./cloudflare-staging-assets-unattached.cjs');
const ref='refs/heads/staging-control',repo='251205102-prog/cup-vision';
const workflow=repo+'/.github/workflows/cv14-asset-bytes.yml@'+ref;
const approved='18db475779b94fd198f461941b3cd6fcbb791865479f6345c5893d8c4bc00e53';
const allowed=new Set([
  'ASSET_BYTES_COMPLETED_UNATTACHED','ASSET_BYTES_ALREADY_PRESENT','POST_AUTH_REJECTED','POST_FORBIDDEN',
  'POST_RATE_LIMITED','POST_TIMEOUT','POST_REQUEST_OR_RESPONSE_FAILED','POST_SCHEMA_INVALID','POST_HTTP_UNEXPECTED',
  'POST_BUDGET_EXHAUSTED','SESSION_BEARER_UNSAFE_OR_MISSING','SESSION_BUCKETS_MISSING','SESSION_BUCKETS_SHAPE_INVALID',
  'SESSION_BUCKET_COUNT_INVALID','SESSION_BUCKET_HASH_INVALID','SESSION_MULTIPART_UNSUPPORTED','SESSION_EXPIRED','COMPLETION_UNVERIFIED',
  'BUCKET_INVALID','BUCKET_RECEIPT_UNEXPECTED','BASELINE_BEFORE_UNVERIFIED','VERSIONS_BEFORE_UNVERIFIED',
  'READBACK_UNVERIFIED','CONTROL_CHECK_FAILED','CHANGED_ASSET_PIN_UNVERIFIED','CREDENTIAL_UNAVAILABLE','TRUSTED_CONTROL_INPUT_INVALID',
]);
async function main(e,bytes,upload=uploadSingleChangedStagingAssetUnattached){
  if(e?.GITHUB_ACTIONS!=='true'||e.GITHUB_EVENT_NAME!=='push'||e.GITHUB_REPOSITORY!==repo||
      e.GITHUB_REF!==ref||e.GITHUB_REF_PROTECTED!=='true'||e.GITHUB_WORKFLOW_REF!==workflow||
      e.GITHUB_SHA!==e.GITHUB_WORKFLOW_SHA||!(/^[a-f0-9]{40}$/.test(e.GITHUB_SHA??''))||
      !(/^[0-9]{1,20}$/.test(e.GITHUB_RUN_ID??''))||e.GITHUB_RUN_ATTEMPT!=='2'||
      e.CV14_STAGE_BYTES_INTENT!==[e.GITHUB_SHA,e.GITHUB_RUN_ID,e.GITHUB_RUN_ATTEMPT].join(':')){
    return {status:'STOP',code:'UNTRUSTED_OR_REPEATED_RUN'};
  }
  const r=await upload({rawPublicAsset:bytes,approvedChangedAssetSha256:approved,accountId:e.CV14_STAGING_CF_ACCOUNT_ID,
    expectedVersionId:e.CV14_STAGING_ACTIVE_VERSION,expectedDeploymentFingerprint:e.CV14_STAGING_DEPLOYMENT_FINGERPRINT,
    credentialProvider:()=>e.CV14_STAGING_CF_TOKEN});
  const matched=r?.baselineAndVersionInventoryMatched===true;
  if(matched&&r.code==='ASSET_BYTES_COMPLETED_UNATTACHED'&&r.batchesAttempted===1)return {status:'BYTES_SENT',code:r.code};
  if(matched&&r.code==='ASSET_BYTES_ALREADY_PRESENT'&&r.batchesAttempted===0)return {status:'NO_BYTES_SENT',code:r.code};
  return {status:'STOP',code:allowed.has(r?.code)?r.code:'TRANSFER_UNVERIFIED'};
}
if(require.main===module){
  Promise.resolve().then(()=>main(process.env,readFileSync(process.argv[2]))).then(r=>{
    process.stdout.write(JSON.stringify(r)+'\n');process.exitCode=r.status==='STOP'?2:0;
  }).catch(()=>{process.stdout.write('{"status":"STOP","code":"NO_AUTOMATIC_RETRY"}\n');process.exitCode=2;});
}
module.exports={main};
