'use strict';
// Synthetic: no Cloudflare/GitHub credentials, SDKs, filesystem writes beyond temp or network.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {fork}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const intent='9a'.repeat(32);
const pin='4b'.repeat(20);
const proof=JSON.stringify({schema:1,intent,pin});
async function reserve(dir){
 const file=path.join(dir,'intent'),tmp=path.join(dir,randomUUID());
 const out=await fs.open(tmp,'wx',0o600);
 try {await out.writeFile(proof);await out.sync();} finally {await out.close();}
 try {
  await fs.link(tmp,file);
  const p=await fs.open(dir,'r');
  try {await p.sync();} finally {await p.close();}
  if(await fs.readFile(file,'utf8')!==proof) return 'STOP';
  return 'FIRST';
 } catch (e) {if(e.code==='EEXIST')return 'RECONCILE_ONLY'; throw e;}
 finally {await fs.unlink(tmp);}
}
function child(dir,phase) {
 const c=fork(__filename,['fixture-child',dir,phase],{stdio:['ignore','ignore','ignore','ipc'],env:{PATH:process.env.PATH}});
 const exit=new Promise((resolve,reject)=>{c.on('error',reject);c.on('exit',(code,signal)=>resolve({code,signal}));});
 const message=new Promise((resolve,reject)=>{c.once('message',resolve);c.once('error',reject);c.once('exit',()=>reject(new Error('child exited before receipt')));});
 return {c,exit,message};
}
if(process.argv[2]==='fixture-child'){
 const dir=process.argv[3],phase=process.argv[4];
 (async()=>{
  if(phase==='reconcile'){
   const prior=await fs.readFile(path.join(dir,'intent'),'utf8');
   if(prior!==proof){process.send('STOP');return;}
   let state;
   try {state=await fs.readFile(path.join(dir,'synthetic-provider'),'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}
   process.send(state===proof?'RECONCILED_UNSERVED':'AMBIGUOUS_NO_RETRY');
   return;
  }
  const result=await reserve(dir);
  if(phase==='after-accept'&&result==='FIRST'){
   const fake=await fs.open(path.join(dir,'synthetic-provider'),'wx',0o600);
   try{await fake.writeFile(proof);await fake.sync();}finally{await fake.close();}
  }
  process.send(result);
  if((phase==='before-send'||phase==='after-accept')&&result==='FIRST')process.on('message',()=>{});
 })().catch(()=>process.exit(2));
}else {
 function fixture(fn){return async()=>{const d=await fs.mkdtemp(path.join(os.tmpdir(),'cv14-witness-fixture-'));try{await fn(d);}finally{await fs.rm(d,{recursive:true,force:true});}};}
 test('two processes racing for one durable intent: exactly one winner',fixture(async d=>{
  const a=child(d,'compete'),b=child(d,'compete');
  assert.deepEqual((await Promise.all([a.message,b.message])).sort(),['FIRST','RECONCILE_ONLY']);
  assert.deepEqual(await Promise.all([a.exit,b.exit]),[{code:0,signal:null},{code:0,signal:null}]);
 }));
 for(const phase of ['before-send','after-accept'])test('actual SIGKILL '+phase+' leaves no replay',fixture(async d=>{
  const writer=child(d,phase);
  assert.equal(await writer.message,'FIRST');
  assert.ok(writer.c.kill('SIGKILL'));
  assert.deepEqual(await writer.exit,{code:null,signal:'SIGKILL'});
  const recovery=child(d,'reconcile'), replay=child(d,'compete');
  assert.equal(await recovery.message,phase==='after-accept'?'RECONCILED_UNSERVED':'AMBIGUOUS_NO_RETRY');
  assert.equal(await replay.message,'RECONCILE_ONLY');
  await Promise.all([recovery.exit,replay.exit]);
  assert.deepEqual((await fs.readdir(d)).sort(),phase==='after-accept'?['intent','synthetic-provider']:['intent']);
 }));
}
