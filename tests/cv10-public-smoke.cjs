'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {classify,inspect}=require('../tools/cv10-public-smoke.cjs');
const stage='cup-vision-staging.unkn0wn-games.workers.dev';
const redirect='https://fragrant-snowflake-b0d7.cloudflareaccess.com/cdn-cgi/access/login/'+stage;
test('standard unauthenticated staging smoke checks only pinned URLs without following redirects',async ()=>{
  const attempted=[];
  const result=await inspect(async (url,options)=>{
    attempted.push(url);
    assert.equal(options.redirect,'manual');
    assert.equal(options.credentials,'omit');
    assert.equal(options.method,'GET');
    return new Response(null,{status:302,headers:{location:redirect}});
  });
  assert.deepEqual(attempted,['/','/account.js','/privacy.html'].map(path=>'https://'+stage+path));
  assert.ok(result.every(x=>x.result==='expected-access'));
});
test('stage smoke rejects unverified or unexpectedly public responses without mirror output',async ()=>{
  assert.equal(classify(200,null),'unexpected-public-response');
  assert.equal(classify(403,null),'denied-but-policy-unconfirmed');
  assert.equal(classify(429,null),'unexpected-status');
  assert.equal(classify(302,redirect+'/other'),'unexpected-redirect');
  assert.equal(classify(307,redirect.replace('https:','http:')),'unexpected-redirect');
  assert.equal(classify(302,null),'unexpected-redirect');
  const result=await inspect(async()=>{throw Error('connection failure')});
  assert.ok(result.every(x=>x.status===null && x.result==='connection-unverified'));
});
