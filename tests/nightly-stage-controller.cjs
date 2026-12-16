'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../tools/nightly-stage-controller.cjs');
const guid=n=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa'+n;
function fixture(mode){
  const digest='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const sha='1'.repeat(40), accountId='2'.repeat(32),worker='cup-vision-staging',runId='12:1';
  const approval={repository:'251205102-prog/cup-vision',pr:20,branch:'feature/controlled-erasure',
    environment:'staging',worker,project:'ogoisztrzwhmkqdzoczg',sha,digest:'sha256:'+digest};
  const plan={approval,observed:{...approval,headSha:sha,ciSha:sha,prState:'open',ciResult:'success'},
    bytes:Buffer.from('abc'),bridge:guid(1),bridgeDeployment:guid(2),runId,bridgeApproved:true,
    bridgeCompatibleWithBothAssetGenerations:true};
  const trusted={accountId,soleWriterBoundary:true,conditionalWrites:true};
  const writes=[];
  let version=guid(1),deployment=guid(2),reads=0;
  const io={
    observe:async()=>({accountId,worker,deployment,atMs:1000,soleWriterHeld:true,
      previewsDisabled:mode!=='unsafe',accessUnchanged:!(mode==='drift'&&++reads===2),
      secretNamesUnchanged:true,dbCompatible:true,versions:[{id:version,percentage:100}]}),
    uploadUnserved:async v=>{writes.push('upload');assert.equal(v.expectedDeployment,guid(2));return {version:guid(3)};},
    validateUnserved:async v=>({...v,result:'PASS',unserved:mode!=='served'}),
    activate:async v=>{
      writes.push('activate');assert.equal(v.expectedDeployment,guid(2));
      version=guid(3);deployment=guid(4);
      if(mode==='lost-write')throw Error('ambiguous write');
      return {deployment,version,atMs:1000};
    },
    smoke:async()=>({version,deployment,runId:mode==='foreign-smoke'?'12:2':runId,artifactDigest:digest,
      atMs:1000,result:mode==='pass'?'PASS':mode==='retry'?'INCONCLUSIVE':'TERMINAL_FAIL'}),
    rollback:async v=>{
      writes.push('rollback');assert.equal(v.expectedDeployment,guid(4));
      version=guid(1);deployment=guid(5);return {version,deployment};
    }
  };
  return {plan,trusted,io,writes};
}
for(const [mode,action,writes] of [
  ['pass','PASS',['upload','activate']],['terminal','ROLLED_BACK',['upload','activate','rollback']],
  ['unsafe','STOP',[]],['drift','STOP',['upload']],['served','STOP',['upload']],
  ['retry','STOP',['upload','activate']],['foreign-smoke','STOP',['upload','activate']],
  ['lost-write','STOP',['upload','activate']]
])test(mode,async()=>{
  const f=fixture(mode);
  assert.equal((await run(f.plan,f.trusted,f.io,()=>1000)).action,action);
  assert.deepEqual(f.writes,writes);
});
test('no trusted conditional-write boundary means no writes',async()=>{
  const f=fixture('pass');
  assert.equal((await run(f.plan,{...f.trusted,conditionalWrites:false},f.io,()=>1000)).reason,'BOUNDARY');
  assert.deepEqual(f.writes,[]);
});
test('caller mutation during observe cannot substitute verified bytes or SHA',async()=>{
  const f=fixture('pass');
  const before=f.io.observe;
  const upload=f.io.uploadUnserved;
  f.io.observe=async (...args)=>{
    f.plan.bytes.fill(0);
    f.plan.approval.sha='3'.repeat(40);
    f.plan.bridgeApproved=false;
    f.trusted.accountId='4'.repeat(32);
    return before(...args);
  };
  f.io.uploadUnserved=async args=>{
    assert.equal(args.bytes.toString(),'abc');
    assert.equal(args.sha,'1'.repeat(40));
    return upload(args);
  };
  assert.equal((await run(f.plan,f.trusted,f.io,()=>1000)).action,'PASS');
});
test('reject coercible IDs and invalid clocks without writes',async()=>{
  const f=fixture('pass');
  assert.equal((await run({...f.plan,bridge:[f.plan.bridge]},f.trusted,f.io,()=>1000)).reason,'BOUNDARY');
  for(const now of [NaN,Infinity,-1,1000.5,'1000'])
    assert.equal((await run(f.plan,f.trusted,f.io,()=>now)).action,'STOP');
  assert.deepEqual(f.writes,[]);
});
