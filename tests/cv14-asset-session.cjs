'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {main}=require('../tools/cv14-asset-session.cjs');
const sha='a'.repeat(40), fingerprint='b'.repeat(64), repo='251205102-prog/cup-vision', ref='refs/heads/staging-control';
const env={GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'push',GITHUB_REPOSITORY:repo,GITHUB_REF:ref,GITHUB_REF_PROTECTED:'true',
  GITHUB_WORKFLOW_REF:repo+'/.github/workflows/cv14-asset-session.yml@'+ref,GITHUB_RUN_ATTEMPT:'2',GITHUB_RUN_ID:'456',GITHUB_SHA:sha,GITHUB_WORKFLOW_SHA:sha,
  CV14_STAGE_APPROVED_SESSION_RUN:'456',CV14_STAGE_APPROVED_SESSION_ATTEMPT:'2',CV14_STAGE_APPROVED_SESSION_SHA:sha,
  CV14_STAGING_DEPLOYMENT_FINGERPRINT:fingerprint,
  CV14_STAGING_ASSET_SESSION_ENABLED:'true',CV14_STAGING_CF_TOKEN:'private-fixture',CV14_STAGING_CF_ACCOUNT_ID:'c'.repeat(32)};
test('unprotected, unarmed, or replay never reads credentials or calls probe',async()=>{
  const never=async()=>{throw Error('Unexpected call');};
  for(const patch of [{GITHUB_RUN_ATTEMPT:'1'},{GITHUB_RUN_ATTEMPT:'3'},{GITHUB_RUN_ID:'457'},{CV14_STAGE_APPROVED_SESSION_SHA:'f'.repeat(40)},{GITHUB_REF_PROTECTED:'false'},{GITHUB_REF:'refs/heads/main'},
    {GITHUB_WORKFLOW_SHA:'b'.repeat(40)},{CV14_STAGING_ASSET_SESSION_ENABLED:'false'}])
    assert.equal((await main({...env,...patch},{probe:never})).code,'UNTRUSTED_OR_REPEATED_RUN');
});
test('only recognized, before/after verified session result is reported as session only',async()=>{
  const result=await main(env,{probe:async cfg=>{
    assert.equal(cfg.expectedDeploymentFingerprint,fingerprint);
    return {baselineReadProof:true,permissionProven:true,attempted:true,code:'SESSION_GRANTED',noLog:'private-fixture'};
  }});
  assert.deepEqual(result,{status:'SESSION_ONLY',code:'SESSION_GRANTED'});
});
test('ambiguous mutation or missing baseline never authorizes another attempt',async()=>{
  const result=await main(env,{probe:async()=>({baselineReadProof:false,attempted:true})});
  assert.equal(result.code,'POST_OUTCOME_RECONCILE_ONLY');
  assert.equal((await main({...env,CV14_STAGING_DEPLOYMENT_FINGERPRINT:''},{probe:()=>{throw Error('no');}})).code,'BASELINE_NOT_PINNED');
});
