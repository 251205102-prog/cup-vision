'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { collectRank, SESSION, RANK } = require('../tools/nightly-stage-db.cjs');
const project = 'ogoisztrzwhmkqdzoczg';
const role = 'cv_nightly_observer';
const uid = n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const stamp = 1000000;
const cfg = { project, role, seats:[uid(1),uid(2)], host:'db.'+project+'.supabase.co',
  ca:'-----BEGIN CERTIFICATE-----\nFAKE TEST\n-----END CERTIFICATE-----' };
const input = { project, seats:[...cfg.seats], matchId:uid(7), startMs:stamp-2500 };
const session = { role, login:role, readonly:'on', privileged:false };
const match = { status:'completed', rounds:4, receipts:8, firstSeat:false, before:[1000,1016],
  after:[1024,992], delta:[24,-24], score:[580,240], graceConsumed:[false,true], loser:null };

function harness({ auth = session, rows = [match], fail, cleanup }={}) {
  const calls=[];
  class Client {
    constructor(o){calls.push(['config',o]);}
    async connect(){calls.push(['connect']); if(fail)throw Error('fake sensitive driver text');}
    async query(sql, params){
      calls.push([sql,params]);
      return {rows:sql===SESSION?[auth]:sql===RANK?rows:[]};
    }
    async end(){calls.push(['end']); if(cleanup)throw Error('fake internal diagnostic');}
  }
  return { calls, deps:{Client,now:()=>stamp} };
}

test('fixed TLS, readonly session and single bound match; no private identifiers in output',async()=>{
  const h=harness();
  const output=await collectRank(input,cfg,'mock secret',h.deps);
  assert.equal(output.status,'OBSERVED');
  assert.deepEqual(output.rank.order,[1,0]);
  assert.doesNotMatch(JSON.stringify(output), /mock secret|00000000/);
  const [connect,open,begin,sessionQuery,rankQuery,rollback,end]=h.calls;
  assert.equal(open[0],'connect');
  assert.equal(connect[1].port,5432);
  assert.equal(connect[1].ssl.rejectUnauthorized,true);
  assert.equal(connect[1].user,role);
  assert.equal(begin[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(sessionQuery[0],SESSION);
  assert.equal(rankQuery[0],RANK);
  assert.deepEqual(rankQuery[1].slice(0,3),[input.matchId,...cfg.seats]);
  assert.equal(rollback[0],'ROLLBACK');
  assert.equal(end[0],'end');
});
test('prod, malformed or independent seat mismatch never makes a connection',async()=>{
  const h=harness();
  for (const patch of [{project:'wrong'},{startMs:0},{matchId:'unknown'},{seats:[uid(1),uid(3)]}, {seats:[uid(1),uid(1)]}]) {
    assert.equal((await collectRank({...input,...patch},cfg,'x',h.deps)).reason,'SCOPE');
  }
  assert.equal((await collectRank(input,{...cfg,host:'untrusted.example'},'x',h.deps)).reason,'CONNECTION_NOT_PROVISIONED');
  assert.equal(h.calls.length,0);
});
test('pooler login pins target project and cannot specify privileged user',async()=>{
  const h=harness();
  await collectRank(input,{...cfg,host:'aws-0-ap-northeast-1.pooler.supabase.com'},'x',h.deps);
  assert.equal(h.calls[0][1].user,role+'.'+project);
  assert.equal(h.calls[0][1].ssl.servername,'aws-0-ap-northeast-1.pooler.supabase.com');
});
test('reject privileged and surprising roles before querying a match',async()=>{
  for (const patch of [{privileged:true},{readonly:'off'},{role:'postgres'},{login:'postgres'}]) {
    const h=harness({auth:{...session,...patch}});
    assert.equal((await collectRank(input,cfg,'x',h.deps)).reason,'UNTRUSTED_SESSION_ROLE');
    assert.equal(h.calls.some(([q])=>q===RANK),false);
  }
});
test('zero, duplicate and malformed records are not reported as observations',async()=>{
  for (const rows of [[],[match,match],[{...match,before:[1000,null]}]]) {
    const h=harness({rows});
    assert.equal((await collectRank(input,cfg,'x',h.deps)).reason,'MATCH_EVIDENCE');
  }
});
test('connection and cleanup failures never report raw errors or false success',async()=>{
  const failed=harness({fail:true}), closed=harness({cleanup:true});
  assert.deepEqual(await collectRank(input,cfg,'x',failed.deps),{status:'BLOCKED',reason:'DATABASE_UNAVAILABLE'});
  assert.deepEqual(await collectRank(input,cfg,'x',closed.deps),{status:'BLOCKED',reason:'DATABASE_CLOSE_FAILED'});
});

test('match, seats and time remain the reviewed tuple if changed while connecting', async()=>{
  const h=harness();
  const args={...input,seats:[...input.seats]};
  const Base=h.deps.Client;
  class Changed extends Base {
    async connect(){ args.matchId=uid(9);args.seats[0]=uid(8);args.startMs=0;await super.connect(); }
  }
  assert.equal((await collectRank(args,cfg,'x',{...h.deps,Client:Changed})).status,'OBSERVED');
  assert.deepEqual(h.calls.find(([q])=>q===RANK)[1],[input.matchId,...input.seats,
    new Date(input.startMs).toISOString(),new Date(stamp).toISOString()]);
});
