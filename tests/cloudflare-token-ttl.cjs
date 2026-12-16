'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classify,verify}=require('../tools/cloudflare-token-ttl.cjs');
const now=Date.parse('2026-12-01T00:00:00Z');
const body=(expires_on,status='active')=>({success:true,result:{status,expires_on}});
test('an exact seven-day boundary warns, and equality to now expires',()=>{
  for(const [date,status] of [
    ['2026-12-08T00:00:00.001Z','AUTH_OK'],['2026-12-08T00:00:00.001+00:00','AUTH_OK'],['2026-12-08T00:00:00Z','EXPIRING_SOON'],
    ['2026-12-01T00:00:00.001Z','EXPIRING_SOON'],['2026-12-01T00:00:00Z','EXPIRED']])
    assert.equal(classify(200,body(date),now),status);
});
test('denials, unknown/malformed or missing expiry never claim a TTL',()=>{
  for(const date of ['',null,'2026-02-30T00:00:00Z','2026-12-08', '2026-12-08T00:00:00'])
    assert.equal(classify(200,body(date),now),'AUTH_FAILURE');
  assert.equal(classify(200,body('2026-12-08T00:00:00Z','disabled'),now),'AUTH_FAILURE');
  for(const status of [302,401,403,429,500])assert.equal(classify(status,body('2025-12-01T00:00:00Z'),now),'AUTH_FAILURE');
});
test('fixed read-only account endpoint, no redirect and no echoed data',async()=>{
  const account='a'.repeat(32),token='fake_only';
  assert.equal(await verify(account,token,async(url,opts)=>{
    assert.equal(url,'https://api.cloudflare.com/client/v4/accounts/'+account+'/tokens/verify');
    assert.equal(opts.headers.Authorization,'Bearer fake_only');
    assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
    return Response.json(body('2026-12-20T00:00:00Z'));
  },()=>now),'AUTH_OK');
  for(const [a,t] of [['bad/account',token],[account,'bad\nvalue']]){
    let called=false;
    assert.equal(await verify(a,t,()=>{called=true;}),'AUTH_FAILURE');assert.equal(called,false);
  }
  assert.equal(await verify(account,token,()=>{throw Error('sensitive provider payload');}),'AUTH_FAILURE');
});

test('future not-before and oversized replies stop without a false deadline',async()=>{
  const normal=body('2026-12-20T00:00:00Z');
  assert.equal(classify(200,{...normal,result:{...normal.result,not_before:'2026-12-01T00:00:01Z'}},now),'AUTH_FAILURE');
  assert.equal(await verify('a'.repeat(32),'fixture',async()=>new Response('x'.repeat(70000)),()=>now),'AUTH_FAILURE');
});
