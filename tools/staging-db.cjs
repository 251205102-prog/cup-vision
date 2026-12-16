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
async function install(db,{dry=false,lab=false,stage=()=>{}}={}){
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
      stage(name);
      if(name==='erasure_realtime')
        await db.query('update cv_ops.erasure_gate set project_ref=$1 where singleton and project_ref is null',[ref]);
      let sql=body(name);
      if(lab)sql=sql.replace('create extension if not exists pg_cron;','');
      await db.query(sql);
    }
    stage('verify');
    await check(db);
    stage('finish');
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
// Never print a driver message, stack, connection options, SQL, or arbitrary error code.
let phase='config';
function diagnostic(error,at){
  const code=error?.code;
  if(error.message==='Cancelled')return 'CANCELLED 入力を取り消しました。';
  if(error.message==='Interactive terminal required')return 'CONFIG Interactive terminal required';
  if(error.message==='Choose plan, install with exact ref, or check')return 'CONFIG Choose plan, install with exact ref, or check';
  if(error.message==='dedicated empty staging required'||error.message==='existing jobs')
    return 'STATE 既存の構成を検出しました。初期化せず check を実行してください。';
  if(['ENOTFOUND','EAI_AGAIN','ENODATA'].includes(code))return 'DNS 東京の Session pooler の Host と名前解決を確認してください。';
  if(['ETIMEDOUT','ECONNREFUSED','ECONNRESET','EHOSTUNREACH','ENETUNREACH','EPIPE'].includes(code)
    ||error.message==='timeout expired')return 'TCP ポート5432と回線を確認し、切断後は check で状態を確認してください。';
  if(['SELF_SIGNED_CERT_IN_CHAIN','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
     'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','ERR_TLS_CERT_ALTNAME_INVALID'].includes(code)
     || /^ERR_(TLS|SSL)_/.test(code) || error.message==='The server does not support SSL connections')
    return 'TLS 公式CA、NODE_EXTRA_CA_CERTS、ホスト名、端末時刻を確認してください。検証は解除しないでください。';
  if(['28P01','28000'].includes(code)||/password authentication failed/i.test(error.message))
    return 'AUTH ステージングの DB パスワードと Session pooler のユーザーを確認してください。';
  if(code==='42501')return 'DB_PERMISSION ロールと対象オブジェクトの権限を確認してください。一括付与しないでください。';
  if(at==='verify'){
    const cols=['schemas','rls','table_acl','service_acl','rpc_acl','chat','realtime','guard','jobs','safe_default'];
    const failed=cols.filter(k=>error.message?.startsWith('Staging checks failed: ')&&error.message.slice('Staging checks failed: '.length).split(', ').includes(k));
    return 'VERIFY 権限検査に失敗しました。supabase_staging_check.sql を確認してください。 '+failed.join(', ');
  }
  if(at==='config')return 'CONFIG Check staging configuration. Ref、Host、依存関係と環境変数の混在を確認してください。';
  if(at==='connect')return 'CONNECT 接続を確立できません。Pooler とプロジェクトの稼働を確認してください。';
  if(at==='finish')return 'SQL 実行結果が不明です。再適用せず check してください。';
  return 'SQL 実行失敗 '+(migrations.includes(at)?'supabase_'+at+'.sql':'初期確認');
}

async function main(){
  const [mode,confirmation]=process.argv.slice(2);
  if(!['plan','install','check'].includes(mode)||process.argv.length!==(mode==='install'?4:3)||(mode==='install'&&confirmation!==ref))
    throw Error('Choose plan, install with exact ref, or check');
  const target=connection(process.env);
  console.log('CUP-VISION-Staging',ref,target.host,mode);
  const input=await password();
  const {Client}=require('pg');
  const db=new Client({...target,password:input});
  db.on('error',()=>{process.exitCode=1;console.error('Session lost. Run check before retrying.');});
  try{
    phase='connect';
    await db.connect();
    phase='sql';
    if(mode==='check'){
      await db.query('begin read only');
      phase='verify';
      await check(db);
      await db.query('commit');
    }else await install(db,{dry:mode==='plan',stage:name=>{phase=name;}});
    console.log('PASS',ref,mode,mode==='plan'?'ROLLED BACK':'staging permissions verified');
  }finally{await db.end().catch(()=>{});}
}
if(require.main===module)main().catch(e=>{
  console.error('STOP',diagnostic(e,phase));
  process.exitCode=1;
});
module.exports={ref,connection,body,install,check,diagnostic};
