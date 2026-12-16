'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {check,classify}=require('../tools/overnight-preflight.cjs');
const bytes=Buffer.from('abc');
const sha='a'.repeat(40);
const pin={repository:'251205102-prog/cup-vision',pr:20,branch:'feature/controlled-erasure',
  environment:'staging',worker:'cup-vision-staging',project:'ogoisztrzwhmkqdzoczg',
  sha,digest:'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'};
const state={...pin,headSha:sha,ciSha:sha,prState:'open',ciResult:'success'};
test('offline staging check is not deploy authorization',()=>{
  assert.equal(check(pin,state,bytes),'PREFLIGHT_ONLY');
  for(const obj of [pin,state])for(const key of Object.keys(obj)){
    const incomplete={...obj};delete incomplete[key];
    assert.equal(obj===pin?check(incomplete,state,bytes):check(pin,incomplete,bytes),'STOP_SCHEMA');
  }
  assert.equal(check(pin,{...state,token:'fake'},bytes),'STOP_SCHEMA');
});
test('reject target substitution even if both documents agree',()=>{
  for(const key of ['repository','pr','branch','environment','worker','project']){
    assert.equal(check({...pin,[key]:'other'},{...state,[key]:'other'},bytes),'STOP_TARGET');
  }
});
test('no abbreviated, stale or untested revisions',()=>{
  for(const bad of ['HEAD','abc',sha.toUpperCase(),'0'.repeat(40),sha+'\n']){
    assert.equal(check({...pin,sha:bad},{...state,sha:bad,headSha:bad,ciSha:bad},bytes),'STOP_SHA');
  }
  for(const key of ['sha','headSha','ciSha'])assert.equal(check(pin,{...state,[key]:'b'.repeat(40)},bytes),'STOP_SHA');
  for(const change of [{ciResult:'skipped'},{ciResult:'failure'},{prState:'closed'}])
    assert.equal(check(pin,{...state,...change},bytes),'STOP_STATUS');
});
test('reviewed digest, observed digest and nonempty bytes must agree',()=>{
  for(const digest of ['',pin.digest.slice(7),'sha256:'+'0'.repeat(64)]){
    assert.equal(check({...pin,digest},{...state,digest},bytes),'STOP_DIGEST');
    assert.equal(check(pin,{...state,digest},bytes),'STOP_DIGEST');
  }
  for(const data of [null,Buffer.alloc(0),Buffer.from('abcd')])
    assert.equal(check(pin,state,data),'STOP_DIGEST');
});
test('status evidence only, no claims about root cause or response content',()=>{
  assert.equal(classify(401),'HTTP_401_UNAUTHORIZED');
  assert.equal(classify(403),'HTTP_403_FORBIDDEN');
  for(const value of [null,200,302,429,500,'401',{status:403,body:'fake'}])
    assert.equal(classify(value),'NO_AUTH_CONCLUSION');
});
