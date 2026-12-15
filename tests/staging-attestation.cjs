'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const flags='schemas rls table_acl service_acl rpc_acl chat realtime guard jobs safe_default'.split(' ');
const input={project_ref:'ogoisztrzwhmkqdzoczg',checks:Object.fromEntries(flags.map(k=>[k,true]))};
const script=path.join(__dirname,'../tools/verify-supabase-staging-attestation.cjs');
const call=(value,args=['--verify'])=>spawnSync(process.execPath,[script,...args],{
  input:typeof value==='string'?value:JSON.stringify(value),encoding:'utf8',timeout:5000
});
test('offline staging evidence validator is opt-in, scoped, and does not echo private fields',()=>{
  const skip=call('',[]);
  assert.equal(skip.status,0);
  assert.match(skip.stdout,/SKIP/);
  assert.equal(call(input).status,0);
  for(const invalid of [
    { ...input,project_ref:'unrelated' },
    { ...input,checks:{...input.checks,rls:false} },
    { ...input,checks:{...input.checks,rls:'true'} },
    'bad JSON',
    { ...input,unexpected:'hidden example field' }
  ]){
    const r=call(invalid);
    assert.equal(r.status,1);
    assert.doesNotMatch(r.stderr+r.stdout,/hidden example field/);
  }
});
