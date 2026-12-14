// Operator workstation only. No config, ledger, key, SQL or tool belongs in dist.
'use strict';
const {randomUUID}=require('node:crypto');
const {read,ledger,uuid}=require('./ledger.cjs');
const {scan}=require('./restore.cjs');
const production='rpcktfgokbtqfgwiavlt';
function projectHosts(expected,configured){
  if(!/^[a-z]{20}$/.test(expected||'')||expected===production||expected!==configured)
    throw Error('wrong isolation project');
  return {db:'db.'+expected+'.supabase.co',auth:'https://'+expected+'.supabase.co/auth/v1'};
}
function adminApi(base,key){
  return async (user,method='GET',signal)=>{
    if(!uuid(user))throw Error('invalid identity');
    const response=await fetch(base+'/admin/users/'+user,{
      method,redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000),
      headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:method==='DELETE'?JSON.stringify({should_soft_delete:false}):undefined
    });
    if(!response.ok)throw Error('admin request failed');
    if(method==='GET')return response.json();
  };
}
// An independent synthetic Auth canary is provisioned outside the tool.
// Its private random app_metadata must match over BOTH channels. No key logging.
async function attest(db,api,{project,probe,marker}){
  projectHosts(project,project);
  if(!uuid(probe)||!uuid(marker))throw Error('missing probe');
  const {rows}=await db.query(`select a.id from auth.users a cross join cv_ops.erasure_gate g
    where a.id=$1 and a.deleted_at is null and g.project_ref=$2
      and a.raw_app_meta_data->>'cv_erasure_probe'=$3`,[probe,project,marker]);
  if(rows.length!==1)throw Error('wrong database');
  const remote=await api(probe);
  if(remote.id!==probe||remote.app_metadata?.cv_erasure_probe!==marker)throw Error('wrong Auth project');
}
async function processJob(ref,step,log,dispatch){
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
    if(job.auth_exists)await dispatch(job.player,()=>next('dispatch'));
    if((await next('verify')).stage!=='verified')throw Error('verification failed');
  }catch(e){
    await next('fail').catch(()=>{});
    throw e;
  }
}
async function runBound(db,api,config,ref,log){
  const check=()=>attest(db,api,config);
  await check();
  const step=async(id,cmd,ticket)=>{
    if(cmd==='purge')await check();
    const {rows}=await db.query('select cv_ops.erasure_step($1,$2,$3) as job',[id,cmd,ticket]);
    return rows[0].job;
  };
  await processJob(ref,step,{record(request,user){
    if(user===config.probe)throw Error('protected probe');
    log.record(request,user);
  }},async(user,authorize)=>{
    await check();
    if(user===config.probe||(await api(user)).id!==user)throw Error('target mismatch');
    await db.query('begin');
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    db.once('error',cancel);db.once('end',cancel);
    try{
      await db.query("set local lock_timeout='3s'; set local idle_in_transaction_session_timeout='25s'");
      const start=performance.now();
      const permit=await authorize();
      if(permit.player!==user||!permit.auth_exists||permit.stage!=='auth'||performance.now()-start>5000)
        throw Error('expired dispatch');
      controller.signal.throwIfAborted();
      await api(user,'DELETE',controller.signal);
      await db.query('commit');
    }catch(e){await db.query('rollback').catch(()=>{});throw e;}
    finally{db.off('error',cancel);db.off('end',cancel);}
  });
}
async function main(){
  const [mode,ref]=process.argv.slice(2);
  const config=JSON.parse(read(process.env.CV_CONFIG_FILE));
  const {project,file,key,anchor,password,ca,adminKey}=config;
  const hosts=projectHosts(process.env.CV_ISOLATED_REF,project);
  if(!['init','check-restore','run','preflight'].includes(mode))throw Error('unknown command');
  const log=ledger(file,key,project,anchor,mode==='init');
  if(mode==='init'){console.log('Ledger initialized');return;}
  const restore=mode==='check-restore';
  if(!password||(!restore&&(!ca||!adminKey||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')))
    throw Error('configuration');
  const {Client}=require('pg');
  // No service alias, arbitrary DSN, pooler or inherited PGHOST. Restore is local only.
  if(restore&&(!Number.isInteger(config.restorePort)||config.restorePort<1024||adminKey))
    throw Error('restore requires a separate local configuration');
  const db=new Client({host:restore?'127.0.0.1':hosts.db,port:restore?config.restorePort:5432,
    database:'postgres',user:'postgres',password,connectionTimeoutMillis:10000,
    ssl:restore?false:{ca,servername:hosts.db,rejectUnauthorized:true}});
  db.on('error',()=>{process.exitCode=1;});
  await db.connect();
  try{
    if(restore){
      const {hits,seen}=await scan(db,log);
      console.log('Tables scanned:',seen.size,'Requests requiring review:',hits.size);
      for(const [id,tables] of hits)console.log(id,...tables);
      if(hits.size)process.exitCode=2;
      return;
    }
    const api=adminApi(hosts.auth,adminKey);
    if(mode==='preflight'){
      await attest(db,api,config);console.log('DB and Auth probe matched');return;
    }
    await runBound(db,api,config,ref,log);
    console.log('verified');
  }finally{await db.end();}
}
module.exports={ledger,processJob,projectHosts,adminApi,attest,runBound};
if(require.main===module)main().catch(()=>{console.error('Stopped. Check isolation, job state and ledger before retrying.');process.exitCode=1;});
