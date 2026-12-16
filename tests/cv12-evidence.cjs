'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {spawnSync} = require('node:child_process');
const {evaluate,normalDelta} = require('../tools/cv12-evidence.cjs');

function fixture(kind='normal', mode='synthetic') {
  const run = mode === 'synthetic' ? 'LAB-AA123456' : 'STG-AA123456';
  const project = mode === 'synthetic' ? 'local' : 'ogoisztrzwhmkqdzoczg';
  const from='2026-01-04T01:00:00Z', until='2026-01-04T01:11:00Z', at='2026-01-04T01:05:00Z';
  const sha='a'.repeat(40);
  const ui = {mode,run,sha,at,completed:true};
  const db = {mode,run,sha,at,project,slot:kind,matches:1,before:[1016,1000]};
  if (kind==='friend') {
    Object.assign(db,{after:[1016,1000],finishes:2,chatSent:1,chatSeen:1});
    Object.assign(ui,{chatArrivedWithoutReload:true,chatRead:true});
  } else if (kind==='forfeit') {
    Object.assign(db,{before:[3998,120],after:[4000,100],delta:[2,-20],rounds:0,receipts:0,status:'forfeited',loser:1,order:[0,1]});
    ui.confirmedExit=1;
  } else {
    Object.assign(db,{after:[992,1024],delta:[-24,24],rounds:4,receipts:8,status:'completed',score:[240,580],order:[0,1]});
    ui.score=[240,580];
    if(kind==='reconnect') {
      db.graceConsumed=[false,true];
      Object.assign(ui,{paused:1,resumed:1});
    }
  }
  return {schema:1,mode,project,run,sha,kind,from,until,db,ui};
}

for(const kind of ['friend','normal','reconnect','forfeit']) test('synthetic '+kind,()=>{
  assert.deepEqual(evaluate(fixture(kind)),{status:'PASS',reason:'synthetic_consistent',evidenceClass:'SYNTHETIC',releaseApproved:false});
});
test('staging claims cannot grant acceptance',()=>{
  assert.deepEqual(evaluate(fixture('normal','staging')), {status:'BLOCKED',reason:'staging_consistent_not_attested',evidenceClass:'UNATTESTED_STAGING',releaseApproved:false});
});
test('cross-mode or revision records fail closed',()=>{
  const e=fixture('normal','staging'); e.ui=fixture().ui;
  assert.equal(evaluate(e).reason,'record_scope');
  const b=fixture(); b.ui.sha='b'.repeat(40);
  assert.equal(evaluate(b).reason,'record_scope');
});
test('expired or malformed UTC window is never accepted',()=>{
  let e=fixture(); e.ui.at=e.until; assert.equal(evaluate(e).reason,'record_scope');
  e=fixture(); e.until='2026-02-31T01:05:00Z'; assert.equal(evaluate(e).reason,'window');
});
test('new inputs and transcript fields are rejected and not echoed',()=>{
  const e=fixture(); e.ui.transcript='unrelated';
  assert.equal(evaluate(e).reason,'shape');
  const malformed=spawnSync(process.execPath,['tools/cv12-evidence.cjs'],{input:'{invalid-unrelated-message',encoding:'utf8'});
  assert.equal(malformed.status,1); assert.doesNotMatch(malformed.stdout,/unrelated/);
});
test('not run, incomplete, and duplicate are distinct',()=>{
  let e=fixture(); delete e.db; assert.equal(evaluate(e).status,'BLOCKED');
  delete e.ui; assert.equal(evaluate(e).status,'NOT_RUN');
  e=fixture(); e.db.matches=2; assert.equal(evaluate(e).reason,'nonunique_match');
});
test('missing realtime/seen evidence and wrong reconnect side fail or block distinctly',()=>{
  let e=fixture('friend'); delete e.ui.chatRead; assert.equal(evaluate(e).status,'BLOCKED');
  e=fixture('friend'); e.db.chatSeen=0; assert.equal(evaluate(e).reason,'chat_delivery');
  e=fixture('reconnect'); e.db.graceConsumed=[true,false]; assert.equal(evaluate(e).reason,'resume_evidence');
});
test('RP consistency is not enough when the ranked formula differs',()=>{
  const e=fixture(); e.db.delta=[-25,25]; e.db.after=[991,1025];
  assert.equal(evaluate(e).reason,'rank_settlement');
  assert.deepEqual(normalDelta([3999,1000],[580,240]),[1,-1]);
  assert.equal(Math.abs(normalDelta([1000,4000],[1000,200])[0]),48);
});
test('forfeit needs explicit exit observation, not just result row',()=>{
  const e=fixture('forfeit'); e.ui.confirmedExit=0;
  assert.equal(evaluate(e).reason,'forfeit_settlement');
});
