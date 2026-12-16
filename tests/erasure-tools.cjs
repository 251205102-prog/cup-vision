'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ledger,projectHosts,runBound}=require('../tools/erasure.cjs');

test('independent ledger head detects truncation, replacement, wrong keys and missing files',()=>{
 const privateFile=()=>path.join(fs.mkdtempSync(path.join(os.tmpdir(),'cv-head-')),'records');
 const file=privateFile(),anchor=privateFile(),key=randomBytes(32).toString('hex');
 const log=ledger(file,key,'lab',anchor,true);
 const reopen=()=>ledger(file,key,'lab',anchor);
 const user=randomUUID(),ref=randomUUID();
 assert.throws(()=>log.matcher(),/no checkpointed/);
 log.record(ref,user);
 assert.deepEqual(log.check([ref]),[ref]);
 const older=fs.readFileSync(file);
 log.record(randomUUID(),randomUUID());
 const latest=fs.readFileSync(file,'utf8');
 assert.deepEqual(reopen().check([user]),[ref]);
 for(const content of ['',older,latest.split('\n').slice(1).join('\n'),latest.replace(ref,randomUUID()),latest+latest]){
   fs.writeFileSync(file,content);
   assert.throws(reopen);
 }
 fs.writeFileSync(file,latest);
 assert.throws(()=>ledger(file,undefined,'lab',anchor));
 assert.throws(()=>ledger(file,'0'.repeat(64),'lab',anchor));
 assert.throws(()=>ledger(file,key,'other',anchor));
 fs.chmodSync(file,0o644);assert.throws(reopen);fs.chmodSync(file,0o600);
 fs.renameSync(anchor,anchor+'.old');assert.throws(reopen);
 fs.renameSync(anchor+'.old',anchor);fs.renameSync(file,file+'.old');assert.throws(reopen);
});
test('different projects, mismatched probe and unexpected configuration stop before claim',async()=>{
 const a='a'.repeat(20),b='b'.repeat(20),prod='rpcktfgokbtqfgwiavlt';
 for(const args of [[a,b],[prod,prod],[a,prod],['localhost','localhost']])
   assert.throws(()=>projectHosts(...args));
 const cfg={project:a,marker:randomUUID(),probe:randomUUID()};
 let claims=0;
 const db={query:async(sql,params)=>{
   if(sql.includes('erasure_step'))claims++;
   return {rows:params[1]===a?[{id:cfg.probe}]:[]};
 }};
 const wrong=async()=>({id:cfg.probe,app_metadata:{cv_erasure_probe:randomUUID()}});
 await assert.rejects(runBound(db,wrong,cfg,randomUUID(),{}),/wrong Auth/);
 await assert.rejects(runBound(db,wrong,{...cfg,project:b},randomUUID(),{}),/wrong database/);
 assert.equal(claims,0);
});
