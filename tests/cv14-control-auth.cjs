'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {main}=require('../tools/cv14-control-auth.cjs');
const repo='251205102-prog/cup-vision',ref='refs/heads/staging-control',sha='3'.repeat(40);
const env={GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'push',GITHUB_REPOSITORY:repo,GITHUB_REF:ref,
  GITHUB_REF_PROTECTED:'true',GITHUB_WORKFLOW_REF:repo+'/.github/workflows/cv14-staging-control.yml@'+ref,
  GITHUB_WORKFLOW_SHA:sha,GITHUB_SHA:sha,CV14_STAGING_AUTH_ENABLED:'true'};
test('deny PR paths, unprotected ref, branch changes, or unverified workflow sha before token inspection',async()=>{
  const never=()=>{throw Error('Unexpected verifier call');};
  for(const patch of [{GITHUB_EVENT_NAME:'pull_request'},{GITHUB_REF:'refs/heads/main'},
    {GITHUB_REF_PROTECTED:'false'},{GITHUB_WORKFLOW_REF:'some/path'},{GITHUB_WORKFLOW_SHA:'4'.repeat(40)},{GITHUB_REPOSITORY:'fork/fake'}])
    assert.equal((await main({...env,...patch},never)).code,'UNTRUSTED_WORKFLOW');
  assert.equal((await main({...env,CV14_STAGING_AUTH_ENABLED:'false'},never)).code,'ENABLED_FLAG_REQUIRED');
});
test('trusted run can pass validated metadata to the existing read-only verifier',async()=>{
  const value='not-live-fixture';
  const result=await main({...env,CV14_STAGING_CF_TOKEN:value,CV14_STAGING_CF_ACCOUNT_ID:'a'.repeat(32)},async params=>{
    assert.equal(params.token,value);
    assert.equal(params.accountId,'a'.repeat(32));
    return {stage:'deployment',code:'ACTIVE_STAGING_BASELINE_READ',ok:true};
  });
  assert.equal(result.ok,true);
  assert.doesNotMatch(JSON.stringify(result),/not-live/);
});

test('explicit discovery mode distinguishes read-only success and never publishes fingerprint or raw fields',async()=>{
  const guarded={...env,CV14_STAGING_MODE:'discover'};
  const never=async()=>{throw Error('exact verifier used');};
  const good=await main(guarded,never,async()=>({stage:'deployment',readOnly:true,
    code:'STAGING_DEPLOYMENT_FINGERPRINT_DISCOVERED',fingerprint:'a'.repeat(64)}));
  assert.deepEqual(good,{stage:'deployment',code:'STAGING_ACTIVE_VERSION_DISCOVERED_READ_ONLY',readOnly:true});
  assert.equal(Object.hasOwn(good,'ok'),false);
  assert.equal((await main(guarded,never,async()=>({ok:true,readOnly:true,
    code:'STAGING_DEPLOYMENT_FINGERPRINT_DISCOVERED',fingerprint:'a'.repeat(64)}))).code,'DISCOVERY_UNVERIFIED');
  const denied=await main(guarded,never,async()=>({ok:false,stage:'token',code:'AUTH_REJECTED',raw:'not for logs'}));
  assert.deepEqual(denied,{ok:false,stage:'token',code:'AUTH_REJECTED'});
});
