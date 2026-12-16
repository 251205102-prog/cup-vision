'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {main}=require('../tools/cv14-asset-bytes-once.cjs');
const repo='251205102-prog/cup-vision', sha='a'.repeat(40), ref='refs/heads/staging-control';
const env={GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'push',GITHUB_REPOSITORY:repo,GITHUB_REF:ref,GITHUB_REF_PROTECTED:'true',
  GITHUB_WORKFLOW_REF:repo+'/.github/workflows/cv14-asset-bytes.yml@'+ref,GITHUB_SHA:sha,GITHUB_WORKFLOW_SHA:sha,
  GITHUB_RUN_ID:'123',GITHUB_RUN_ATTEMPT:'2',CV14_STAGE_BYTES_INTENT:sha+':123:2'};
test('no upload from PR, different commit, same job retry or unarmed run',async()=>{
  for(const patch of [{GITHUB_EVENT_NAME:'pull_request'},{GITHUB_RUN_ATTEMPT:'3'},{GITHUB_RUN_ID:'124'},
    {GITHUB_WORKFLOW_SHA:'b'.repeat(40)},{GITHUB_REF_PROTECTED:'false'},{CV14_STAGE_BYTES_INTENT:'disabled'}]){
    const r=await main({...env,...patch},null,async()=>{throw Error('not authorized');});
    assert.deepEqual(r,{status:'STOP',code:'UNTRUSTED_OR_REPEATED_RUN'});
  }
});
test('separates actual byte transfer, dedup, and ambiguous provider state',async()=>{
  for(const [result,status] of [
    [{code:'ASSET_BYTES_COMPLETED_UNATTACHED',batchesAttempted:1,baselineAndVersionInventoryMatched:true},'BYTES_SENT'],
    [{code:'ASSET_BYTES_ALREADY_PRESENT',batchesAttempted:0,baselineAndVersionInventoryMatched:true},'NO_BYTES_SENT'],
    [{code:'ASSET_BYTES_COMPLETED_UNATTACHED',batchesAttempted:2,baselineAndVersionInventoryMatched:true},'STOP'],
    [{code:'ASSET_BYTES_COMPLETED_UNATTACHED',batchesAttempted:1},'STOP'],
    [{code:'POST_TIMEOUT',batchesAttempted:1,baselineAndVersionInventoryMatched:true},'STOP']]){
    assert.equal((await main(env,null,async()=>result)).status,status);
  }
});

test('safe coarse session diagnostics survive redaction, opaque values never pass',async()=>{
  const r=await main(env,null,async()=>({code:'SESSION_BUCKETS_MISSING',jwt:'opaque-fixture'}));
  assert.deepEqual(r,{status:'STOP',code:'SESSION_BUCKETS_MISSING'});
});
