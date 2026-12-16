'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {start,resume,next}=require('../tools/nightly-stage-journal.cjs');
const id=x=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa'+x;
const pin={run:'12:1',sha:'1'.repeat(40),digest:'2'.repeat(64),account:'3'.repeat(32),
  worker:'cup-vision-staging',bridge:id(1),bridgeDeployment:id(2)};
const move=(s,kind,fields={})=>next(s,pin,{...pin,kind,candidate:s.candidate,deployment:s.deployment,revision:s.revision,...fields});
test('serialized intent requires reconciliation and will not replay',()=>{
  const state=move(start(pin),'UPLOAD_INTENT');
  const restored=JSON.parse(JSON.stringify(state));
  assert.equal(resume(restored,pin),'RECONCILE_ONLY');
  assert.equal(move(restored,'UPLOAD_INTENT'),null);
  assert.equal(move(restored,'RETRY_READ'),null);
  assert.equal(move(restored,'UPLOAD_CONFIRMED',{candidate:id(3),unserved:false}),null);
  assert.equal(move(restored,'UPLOAD_CONFIRMED',{candidate:id(3),unserved:true}).phase,'UPLOADED');
});
test('identity, CAS revision, and globally bounded read attempts',()=>{
  let s=start(pin);
  assert.equal(resume(s,{...pin,run:'12:2'}),'STOP_IDENTITY');
  for(const field of ['sha','digest','worker','run','account','bridge','bridgeDeployment'])
    assert.equal(move(s,'RETRY_READ',{[field]:'wrong'}),null);
  for(let i=0;i<3;i++)s=move(s,'RETRY_READ',{raw:'not journaled'});
  assert.equal(Object.hasOwn(s,'raw'),false);
  assert.equal(resume(s,pin),'STOP_LIMIT');
  assert.equal(move(s,'RETRY_READ'),null);
  assert.equal(move(s,'UPLOAD_INTENT'),null);
  assert.equal(move(s,'STOP',{revision:2}),null);
});
test('only exact candidate failure can lead to verified bridge restoration',()=>{
  let s=move(start(pin),'UPLOAD_INTENT');
  s=move(s,'UPLOAD_CONFIRMED',{candidate:id(3),unserved:true});
  assert.equal(move(s,'ACTIVATE_INTENT'),null);
  s=move(s,'VALIDATE_PASS',{unserved:true});
  s=move(s,'ACTIVATE_INTENT');
  assert.equal(resume(s,pin),'RECONCILE_ONLY');
  s=move(s,'ACTIVATE_CONFIRMED',{deployment:id(4)});
  assert.equal(move(s,'SMOKE_TERMINAL_FAIL',{deployment:id(5)}),null);
  assert.equal(resume(move(s,'SMOKE_PASS'),pin),'RUN_VERIFIED');
  s=move(s,'SMOKE_TERMINAL_FAIL');
  assert.equal(move(s,'ROLLBACK_INTENT'),null);
  s=move(s,'ROLLBACK_INTENT',{policy:'ROLLBACK_ELIGIBLE'});
  assert.equal(resume(s,pin),'RECONCILE_ONLY');
  assert.equal(move(s,'ROLLBACK_CONFIRMED',{activeVersion:id(1),recoveryDeployment:pin.bridgeDeployment}),null);
  s=move(s,'ROLLBACK_CONFIRMED',{activeVersion:id(1),recoveryDeployment:id(5)});
  assert.equal(s.phase,'ROLLED_BACK');
  assert.equal(resume(s,pin),'RECOVERED_NOT_RELEASED');
});

test('stopped work is not reported as complete',()=>{
  assert.equal(resume(move(start(pin),'STOP'),pin),'STOPPED_UNFINISHED');
});
