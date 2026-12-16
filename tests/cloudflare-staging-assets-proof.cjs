'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { probeCloudflareStagingAssetSession: probe } = require('../tools/cloudflare-staging-assets-proof.cjs');
const token='fixture-never-live-token', accountId='c'.repeat(32), worker='cup-vision-staging';
const api='https://api.cloudflare.com/client/v4/accounts/'+accountId;
const d='11111111-2222-3333-4444-555555555555', v='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const expires_on='2026-12-16T11:00:00Z', now=()=>Date.parse('2026-12-16T10:00:00Z');
const fp=createHash('sha256').update(JSON.stringify(['cv-stage-deployment-v1',accountId,worker,d])).digest('hex');
const pass=x=>Response.json({success:true,result:x});
const auth=()=>pass({status:'active',expires_on});
const versions = (...ids) => pass({items:(ids.length ? ids : [v]).map(id=>({id}))});
const deployment=(id=d)=>pass({deployments:[{id,versions:[{version_id:v,percentage:100}]}]});
const jwt='presetFixtureHeader.presetFixtureClaims.presetFixtureSignature';
const accepted=()=>pass({buckets:[['c52b7d50134e42b1e7839e62a021e129']],jwt});
function run(answers, overrides={}) {
  const calls=[];
  const result=probe({token,accountId,expectedVersionId:v,expectedDeploymentFingerprint:fp,now,
   fetchImpl:async (url, options)=>{
     calls.push({url, options});
     const next=answers[calls.length-1];
     if (next instanceof Error) throw next;
     if (!next) throw Error('Unexpected call');
     return next;
   },...overrides});
  return {result,calls};
}
test('fixed manifest metadata only and one POST between bound GET snapshots',async()=>{
 const {result,calls}=run([auth(),deployment(),versions(),accepted(),versions(),auth(),deployment()]);
 assert.deepEqual(await result,{baselineReadProof:true,permissionProven:true,attempted:true,stage:'session',code:'SESSION_GRANTED'});
 assert.deepEqual(calls.map(x=>[x.options.method,x.url]),[
  ['GET',api+'/tokens/verify'],['GET',api+'/workers/scripts/'+worker+'/deployments?per_page=1'],
  ['GET',api+'/workers/scripts/'+worker+'/versions?page=1&per_page=25'],
  ['POST',api+'/workers/scripts/'+worker+'/assets-upload-session'],
  ['GET',api+'/workers/scripts/'+worker+'/versions?page=1&per_page=25'],
  ['GET',api+'/tokens/verify'],['GET',api+'/workers/scripts/'+worker+'/deployments?per_page=1'],
 ]);
 assert.equal(calls[3].options.body,JSON.stringify({manifest:{'/public.css':{hash:'c52b7d50134e42b1e7839e62a021e129',size:6051}}}));
 assert.ok(calls.every(c=>c.options.redirect==='manual' && c.options.signal instanceof AbortSignal && c.options.headers.authorization==='Bearer '+token));
 assert.ok(!JSON.stringify(await result).includes(jwt));
});
test('block malformed/mismatched baseline and wrong or expired auth before any session',async()=>{
 for (const [overrides,answers] of [
  [{accountId:'not-the-account'},[]],
  [{expectedDeploymentFingerprint:'a'.repeat(64)},[auth(),deployment()]],
  [{},[Response.json({}, {status:401})]],
  [{},[pass({status:'active',expires_on:'2026-12-16T09:00:00Z'})]],
 ]) {
  const {result,calls}=run(answers,overrides);
  assert.equal((await result).stage,'before');
  assert.ok(calls.every(x=>x.options.method==='GET'));
 }
});
test('401/403, redirect, bad/oversize body and transport ambiguity never retry',async()=>{
 for(const [r,code] of [
  [Response.json({error:token},{status:401}),'SESSION_AUTH_REJECTED'],
  [Response.json({error:token},{status:403}),'SESSION_FORBIDDEN'],
  [Response.redirect('https://not-used.invalid',302),'SESSION_REDIRECT'],
  [pass({buckets:[],jwt:'unknown'}),'SESSION_RESPONSE_INVALID'],
  [new Response('x'.repeat(35000)),'SESSION_REQUEST_OR_RESPONSE_FAILED'],
  [new Error('raw '+token),'SESSION_REQUEST_OR_RESPONSE_FAILED'],
 ]){
   const {result,calls}=run([auth(),deployment(),versions(),r,versions(),auth(),deployment()]);
   assert.deepEqual(await result,{baselineReadProof:true,permissionProven:false,attempted:true,stage:'session',code});
   assert.equal(calls.filter(x=>x.options.method==='POST').length,1);
   assert.equal(calls.length,7);
 }
});
test('502 or granted session still rechecks and denies proof if deployment changes',async()=>{
 for(const r of [accepted(),new Response('',{status:502})]){
  const {result,calls}=run([auth(),deployment(),versions(),r,versions(),auth(),deployment(v)]);
  const x=await result;
  assert.equal(x.stage,'after'); assert.equal(x.code,'DEPLOYMENT_FINGERPRINT_MISMATCH');
  assert.equal(x.permissionProven,false);
  assert.equal(calls.filter(x=>x.options.method==='POST').length,1);
 }
});

test('unreadable, malformed or incomplete versions snapshot prevents POST',async()=>{
 for(const [res,code] of [
  [Response.json({}, {status:403}),'VERSION_LIST_FORBIDDEN'],
  [pass({items:[{id:v},{id:v}]}),'VERSION_LIST_INVALID'],
  [pass({items:[{id:'malformed'}]}),'VERSION_LIST_INVALID'],
  [pass({items:[{id:d}]}),'VERSION_LIST_ACTIVE_MISSING'],
  [new Response('x'.repeat(35000)),'VERSION_LIST_REQUEST_OR_RESPONSE_FAILED'],
  [Response.redirect('https://ignored.invalid',302),'VERSION_LIST_HTTP_UNEXPECTED'],
 ]){
   const {result,calls}=run([auth(),deployment(),res]);
   assert.deepEqual(await result,{baselineReadProof:false,permissionProven:false,attempted:false,stage:'versions_before',code});
   assert.equal(calls.length,3);
   assert.ok(calls.every(x=>x.options.method==='GET'));
 }
});
test('versions drift after session rejects proof even though active deployment unchanged',async()=>{
 const {result,calls}=run([auth(),deployment(),versions(),accepted(),versions(d,v),auth(),deployment()]);
 const resultValue=await result;
 assert.deepEqual(resultValue,{baselineReadProof:false,permissionProven:false,attempted:true,stage:'versions_after',code:'VERSION_LIST_CHANGED',sessionStatus:'SESSION_GRANTED'});
 assert.equal(calls.filter(x=>x.options.method==='POST').length,1);
 assert.ok(!JSON.stringify(resultValue).includes(d));
});
test('metadata after denied POST is still checked; a second POST never happens',async()=>{
 const {result,calls}=run([auth(),deployment(),versions(),Response.json({}, {status:403}), Response.json({}, {status:403}),auth(),deployment()]);
 assert.deepEqual(await result,{baselineReadProof:false,permissionProven:false,attempted:true,stage:'versions_after',code:'VERSION_LIST_FORBIDDEN',sessionStatus:'SESSION_FORBIDDEN'});
 assert.equal(calls.filter(x=>x.options.method==='POST').length,1);
});
function page(i) {
 const ids=Array.from({length:25},(_,k)=>'00000000-0000-0000-0000-'+String(i*25+k).padStart(12,'0'));
 return versions(...ids);
}
test('strict pagination can reach a short terminal page and rejects inventory beyond cap',async()=>{
 const good=run([auth(),deployment(),page(1),versions(),accepted(),page(1),versions(),auth(),deployment()]);
 assert.equal((await good.result).permissionProven,true);
 assert.ok(good.calls.some(x=>x.url.endsWith('page=2&per_page=25')));
 const over=run([auth(),deployment(),page(1),page(2),page(3),page(4)]);
 assert.deepEqual(await over.result,{baselineReadProof:false,permissionProven:false,attempted:false,stage:'versions_before',code:'VERSION_LIST_PAGE_LIMIT'});
 assert.ok(over.calls.every(x=>x.options.method==='GET'));
});
