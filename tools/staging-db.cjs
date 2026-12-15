'use strict';
// Dedicated, empty Tokyo staging project only. No URLs, credentials or SQL from argv.
const fs=require('node:fs');
const path=require('node:path');
const ref='ogoisztrzwhmkqdzoczg';
const migrations=['setup','test_tools','security','cron_retention','integrity','integrity_enforce',
  'integrity_maintenance','operations','operations_maintenance','deletion_requests','deletion_guard',
  'erasure','admin_mfa','erasure_realtime','staging_access'];
const read=n=>fs.readFileSync(path.join(__dirname,'../supabase_'+n+'.sql'),'utf8').replaceAll('\r\n','\n');

function connection(env){
  const host=env.CV_STAGING_POOLER;
  if(env.CV_STAGING_REF!==ref || !/^aws-\d+-ap-northeast-1\.pooler\.supabase\.com$/.test(host)
     || env.CV_STAGING_DB_PASSWORD || env.CV_STAGING_PUBLISHABLE_KEY || env.CV_STAGING_TURNSTILE_SITE_KEY
     || env.NODE_TLS_REJECT_UNAUTHORIZED==='0'
     || Object.keys(env).some(k=>/^(PG[A-Z_]|DATABASE_URL$|CV_ADMIN_KEY$|CV_ISOLATED_REF$|SUPABASE_)/i.test(k)&&env[k]))
    throw Error('Check staging configuration');
  return {host,port:5432,user:'postgres.'+ref,
    database:'postgres',ssl:{rejectUnauthorized:true,servername:host},connectionTimeoutMillis:12000,
    application_name:'cv-staging-setup'};
}

// These reviewed migrations use standalone BEGIN; COMMIT; pairs. Keep them
// inside the outer transaction, retaining the original local search path per block.
function body(name){
  const sql=read(name);
  const boundaries=sql.match(/^(?:begin|commit|rollback);$/gmi)||[];
  if(boundaries.join('')!=='begin;commit;'.repeat(name==='setup'?7:1))throw Error('Review migration boundaries');
  return sql.replace(/^begin;$/gm,"set local search_path=public,extensions,pg_catalog;").replace(/^commit;$/gm,'');
}
async function check(db){
  const {rows}=await db.query(read('staging_check'));
  if(rows.length!==1 || !Object.values(rows[0]).every(x=>x===true)){
    const failures=Object.entries(rows[0]||{}).filter(([,v])=>v!==true).map(([k])=>k);
    throw Error('Staging checks failed: '+failures.join(', '));
  }
}
async function install(db,{dry=false,lab=false}={}){
  await db.query('begin');
  try{
    await db.query(`set local lock_timeout='5s';set local statement_timeout='90s';
      select pg_advisory_xact_lock(hashtextextended('cv_staging.init',0));
      do $$ begin
        if current_user<>'postgres' or current_database()<>'postgres'
         or exists(select from auth.users)
         or exists(select from storage.buckets)
         or exists(select from pg_namespace where nspname in ('cv_guard','cv_ops','cv_test'))
         or exists(select from pg_class c where relnamespace='public'::regnamespace and relkind in ('r','p','v','m','S','f'))
         or exists(select from pg_proc where pronamespace='public'::regnamespace and left(proname,3)='cv_')
         or exists(select from pg_publication_tables where pubname='supabase_realtime')
         or not exists(select from pg_publication where pubname='supabase_realtime' and not puballtables)
        then raise exception 'dedicated empty staging required'; end if;
      end $$;`);
    if(!lab)await db.query('create extension if not exists pg_cron');
    await db.query(`do $$ begin if exists(select from cron.job where jobname like 'cv-%')
      then raise exception 'existing jobs';end if;end $$;`);
    for(const name of migrations){
      if(name==='erasure_realtime')
        await db.query('update cv_ops.erasure_gate set project_ref=$1 where singleton and project_ref is null',[ref]);
      let sql=body(name);
      if(lab)sql=sql.replace('create extension if not exists pg_cron;','');
      await db.query(sql);
    }
    await check(db);
    await db.query(dry?'rollback':'commit');
  }catch(e){await db.query('rollback').catch(()=>{});throw e;}
}
// No shell arguments, env, temporary files or readline history for the password.
async function password(){
  const {stdin,stderr}=process;
  if(!stdin.isTTY || !stderr.isTTY)throw Error('Interactive terminal required');
  const {createInterface}=require('node:readline');
  const {Writable}=require('node:stream');
  const sink=new Writable({write(_chunk,_enc,done){done();}});
  const input=createInterface({input:stdin,output:sink,terminal:true,historySize:0});
  try{
    stderr.write('Staging DB password (hidden): ');
    return await new Promise((resolve,reject)=>{
      input.once('SIGINT',()=>input.close());
      input.once('close',()=>reject(Error('Cancelled')));
      input.question('',value=>value?resolve(value):reject(Error('Cancelled')));
    });
  }finally{input.close();stderr.write('\n');}
}
async function main(){
  const [mode,confirmation]=process.argv.slice(2);
  if(!['plan','install','check'].includes(mode)||process.argv.length!==(mode==='install'?5:3)||(mode==='install'&&confirmation!==ref))
    throw Error('Choose plan, install with exact ref, or check');
  const {Client}=require('pg');
  const target=connection(process.env);
  console.log('CUP-VISION-Staging',ref,target.host,mode);
  const db=new Client({...target,password:await password()});
  db.on('error',()=>{process.exitCode=1;console.error('Session lost. Run check before retrying.');});
  try{
    await db.connect();
    if(mode==='check'){
      await db.query('begin read only');
      await check(db);
      await db.query('commit');
    }else await install(db,{dry:mode==='plan'});
    console.log('PASS',ref,mode,mode==='plan'?'ROLLED BACK':'staging permissions verified');
  }finally{await db.end().catch(()=>{});}
}
if(require.main===module)main().catch(e=>{
  const reason=/^(Staging checks failed: [a-z_, ]*|Interactive terminal required|Cancelled|Check staging configuration|Choose plan, install with exact ref, or check|dedicated empty staging required|existing jobs)$/.test(e.message)?e.message:'Check TLS, project, database privileges and migration prerequisites';
  console.error('STOP',reason,/^[0-9A-Z]{5}$/.test(e.code)?e.code:'');
  process.exitCode=1;
});
module.exports={ref,connection,body,install,check};
