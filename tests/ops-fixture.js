const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');
const sql=n=>fs.readFileSync('supabase_'+n+'.sql','utf8');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [admin,developer,other]=[1,2,3].map(id);
async function fixture() {
  const db=new PGlite();
  await db.exec(`create publication supabase_realtime;create role anon;create role authenticated;
    create schema auth;create table auth.users(id uuid primary key,created_at timestamptz default now());
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;
    grant usage on schema auth to anon,authenticated;
    create schema cron;
    create table cron.job(jobid bigint generated always as identity,jobname text,schedule text,command text,
      username name default current_user,database name default current_database(),active boolean default true);
    create table cron.job_run_details(runid integer,jobid bigint,username name default current_user,
      start_time timestamptz,status text,end_time timestamptz);
    create function cron.schedule(text,text,text) returns bigint language sql as $$
      insert into cron.job(jobname,schedule,command) values ($1,$2,$3) returning jobid $$;
    select cron.schedule('cv-expire-connections','5 seconds','select public.cv_expire_connections()');`);
  await db.exec(sql('setup').replace(/^create extension if not exists pg_cron;|^select cron.schedule.*;$/gm,''));
  for(const file of ['test_tools','security','cron_retention','integrity','integrity_enforce','integrity_maintenance'])
    await db.exec(sql(file));
  await db.exec(`insert into auth.users(id,created_at) select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
      now()-(i%27)*interval '1 day' from generate_series(1,82) i;
    insert into cup_vision_profiles(user_id,display_name,rating,wins) select id,'Player '||right(id::text,3),1000+row_number() over(),1 from auth.users;
    update cup_vision_profiles set display_name='はるか' where user_id='${developer}';
    update cup_vision_profiles set display_name='ミナト' where user_id='${other}';
    insert into cv_test.developers values('${developer}');
    insert into cv_chat_messages(sender,recipient,body) values
      ('${developer}','${other}','<img src=x onerror=alert(1)>'),
      ('${developer}','${other}','private-unreported');
    insert into cv_chat_reports values ('${other}',1,now());
    insert into cv_guard.signals(actor,reason,hour_utc,outcome,occurrences) values
      ('${developer}','frequent_pair',now(),'review',3),('${other}','rapid_rp',now(),'review',1);
    insert into cron.job_run_details(runid,jobid,start_time,status,end_time)
      select i,id,now()-i*interval '1 minute','succeeded',now()-i*interval '1 minute'+interval '1 second'
      from generate_series(1,20) i cross join generate_series(1,3) id;`);
  await db.exec(sql('operations_check'));
  for(const file of ['operations','operations_maintenance'])await db.exec(sql(file));
  await db.query('insert into cv_ops.admins(player) values($1)',[admin]);
  return db;
}
module.exports={fixture,sql,admin,developer,other,id};
