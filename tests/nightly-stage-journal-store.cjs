'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const { tmpdir }=require('node:os');
const {join}=require('node:path');
const {status,initialize,record}=require('../tools/nightly-stage-journal-store.cjs');
const id=n=>'00000000-0000-4000-8000-00000000000'+n;
const pin={worker:'cup-vision-staging',run:'123:1',sha:'a'.repeat(40),digest:'b'.repeat(64),
  account:'c'.repeat(32),bridge:id(1),bridgeDeployment:id(2)};
const intent={...pin,revision:0,kind:'UPLOAD_INTENT',unrelated:'not to be persisted'};
const caseTest=(name,fn)=>test(name,{skip:process.platform==='win32'},async()=>{
  const dir=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'cv-night-fixture-')));
  try{await fn(dir);}finally{await fs.rm(dir,{recursive:true,force:true});}
});
caseTest('durable intent after restart does not replay',async dir=>{
  assert.equal((await initialize(dir,pin)).status,'RECORDED');
  assert.equal((await record(dir,pin,0,intent)).status,'RECORDED');
  assert.equal((await status(dir,pin)).status,'RECONCILE_ONLY');
  assert.equal((await status(dir,pin)).revision,1);
  assert.equal((await record(dir,pin,0,intent)).reason,'STALE_OR_LIMIT');
  assert.equal((await record(dir,pin,1,{...intent,revision:1})).reason,'UNACCEPTED_TRANSITION');
  assert.doesNotMatch(await fs.readFile(join(dir,'revision-001.json'),'utf8'),/not to be persisted/);
});
caseTest('same expected revision cannot be committed twice',async dir=>{
  await initialize(dir,pin);
  const race=await Promise.all([record(dir,pin,0,intent),record(dir,pin,0,intent)]);
  assert.equal(race.filter(x=>x.status==='RECORDED').length,1);
  assert.equal((await status(dir,pin)).status,'RECONCILE_ONLY');
  assert.equal((await status(dir,pin)).revision,1);
});
caseTest('truncated, modified or mismatched revision blocks without side effects',async dir=>{
  await initialize(dir,pin);await record(dir,pin,0,intent);
  assert.equal((await status(dir,{...pin,run:'123:2'})).reason,'JOURNAL_UNVERIFIED');
  await fs.writeFile(join(dir,'revision-001.json'),'{}\n',{mode:0o600});
  assert.equal((await status(dir,pin)).reason,'JOURNAL_UNVERIFIED');
  assert.equal((await record(dir,pin,1,{kind:'anything'})).reason,'RECONCILE_STORAGE');
});
caseTest('looser directory permissions are rejected',async dir=>{
  await fs.chmod(dir,0o755);
  assert.equal((await initialize(dir,pin)).reason,'RECONCILE_STORAGE');
  assert.equal((await fs.readdir(dir)).length,0);
});

caseTest('external witness detects a restored snapshot missing its last intent',async dir=>{
  await initialize(dir,pin);await record(dir,pin,0,intent);
  const observed=await status(dir,pin);
  assert.equal(observed.witness.revision,1);
  await fs.unlink(join(dir,'revision-001.json'));
  assert.equal((await status(dir,pin,observed.witness)).reason,'JOURNAL_UNVERIFIED');
  assert.equal((await record(dir,pin,0,intent,observed.witness)).reason,'RECONCILE_STORAGE');
});
