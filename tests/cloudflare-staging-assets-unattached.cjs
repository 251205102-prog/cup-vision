'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const { readFileSync }=require('node:fs');
const { createHash }=require('node:crypto');
const { uploadSingleChangedStagingAssetUnattached: single }=require('../tools/cloudflare-staging-assets-unattached.cjs');
const approvedChangedAssetSha256='18db475779b94fd198f461941b3cd6fcbb791865479f6345c5893d8c4bc00e53';
const publicPath='/operations.'+approvedChangedAssetSha256+'.js';
const candidate={hash:'85c2a01455178b76282dc9a6282526d6'};
const rawPublicAsset=readFileSync(require('node:path').join(__dirname,'../operations.js'));
const d='00000000-1111-2222-3333-444444444444', v='11111111-2222-3333-4444-555555555555';
const auth='fixture-cloudflare-bearer-never-live', accountId='e'.repeat(32), worker='cup-vision-staging';
const api='https://api.cloudflare.com/client/v4/accounts/'+accountId;
const now=()=>Date.parse('2026-12-16T12:00:00Z');
const fp=createHash('sha256').update(JSON.stringify(['cv-stage-deployment-v1',accountId,worker,d])).digest('hex');
const part=obj=>Buffer.from(JSON.stringify(obj)).toString('base64url');
const jwt=(label,single=false)=>part({alg:'RS256'})+'.'+part({exp:Math.floor(now()/1000)+600,wrangler_single_asset_uploads:single,label})+'.'+Buffer.from('fake signature for fixture '+label).toString('base64url');
const uploadJwt=jwt('upload'), completionJwt=jwt('completion');
const ok=(result,status=200)=>Response.json({success:true,result},{status});
function setup({mutations=[],drift=false,replaceDeployment=false,invalidProof=false,fn=single,overrides={}}={}) {
 const calls=[];let secretReads=0, posts=0;
 const result=fn({rawPublicAsset,approvedChangedAssetSha256,accountId,expectedVersionId:v,expectedDeploymentFingerprint:fp,now,
   credentialProvider:async()=>{secretReads++;return auth;},
   fetchImpl:async(url,opts)=>{
    calls.push([url,opts]);
    if(opts.method==='POST'){
     const res=mutations[posts++];
     if(res instanceof Error)throw res;
     if(!res)throw Error('unexpected fixture request');
     return res;
    }
    if(url===api+'/tokens/verify')return ok({status:invalidProof?'disabled':'active',expires_on:'2026-12-16T13:00:00Z'});
    if(url===api+'/workers/scripts/'+worker+'/deployments?per_page=1')return ok({deployments:[{id:replaceDeployment&&posts?v:d,versions:[{version_id:v,percentage:100}]}]});
    if(url===api+'/workers/scripts/'+worker+'/versions?page=1&per_page=25')return ok({items:drift&&posts?[{id:d},{id:v}]:[{id:v}]});
    throw Error('unexpected fixture route');
   },...overrides});
 return {result,calls,secretReads:()=>secretReads};
}
test('no writes if token/baseline proof fails', async()=>{
 const t=setup({invalidProof:true});
 assert.deepEqual(await t.result,{code:'BASELINE_BEFORE_UNVERIFIED',attempted:false});
 assert.ok(t.calls.every(([,x])=>x.method==='GET'));
});
test('ambiguous bytes post and redirects never retry, always read both surfaces again',async()=>{
 for(const [r,code] of [
  [new Error('internal raw '+auth),'POST_REQUEST_OR_RESPONSE_FAILED'],
  [Response.redirect('https://another.invalid',302),'POST_HTTP_UNEXPECTED'],
  [ok({},202),'COMPLETION_UNVERIFIED'],
 ]){
  const t=setup({mutations:[ok({buckets:[[candidate.hash]],jwt:uploadJwt}),r]});
  assert.deepEqual(await t.result,{code,batchesAttempted:1,attempted:true,baselineAndVersionInventoryMatched:true});
  assert.equal(t.calls.filter(([,o])=>o.method==='POST').length,2);
  assert.equal(t.calls.filter(([u])=>u.includes('/versions?')).length,2);
  assert.equal(t.calls.filter(([u])=>u.includes('/deployments?')).length,2);
 }
});
test('readback detects newly created version or replaced deployment even when API completes',async()=>{
 for(const change of [{drift:true},{replaceDeployment:true}]){
  const t=setup({...change,mutations:[ok({buckets:[[candidate.hash]],jwt:uploadJwt}),ok({jwt:completionJwt},201)]});
  assert.deepEqual(await t.result,{code:'READBACK_UNVERIFIED',transferStatus:'ASSET_BYTES_COMPLETED_UNATTACHED',batchesAttempted:1,attempted:true});
  assert.equal(t.calls.filter(([,o])=>o.method==='POST').length,2);
 }
});
test('single changed-asset proof requires independent digest before retrieving credential',async()=>{
 let read=0, calls=0;
 const r=await single({rawPublicAsset,approvedChangedAssetSha256:'0'.repeat(64),
  credentialProvider:async()=>{read++;return auth;},fetchImpl:async()=>{calls++;}});
 assert.deepEqual(r,{code:'CHANGED_ASSET_PIN_UNVERIFIED',attempted:false});
 assert.equal(read,0); assert.equal(calls,0);
});
test('single proof posts only the independently approved changed public JS bytes',async()=>{
 const {result,calls}=setup({
  fn:single,
  overrides:{approvedChangedAssetSha256,rawPublicAsset},
  mutations:[ok({buckets:[[candidate.hash]],jwt:uploadJwt}),ok({jwt:completionJwt},201)],
 });
 assert.deepEqual(await result,{code:'ASSET_BYTES_COMPLETED_UNATTACHED',batchesAttempted:1,attempted:true,baselineAndVersionInventoryMatched:true});
 const posts=calls.filter(([,o])=>o.method==='POST');
 assert.equal(posts.length,2);
 assert.deepEqual(JSON.parse(posts[0][1].body),{manifest:{[publicPath]:{hash:candidate.hash,size:38937}}});
 const records=Array.from(posts[1][1].body.entries());
 assert.equal(records.length,1);assert.equal(records[0][0],candidate.hash);
 assert.equal(createHash('sha256').update(Buffer.from(await records[0][1].text(),'base64')).digest('hex'),approvedChangedAssetSha256);
});
test('one-asset proof never follows extra requested hash and does not mislabel dedup as bytes sent',async()=>{
 for(const [bucket, code] of [[[[candidate.hash,'0'.repeat(32)]],'SESSION_BUCKET_COUNT_INVALID'],[[],'ASSET_BYTES_ALREADY_PRESENT']]){
  const {result,calls}=setup({fn:single,overrides:{approvedChangedAssetSha256,rawPublicAsset},mutations:[ok({buckets:bucket,jwt:uploadJwt})]});
  assert.deepEqual(await result,{code,batchesAttempted:0,attempted:true,baselineAndVersionInventoryMatched:true});
  assert.equal(calls.filter(([,o])=>o.method==='POST').length,1);
 }
});

test('even repeating the exact accepted hash in two buckets cannot post a byte',async()=>{
  const t=setup({mutations:[ok({buckets:[[candidate.hash],[candidate.hash]],jwt:uploadJwt})]});
  assert.equal((await t.result).code,'SESSION_BUCKET_COUNT_INVALID');
  assert.equal(t.calls.filter(([,o])=>o.method==='POST').length,1);
});
test('official opaque JWT string and 201 completion accepted without local claim assumptions',async()=>{
 for(const bearer of ['fixture-opaque+token/_~==', part({alg:'provider-new'})+'.'+part({scope:'fixture'})+'.x']){
  const opaqueCompletion='fixture-opaque-completion+._/~==';
  const {result,calls}=setup({mutations:[ok({buckets:[[candidate.hash]],jwt:bearer}),ok({jwt:opaqueCompletion},201)]});
  assert.deepEqual(await result,{code:'ASSET_BYTES_COMPLETED_UNATTACHED',batchesAttempted:1,attempted:true,baselineAndVersionInventoryMatched:true});
  const posts=calls.filter(([,o])=>o.method==='POST');
  assert.equal(posts.length,2);
  assert.equal(posts[1][1].headers.authorization,'Bearer '+bearer);
  assert.ok(!JSON.stringify(await result).includes(opaqueCompletion));
 }
});
test('splits fixed bucket/bearer failure codes, never emits claims or follows alternate endpoint',async()=>{
 const numericExpired=part({alg:'ignored'})+'.'+part({exp:Math.floor(now()/1000)-1})+'.x';
 for(const [result,code] of [
  [{buckets:[[candidate.hash]],jwt:'bad\r\nX-Test:1'},'SESSION_BEARER_UNSAFE_OR_MISSING'],
  [{buckets:[[candidate.hash]],jwt:'bad \u00e9'},'SESSION_BEARER_UNSAFE_OR_MISSING'],
  [{buckets:[[candidate.hash]]},'SESSION_BEARER_UNSAFE_OR_MISSING'],
  [{jwt:uploadJwt},'SESSION_BUCKETS_MISSING'],
  [{jwt:uploadJwt,buckets:null},'SESSION_BUCKETS_SHAPE_INVALID'],
  [{jwt:uploadJwt,buckets:[candidate.hash]},'SESSION_BUCKETS_SHAPE_INVALID'],
  [{jwt:uploadJwt,buckets:[[]]},'SESSION_BUCKET_COUNT_INVALID'],
  [{jwt:uploadJwt,buckets:[['0'.repeat(32)]]},'SESSION_BUCKET_HASH_INVALID'],
  [{jwt:jwt('single unsupported',true),buckets:[[candidate.hash]]},'SESSION_MULTIPART_UNSUPPORTED'],
  [{jwt:numericExpired,buckets:[[candidate.hash]]},'SESSION_EXPIRED'],
 ]){
  const r=setup({mutations:[ok(result)]});
  assert.equal((await r.result).code,code);
  assert.equal(r.calls.filter(([,o])=>o.method==='POST').length,1);
 }
});
test('strict final 201 with body success plus safe completion bearer remains necessary',async()=>{
 for(const response of [
  ok({jwt:'completion-opaque'},202),ok({},201),ok({jwt:'wrong whitespace'},201),
  ok({jwt:'wrong\n'},201),Response.json({success:false,result:{jwt:'completion-opaque'}},{status:201}),
 ]){
  const r=setup({mutations:[ok({buckets:[[candidate.hash]],jwt:'upload-opaque'}),response]});
  assert.ok(['COMPLETION_UNVERIFIED','POST_SCHEMA_INVALID'].includes((await r.result).code));
  assert.equal(r.calls.filter(([,o])=>o.method==='POST').length,2);
 }
});
