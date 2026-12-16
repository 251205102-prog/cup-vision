// Disposable, synthetic stack. No host mounts, project configuration, CLI keys or published LAN ports.
'use strict';
const {execFileSync}=require('node:child_process');
const {randomBytes,createHmac,createHash}=require('node:crypto');
const {Client}=require('pg');
const fs=require('node:fs'),path=require('node:path');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const images={
 db:'postgres:17-alpine@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67',auth:'ghcr.io/supabase/gotrue:v2.199.0@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f',
 rest:'ghcr.io/supabase/postgrest:v16.7@sha256:0afce71736e4864fddcfe3c77b8cea5861e62252dba3639dc449ebfea6c643b4',rt:'ghcr.io/supabase/realtime:v2.34.47@sha256:4d2460cb6eb081b7cfec0e6b0af57f547497f60cf897621555303992d299f6e8'
};
const docker=(args,env={})=>execFileSync('docker',args,{env:{...process.env,...env},encoding:'utf8',
 stdio:['ignore','pipe','pipe'],timeout:300000}).trim();
async function waitFor(probe){
 for(let i=0;i<100;i++){
   try{if(await probe())return;}catch{}
   await sleep(500);
 }
 throw Error('service timeout');
}
const sql=n=>fs.readFileSync(path.resolve(__dirname,'../supabase_'+n+'.sql'),'utf8');
// The stock image lacks the logical decoding plug-in used by Realtime.
function installDecoder(id){
 const source=execFileSync(process.platform==='win32'?'curl.exe':'curl',[
   '-q','--fail','--silent','--max-time','45',
   'https://raw.githubusercontent.com/eulerto/wal2json/wal2json_2_6/wal2json.c'
 ]);
 if(createHash('sha256').update(source).digest('hex')!=='6f8c375379e629d82c618e6150583a50144dde1417c64e9d1c20e873cf9e8e32')
   throw Error('decoder integrity');
 const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cv-wal-'));
 try{
   const file=path.join(folder,'wal2json.c');
   fs.writeFileSync(file,source);
   const lib=docker(['exec',id,'pg_config','--pkglibdir']);
   if(!lib.startsWith('/usr/local/'))throw Error('decoder path');
   if(process.platform==='linux'&&process.arch==='x64'){
     const headers=path.join(folder,'postgresql');
     docker(['cp',id+':/usr/local/include/postgresql',headers]);
     const binary=path.join(folder,'wal2json.so');
     execFileSync('gcc',['-shared','-fPIC','-I'+headers+'/server','-I'+headers+'/internal',
       '-nostdlib','-o',binary,file],{stdio:'pipe'});
     fs.chmodSync(binary,0o644);
     docker(['cp',binary,id+':'+lib+'/wal2json.so']);
     docker(['exec','-u','root',id,'chmod','755',lib+'/wal2json.so']);
   }else{
     docker(['cp',file,id+':/tmp/wal2json.c']);
     docker(['exec','-u','root',id,'sh','-ec',
       'apk add --no-cache gcc musl-dev && gcc -shared -fPIC -I$(pg_config --includedir-server) -o $(pg_config --pkglibdir)/wal2json.so /tmp/wal2json.c']);
   }
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
}
async function stack(test,initialize){
 const network='cv20-'+randomBytes(6).toString('hex'),containers=[],clients=[];
 const password=randomBytes(24).toString('hex'),secret=randomBytes(40).toString('hex');
 const local='127.0.0.1';
 const jwt=role=>{
   const part=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
   const content=part({alg:'HS256',typ:'JWT'})+'.'+part({role,exp:Math.floor(Date.now()/1000)+3600});
   return content+'.'+createHmac('sha256',secret).update(content).digest('base64url');
 };
 function start(name,port,env,command=[]){
   const image=images[name==='other'?'auth':name];
   console.log('Starting',name);
   const args=['run','--rm','-d','--name',network+'-'+name,'--network',network,'--network-alias',name,
     '--publish',local+'::'+port,'--log-driver','none',...Object.keys(env).flatMap(k=>['--env',k])];
   if(name==='db')args.push('--tmpfs','/var/lib/postgresql/data:rw');
   const id=docker([...args,image,...command],env);
   containers.push(id);
   const endpoint=docker(['port',id,String(port)]);
   if(!/^127\.0\.0\.1:\d+$/.test(endpoint))throw Error('not loopback');
   return Number(endpoint.split(':')[1]);
 }
 if(process.env.DOCKER_HOST||!(/^(unix:\/\/|npipe:\/\/)/.test(docker(['context','inspect','--format','{{.Endpoints.docker.Host}}']))))
   throw Error('Use a local Docker context');
 docker(['network','create',network]);
 try{
   const port=start('db',5432,{POSTGRES_PASSWORD:password},['postgres','-c','wal_level=logical','-c','output_plugin_libraries=wal2json,pgoutput']);
   const connect=async(database='postgres')=>{
     const client=new Client({host:local,port,user:'postgres',database,password,ssl:false,connectionTimeoutMillis:4000});
     await client.connect();clients.push(client);return client;
   };
   let db;
   await waitFor(async()=>!!(db=await connect()));
   installDecoder(containers[0]);
   await db.query("select * from pg_create_logical_replication_slot('cv_probe','wal2json',true)");
   await db.query("select pg_drop_replication_slot('cv_probe')");
   await db.query(`create extension if not exists "uuid-ossp";create schema auth;create schema _realtime;create schema realtime;
     create role anon;create role authenticated;create role service_role bypassrls;
     create role authenticator noinherit login password '${password}';
     grant anon,authenticated,service_role to authenticator;
     create role supabase_auth_admin login password '${password}';
     alter schema auth owner to supabase_auth_admin;
     alter role supabase_auth_admin set search_path=auth,public;grant create on database postgres to supabase_auth_admin;
     grant usage on schema auth to anon,authenticated,service_role;
     create publication supabase_realtime;
     create schema storage;create table storage.buckets(id text);create table storage.objects(owner uuid,owner_id text,metadata jsonb);
     create schema cron;
     create table cron.job(jobid bigint generated always as identity,jobname text,schedule text,command text,
       username name default current_user,database name default current_database(),active boolean default true);
     create table cron.job_run_details(runid integer,jobid bigint,username name default current_user,start_time timestamptz,status text,end_time timestamptz);
     create function cron.schedule(text,text,text) returns bigint language sql as $$
       insert into cron.job(jobname,schedule,command) values ($1,$2,$3) returning jobid $$;`);
   const uri=user=>'postgres://'+user+':'+password+'@db:5432/postgres?sslmode=disable';
   const authOptions={
     GOTRUE_API_HOST:'0.0.0.0',GOTRUE_API_PORT:'9999',API_EXTERNAL_URL:'http://127.0.0.1:9999',
     GOTRUE_SITE_URL:'http://127.0.0.1',GOTRUE_DB_DRIVER:'postgres',GOTRUE_DB_DATABASE_URL:uri('supabase_auth_admin'),
     GOTRUE_JWT_SECRET:secret,GOTRUE_JWT_AUD:'authenticated',GOTRUE_JWT_ADMIN_ROLES:'service_role',
     GOTRUE_JWT_DEFAULT_GROUP_NAME:'authenticated',GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED:'true',
     GOTRUE_MFA_TOTP_ENROLL_ENABLED:'true',GOTRUE_MFA_TOTP_VERIFY_ENABLED:'true',GOTRUE_MFA_MAX_ENROLLED_FACTORS:'5',
     GOTRUE_EXTERNAL_EMAIL_ENABLED:'true',GOTRUE_MAILER_AUTOCONFIRM:'true'
   };
   const auth='http://'+local+':'+start('auth',9999,authOptions);
   await db.query('create database other');
   const otherDb=await connect('other');
   await otherDb.query('create schema auth authorization supabase_auth_admin;grant create on database other to supabase_auth_admin');
   const other='http://'+local+':'+start('other',9999,{...authOptions,
     GOTRUE_DB_DATABASE_URL:uri('supabase_auth_admin').replace('/postgres?','/other?')});
   const ok=async url=>(await fetch(url,{redirect:'error',signal:AbortSignal.timeout(1500)})).ok;
   await waitFor(()=>ok(auth+'/health'));
   await waitFor(()=>ok(other+'/health'));
   if(initialize)await initialize(db);
   else for(const f of ['setup','test_tools','security','cron_retention','integrity','integrity_enforce','integrity_maintenance',
     'operations','operations_maintenance','deletion_requests','deletion_guard','erasure','admin_mfa','admin_mfa']){
     await db.query(sql(f).replace('create extension if not exists pg_cron;',''));
   }
   const rest='http://'+local+':'+start('rest',3000,{
     PGRST_DB_URI:uri('authenticator'),PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret,PGRST_DB_SCHEMAS:'public'
   });
   await waitFor(()=>ok(rest+'/'));
   const rt='http://'+local+':'+start('rt',4000,{
     PORT:'4000',DB_HOST:'db',DB_PORT:'5432',DB_USER:'postgres',DB_PASSWORD:password,DB_NAME:'postgres',
     DB_AFTER_CONNECT_QUERY:'SET search_path TO _realtime',DB_ENC_KEY:'supabaserealtime',
     API_JWT_SECRET:secret,SECRET_KEY_BASE:randomBytes(64).toString('hex'),METRICS_JWT_SECRET:secret,
     ERL_AFLAGS:'-proto_dist inet_tcp +S 2:2',APP_NAME:'realtime',SEED_SELF_HOST:'true',RUN_JANITOR:'true',
     RLIMIT_NOFILE:'10000',CLUSTER_STRATEGIES:'',RELEASE_COOKIE:randomBytes(24).toString('hex')
   });
   await waitFor(async()=> (await fetch(rt+'/api/tenants/realtime-dev/health',{headers:{Authorization:'Bearer '+jwt('service_role')}})).ok);
   console.log('Ready PostgreSQL / Auth / PostgREST / Realtime');
   await test({db,connect,auth,other,rest,rt,admin:jwt('service_role'),anon:jwt('anon')});
 }finally{
   await Promise.allSettled(clients.map(c=>c.end()));
   for(const id of containers.reverse())try{docker(['stop','-t','2',id]);}catch{console.error('Check cleanup',network);}
   try{docker(['network','rm',network]);}catch{console.error('Check network',network);}
 }
}
module.exports={stack,images};
