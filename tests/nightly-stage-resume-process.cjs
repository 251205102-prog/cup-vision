'use strict';
// Deliberately crash a real child process, but only after persisting dummy local
// fixture state. No API adapters, credentials, sockets, or provider writes.
const test=require('node:test'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const mod=require.resolve('../tools/nightly-stage-journal-store.cjs');
const id=n=>'00000000-0000-4000-8000-00000000000'+n;
const pin={worker:'cup-vision-staging',run:'456:2',sha:'a'.repeat(40),digest:'b'.repeat(64),
  account:'c'.repeat(32),bridge:id(1),bridgeDeployment:id(2)};
const childSource=`
const fs=require('node:fs/promises');
const assert=require('node:assert/strict');
const [modulePath,dir,history,mode,pinText]=process.argv.slice(1);
const pin=JSON.parse(pinText);
const store=require(modulePath);
const event=(kind,revision,plus={})=>({...pin,kind,revision,candidate:null,deployment:null,...plus});
(async()=>{
  if(mode==='start-read'||mode==='start-write'){
    assert.equal((await store.initialize(dir,pin)).status,'RECORDED');
    const kind=mode==='start-write'?'UPLOAD_INTENT':'RETRY_READ';
    assert.equal((await store.record(dir,pin,0,event(kind,0))).status,'RECORDED');
    if(mode==='start-write')await fs.writeFile(history,'one simulated side effect\u005cn',{flag:'wx',mode:0o600});
    const state=await store.status(dir,pin); assert.equal(state.revision,1);
    setInterval(()=>{},1000);process.send({pid:process.pid,state});
    return;
  }
  const saved=JSON.parse(await fs.readFile(history+'.anchor','utf8'));
  const state=await store.status(dir,pin,saved.witness);
  if(mode==='resume-read'){
    const next=await store.record(dir,pin,1,event('RETRY_READ',1),saved.witness);
    const after=await store.status(dir,pin,saved.witness);
    process.send({pid:process.pid,state,next,after});
  } else if(mode==='resume-write'){
    const replay=await store.record(dir,pin,1,event('UPLOAD_INTENT',1),saved.witness);
    process.send({pid:process.pid,state,replay,sent:(await fs.readFile(history,'utf8')).trim().split('\u005cn').length});
  } else if(mode==='resume-missing'){
    const replay=await store.record(dir,pin,0,event('UPLOAD_INTENT',0),saved.witness);
    process.send({pid:process.pid,state,replay});
  }
})().then(()=>{if(!mode.startsWith('start-'))process.disconnect();}).catch(error=>{
  console.error(error.stack);process.exit(1);
});
`;
async function scenario(mode,verify) {
  const root=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'cv14-crash-')));
  const dir=join(root,'journal'), history=join(root,'fixture-outbox');
  await fs.mkdir(dir,{mode:0o700});
  const children=[];
  function run(m){
    // Explicit minimal env; never pass any hosted variables into fixture child.
    const p=spawn(process.execPath,['-e',childSource,mod,dir,history,m,JSON.stringify(pin)],
      {env:{},stdio:['ignore','ignore','pipe','ipc']});
    children.push(p);
    let err='';p.stderr.setEncoding('utf8');p.stderr.on('data',s=>{err+=s;});
    const msg=new Promise((resolve,reject)=>{
      p.once('message',resolve);
      p.once('error',reject);
      p.once('exit',(c,s)=>reject(Error('Fixture child exited before acknowledgement: '+c+' '+s+' '+err)));
    });
    return {p,msg};
  }
  try {
    const first=run(mode);
    const acknowledged=await first.msg;
    const witnessFile=await fs.open(history+'.anchor','wx',0o600);
    try{await witnessFile.writeFile(JSON.stringify({witness:acknowledged.state.witness}));await witnessFile.sync();}
    finally{await witnessFile.close();}
    const exited=once(first.p,'exit');
    assert.equal(first.p.kill('SIGKILL'),true);
    assert.deepEqual(await exited,[null,'SIGKILL']);
    await verify(run,acknowledged,dir);
  } finally{
    for(const p of children)if(p.exitCode===null && p.signalCode===null){const ended=once(p,'exit');p.kill('SIGKILL');await ended;}
    await fs.rm(root,{recursive:true,force:true});
  }
}
const options={skip:process.platform==='win32',timeout:10000};
test('real SIGKILL and second process: an interrupted read resumes within the original read budget',options,async()=>{
  await scenario('start-read',async(run,before)=>{
    const next=await run('resume-read').msg;
    assert.notEqual(next.pid,before.pid);
    assert.equal(next.state.status,'READ_ONLY_RECHECK');
    assert.deepEqual(next.next,{status:'RECORDED',revision:2});
    assert.equal(next.after.revision,2);
  });
});
test('real SIGKILL after durable write intent and ambiguous fixture side effect: restart never repeats it',options,async()=>{
  await scenario('start-write',async(run,before)=>{
    const next=await run('resume-write').msg;
    assert.notEqual(next.pid,before.pid);
    assert.equal(next.state.status,'RECONCILE_ONLY');
    assert.equal(next.replay.reason,'UNACCEPTED_TRANSITION');
    assert.equal(next.sent,1);
  });
});
test('real SIGKILL then missing journal tail: independent witness blocks replay from older snapshot',options,async()=>{
  await scenario('start-write',async(run,before,dir)=>{
    await fs.unlink(join(dir,'revision-001.json'));
    const next=await run('resume-missing').msg;
    assert.notEqual(next.pid,before.pid);
    assert.equal(next.state.reason,'JOURNAL_UNVERIFIED');
    assert.equal(next.replay.reason,'RECONCILE_STORAGE');
  });
});
