'use strict';
// Local journal persistence only. The caller must provide a private, durable,
// single-host directory; never use ephemeral runner storage as cross-run proof.
const fs=require('node:fs/promises');
const {join,resolve}=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {start,resume,next}=require('./nightly-stage-journal.cjs');
const STATUS=new Set(['RECONCILE_ONLY','READ_ONLY_RECHECK','RUN_VERIFIED','RECOVERED_NOT_RELEASED','STOPPED_UNFINISHED','STOP_LIMIT']);
const digest=s=>createHash('sha256').update(s).digest('hex');
const revision=r=>'revision-'+String(r).padStart(3,'0')+'.json';
const max=32;
const stop=reason=>({status:'BLOCKED',reason});
const exact=(o,keys)=>o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));

async function privateDirectory(dir) {
  if(typeof dir!=='string'||dir!==resolve(dir)||await fs.realpath(dir)!==dir)throw Error('location');
  const st=await fs.lstat(dir);
  if(!st.isDirectory()||st.isSymbolicLink()||(process.platform!=='win32'&&((st.mode&0o077)!==0||
     typeof process.getuid==='function'&&st.uid!==process.getuid())))throw Error('permissions');
  // This portable helper cannot verify a Windows ACL; don't treat mode as proof.
  if(process.platform==='win32')throw Error('unsupported storage');
}
async function read(dir,pin,witness){
  const initial=start(pin);
  if(!initial)throw Error('pin');
  await privateDirectory(dir);
  const names=(await fs.readdir(dir)).filter(n=>n.startsWith('revision-')).sort();
  if(names.length>max+1||!names.every((n,i)=>n===revision(i)))throw Error('gap');
  if(witness!==undefined&&(!exact(witness,['revision','digest'])||
      !Number.isSafeInteger(witness.revision)||witness.revision<0||witness.revision>=names.length||
      typeof witness.digest!=='string'||!/^[a-f0-9]{64}$/.test(witness.digest)))throw Error('witness');
  let state=null,prev=null;
  for(const [i,n] of names.entries()){
    const file=join(dir,n), st=await fs.lstat(file);
    if(!st.isFile()||st.isSymbolicLink()||st.size>4096||(st.mode&0o077)!==0)throw Error('entry');
    const raw=await fs.readFile(file,'utf8'), row=JSON.parse(raw);
    if(!exact(row,['prev','state'])||row.prev!==prev||!exact(row.state,Object.keys(initial))||
      row.state.revision!==i||!STATUS.has(resume(row.state,pin))||
      i===0&&JSON.stringify(row.state)!==JSON.stringify(initial))throw Error('invalid');
    state=row.state;prev=digest(raw);
    if(witness?.revision===i&&witness.digest!==prev)throw Error('witness');
  }
  return {state,prev};
}
async function store(dir,state,prev){
  const file=join(dir,revision(state.revision));
  const tmp=join(dir,'.pending-'+randomUUID());let own=false,fd;
  try{
    fd=await fs.open(tmp,'wx',0o600);own=true;
    await fd.writeFile(JSON.stringify({prev,state})+'\n','utf8');
    await fd.sync();await fd.close();fd=null;
    // link() publishes the new revision only if missing; no overwrites.
    await fs.link(tmp,file);
    const dirfd=await fs.open(dir,'r');
    try{await dirfd.sync();}finally{await dirfd.close();}
  } finally {
    if(fd)await fd.close().catch(()=>{});
    if(own)await fs.unlink(tmp).catch(()=>{});
  }
}
async function status(dir,pin,witness){
  try{
    const {state,prev}=await read(dir,pin,witness);
    return state?{status:resume(state,pin),revision:state.revision,witness:{revision:state.revision,digest:prev}}:stop('NO_JOURNAL');
  }catch{return stop('JOURNAL_UNVERIFIED');}
}
async function initialize(dir,pin){
  try{
    const {state}=await read(dir,pin);
    if(state)return stop('ALREADY_INITIALIZED');
    await store(dir,start(pin),null);
    return {status:'RECORDED',revision:0};
  }catch{return stop('RECONCILE_STORAGE');}
}
async function record(dir,pin,expected,event,witness){
  try{
    const {state,prev}=await read(dir,pin,witness);
    if(!state||state.revision!==expected||expected>=max)return stop('STALE_OR_LIMIT');
    const row=next(state,pin,event);
    if(!row)return stop('UNACCEPTED_TRANSITION');
    await store(dir,row,prev);
    return {status:'RECORDED',revision:row.revision};
  }catch{return stop('RECONCILE_STORAGE');}
}
module.exports={status,initialize,record};
