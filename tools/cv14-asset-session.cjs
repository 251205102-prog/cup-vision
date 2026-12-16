'use strict';

const {probeCloudflareStagingAssetSession}=require('./cloudflare-staging-assets-proof.cjs');
const REPO='251205102-prog/cup-vision';
const REF='refs/heads/staging-control';
const WORKFLOW=REPO+'/.github/workflows/cv14-asset-session.yml@'+REF;
const deny=code=>({status:'STOP',code});
const statuses=new Set(['SESSION_GRANTED','SESSION_AUTH_REJECTED','SESSION_FORBIDDEN','SESSION_TIMEOUT','SESSION_RATE_LIMITED',
  'SESSION_REDIRECT','SESSION_HTTP_UNEXPECTED','SESSION_RESPONSE_INVALID','SESSION_REQUEST_OR_RESPONSE_FAILED']);
async function main(env,{probe=probeCloudflareStagingAssetSession}={}){
  if(env?.GITHUB_ACTIONS!=='true'||env.GITHUB_EVENT_NAME!=='push'||env.GITHUB_REPOSITORY!==REPO||
      env.GITHUB_REF!==REF||env.GITHUB_REF_PROTECTED!=='true'||env.GITHUB_WORKFLOW_REF!==WORKFLOW||
      typeof env.GITHUB_RUN_ID!=='string'||!/^\d{1,20}$/.test(env.GITHUB_RUN_ID)||
      env.GITHUB_RUN_ID!==env.CV14_STAGE_APPROVED_SESSION_RUN||
      !/^[2-9]$/.test(env.GITHUB_RUN_ATTEMPT??'')||env.GITHUB_RUN_ATTEMPT!==env.CV14_STAGE_APPROVED_SESSION_ATTEMPT||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA??'')||env.GITHUB_SHA!==env.GITHUB_WORKFLOW_SHA||env.GITHUB_SHA!==env.CV14_STAGE_APPROVED_SESSION_SHA||
      env.CV14_STAGING_ASSET_SESSION_ENABLED!=='true')return deny('UNTRUSTED_OR_REPEATED_RUN');
  const args={token:env.CV14_STAGING_CF_TOKEN,accountId:env.CV14_STAGING_CF_ACCOUNT_ID,expectedVersionId:env.CV14_STAGING_ACTIVE_VERSION};
  const fingerprint=env.CV14_STAGING_DEPLOYMENT_FINGERPRINT;
  if(typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint))return deny('BASELINE_NOT_PINNED');
  const result=await probe({...args,expectedDeploymentFingerprint:fingerprint});
  if(result?.baselineReadProof!==true)return deny(result?.attempted?'POST_OUTCOME_RECONCILE_ONLY':'NO_POST_PERFORMED');
  if(result.attempted!==true||!statuses.has(result.code))return deny('UNRECOGNIZED_SESSION_RESULT');
  if(result.permissionProven===true&&result.code==='SESSION_GRANTED')return {status:'SESSION_ONLY',code:'SESSION_GRANTED'};
  return deny(result.code);
}
if(require.main===module)main(process.env).then(r=>{
  process.stdout.write(JSON.stringify(r)+'\n');process.exitCode=r.status==='SESSION_ONLY'?0:2;
}).catch(()=>{process.stdout.write('{"status":"STOP","code":"UNCONFIRMED_NO_RETRY"}\n');process.exitCode=2;});
module.exports={main};
