// Operator workstation only. This file and the ledger must never be deployed to dist.
'use strict';
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const {randomUUID,createHmac}=require('node:crypto');
const uuid=s=>typeof s==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
function ledger(path,key,project){
  if(!/^[a-f0-9]{64}$/.test(key||'') || !path || !project)throw Error('ledger configuration');
  // Pre-provision a restricted file on an independent encrypted volume.
  const stat=fs.lstatSync(path);
  if(!stat.isFile() || stat.mode&0o077)throw Error('ledger permissions');
  const mac=s=>createHmac('sha256',Buffer.from(key,'hex')).update(project+'|'+s).digest('hex');
  const lines=()=>fs.readFileSync(path,'utf8').split('\n').filter(Boolean).map(line=>{
    const [date,ref,tag,sig,...extra]=line.split(' ');
    if(extra.length||!uuid(ref)||sig!==mac([date,ref,tag].join(' ')))throw Error('invalid ledger');
    return {ref,tag};
  });
  return {
    record(ref,user){
      if(!uuid(ref)||!uuid(user))throw Error('invalid job');
      const tag=mac(user),prior=lines().find(row=>row.ref===ref);
      if(prior && prior.tag!==tag)throw Error('ledger mismatch');
      if(prior)return;
      const row=[new Date().toISOString().slice(0,10),ref,tag].join(' ');
      const fd=fs.openSync(path,fs.constants.O_APPEND|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW);
      try{fs.writeFileSync(fd,row+' '+mac(row)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    },
    check(users){
      const tags=new Set(users.map(mac));
      return lines().filter(r=>tags.has(r.tag)).map(r=>r.ref);
    }
  };
}

async function processJob(ref,step,log,remove){
  if(!uuid(ref))throw Error('invalid request');
  const ticket=randomUUID();
  const next=cmd=>step(ref,cmd,ticket);
  let job=await next('claim');
  if(job.stage==='verified')return;
  try{
    log.record(ref,job.player);
    if(job.stage==='frozen'){
      const approved=job.player;
      job=await next('purge');
      if(job.player!==approved)throw Error('target changed');
    }
    if(job.stage!=='auth'||!uuid(job.player))throw Error('invalid stage');
    if(job.auth_exists)await remove(job.player);
    if((await next('verify')).stage!=='verified')throw Error('verification failed');
  }catch(e){
    await next('fail').catch(()=>{});
    throw e;
  }
}

// Run psql without shell interpolation, inherited Admin keys or .psqlrc.
function query(sql){
  const {PGSERVICE,PGSERVICEFILE,PGPASSFILE,HOME,PATH}=process.env;
  if(!PGSERVICE)throw Error('PGSERVICE required');
  const result=spawnSync('psql',['-X','-w','-qAt','-v','ON_ERROR_STOP=1'],{
    encoding:'utf8',input:sql,timeout:30000,maxBuffer:32*1024*1024,
    env:{PGSERVICE,PGSERVICEFILE,PGPASSFILE,HOME,PATH,PGSSLMODE:'verify-full'}
  });
  if(result.status!==0)throw Error('database command failed');
  return result.stdout.trim();
}
async function main(){
  const [mode,ref]=process.argv.slice(2);
  const {CV_LEDGER_FILE,CV_LEDGER_KEY,CV_ISOLATED_REF:project,CV_ADMIN_KEY}=process.env;
  if(!/^[a-z]{20}$/.test(project||'')||project==='rpcktfgokbtqfgwiavlt')throw Error('isolated project only');
  const log=ledger(CV_LEDGER_FILE,CV_LEDGER_KEY,project);
  if(mode==='check-restore'){
    // Empty, truncated or missing copies must never silently clear quarantine.
    const expected=Number(process.env.CV_LEDGER_ROWS);
    if(!Number.isSafeInteger(expected)||expected<1||
      fs.readFileSync(CV_LEDGER_FILE,'utf8').split('\n').filter(Boolean).length!==expected)
      throw Error('reconcile ledger inventory first');
    const ids=query(`select id from auth.users union select user_id from public.cup_vision_profiles
      union select player_a from public.cup_vision_matches union select player_b from public.cup_vision_matches
      union select player from cv_ops.deletion_requests
      union select sender from public.cv_chat_messages union select recipient from public.cv_chat_messages;`);
    const hits=log.check(ids?ids.split('\n'):[]);
    console.log('Reappeared or pending requests:',hits.length,...hits);
    if(hits.length)process.exitCode=2;
    return;
  }
  if(mode!=='run'||!CV_ADMIN_KEY)throw Error('configuration');
  const step=async(id,cmd,ticket)=>JSON.parse(query(
    `select cv_ops.erasure_step('${id}','${cmd}','${ticket}') where exists
      (select from cv_ops.erasure_gate where project_ref='${project}');`));
  await processJob(ref,step,log,async user=>{
    // Supabase Auth Admin deleteUser, hard deletion. No arbitrary hosts or redirects.
    const response=await fetch('https://'+project+'.supabase.co/auth/v1/admin/users/'+user,{
      method:'DELETE',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{apikey:CV_ADMIN_KEY,Authorization:'Bearer '+CV_ADMIN_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({should_soft_delete:false})
    });
    if(!response.ok)throw Error('admin request failed');
  });
  console.log('verified');
}
module.exports={ledger,processJob};
if(require.main===module)main().catch(()=>{console.error('Stopped. Check job state and ledger before retrying.');process.exitCode=1;});
