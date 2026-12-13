const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const sql=name=>fs.readFileSync('supabase_'+name+'.sql','utf8');

test('launch ACLs, budgets, game RPCs and isolated retention',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const run=q=>db.exec(q);
  const rows=async (q,params=[])=>(await db.query(q,params)).rows;
  const value=async (q,params)=>Object.values((await rows('select '+q,params))[0])[0];
  const login=id=>run("reset role;set test.uid='"+id+"';set role authenticated");
  await run(`create publication supabase_realtime; create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;
    grant usage on schema auth to anon,authenticated;`);
  await run(sql('setup').replace(/^create extension if not exists pg_cron;|^select cron.schedule.*;$/gm,''));
  const [a,b,c]=(await rows('insert into auth.users select gen_random_uuid() from generate_series(1,3) returning id')).map(r=>r.id);
  await run(`grant all on public.cv_tower to anon; grant update(rating) on cup_vision_profiles to authenticated;
    grant execute on function cv_expire_connections() to public;
    create policy extra on public.cv_chat_messages for select using(true);`);
  const before=(await run(sql('security_check'))).at(-2).rows;
  await run(sql('security'));
  await run(sql('security'));
  await run(sql('integrity'));
  assert.deepEqual((await run(sql('security_check'))).at(-2).rows,before);
  assert.equal(await value(`count(*) from pg_tables where schemaname='public' and rowsecurity`),12);
  assert.equal(await value(`count(*) from pg_proc where pronamespace='public'::regnamespace
    and left(proname,3)='cv_' and has_function_privilege('anon',oid,'execute')`),1);
  await run('set role anon');
  await rows("select * from cv_leaderboard('rating')");
  for(const q of ['select * from cv_tower','select cv_ensure_profile()','select cv_issue_ticket()',
    'select cv_inbox()','select * from cv_chat_messages','select cv_expire_connections()'])
    await assert.rejects(run(q),/permission denied/);
  await login(a);
  for(const q of ['select * from cup_vision_matches','select * from cup_vision_profiles',
    'update cup_vision_profiles set rating=1000','update cv_tower set stage=1',
    'select cv_expire_connections()','select cv_guard.cv_issue_ticket()',
    'select cv_recent_peers(null)','select cv_verified_finish(null)','select * from cv_daily_patterns'])
    await assert.rejects(run(q),/permission denied/);
  for(const id of [a,b,c]){
    await login(id);
    assert.equal((await value('cv_ensure_profile()')).rating,1000);
  }
  await login(b);
  const ticket=await value('cv_issue_ticket()');
  await login(a);
  const match=(await value("cv_start_ranked_match($1,'offline-test',$2)",[b,ticket])).match_id;
  assert.ok(match);
  await run('select cv_tower_v5_board() from generate_series(1,60)');
  await assert.rejects(run("select * from cv_leaderboard('wins')"),{code:'PT429'});
  await assert.rejects(run('select cv_daily_board()'),{code:'PT429'});
  assert.equal((await value('cv_connection_state($1)',[match])).status,'active');
  await login(c);
  await assert.rejects(value('cv_connection_state($1)',[match]),/unauthorized/);
  await login(a);
  await value("cv_forfeit_active_match($1,'offline-test')",[match]);
  await value("cv_forfeit_active_match($1,'offline-test')",[match]);
  assert.equal((await value('cv_ensure_profile()')).rating,952);
  await login(b);
  assert.equal((await value('cv_ensure_profile()')).rating,1016);
  assert.equal((await rows("select * from cv_leaderboard('rating')")).length,2);
  await value("cv_chat_send($1,'hello')",[a]);
  await assert.rejects(value("cv_chat_send($1,'too soon')",[a]),/rate_limit/);
  await login(c);
  assert.equal((await rows('select * from cv_chat_messages')).length,0);
  assert.equal((await rows("select * from cv_history_filtered(0,'')")).length,0);
  await login(a);
  assert.equal((await rows('select * from cv_chat_messages')).length,1);
  assert.equal((await value('cv_inbox()'))[0].unread,1);
  await run("reset role;update cv_guard.budgets set minute=0 where bucket='ticket'");
  await login(b);
  await run('select cv_issue_ticket() from generate_series(1,30)');
  await assert.rejects(run('select cv_issue_ticket()'),{code:'PT429'});
  await login(c);
  await value('cv_issue_ticket()');
  await assert.rejects(value("cv_collection('GOLD')"),/skin_locked/);
  assert.equal((await value("cv_collection('DEFAULT')")).equipped,'DEFAULT');
  await value("cv_tower_play(gen_random_uuid(),1,'start_v5')");
  await value("cv_daily_start(gen_random_uuid(),(now() at time zone 'Asia/Tokyo')::date)");
  await run('reset role');
  // Existing friend rooms have an independent path even when the new-room cap is reached.
  await login(a);
  const room=await value('gen_random_uuid()');
  await value('cv_friend_connection($1,$2)',[room,b]);
  await rows('select cv_friend_connection(gen_random_uuid(),$1) from generate_series(1,29)',[b]);
  await assert.rejects(value('cv_friend_connection(gen_random_uuid(),$1)',[b]),{code:'PT429'});
  await value('cv_friend_connection($1,$2)',[room,b]);
  await run('reset role');
  // The original 5-second job can still settle one timeout exactly once and void simultaneous loss.
  async function staleMatch(both){
    await login(c);
    const ready=await value('cv_issue_ticket()');
    await login(b);
    const id=(await value("cv_rank_open($1,$2,$3)",[c,both?'expired-test':'timeout-test',ready])).match_id;
    assert.ok(id);
    await run('reset role');
    await rows(`update cup_vision_matches set seen_a=now()-interval '25 seconds',
      seen_b=case when $2 then now()-interval '25 seconds' else now() end where id=$1`,[id,both]);
    await run('select cv_expire_connections();select cv_expire_connections()');
  }
  await staleMatch(false);
  await staleMatch(true);
  assert.equal(await value("status from cup_vision_matches where match_secret='expired-test'"),'expired');
  assert.deepEqual((await rows("select status,delta_a,delta_b from cup_vision_matches where match_secret='timeout-test'"))[0],
    {status:'forfeited',delta_a:-48,delta_b:16});
  await run("update cv_guard.budgets set minute=minute-1");
  await login(a);
  await value('cv_daily_board()');
  await run('reset role');
  // No pg_cron worker in PGlite. Model only the scheduler contract and log schema.
  await run(`create schema cron;
    create table cron.job(jobid bigint generated always as identity,jobname text,schedule text,command text,
      username name default current_user,database name default current_database(),active boolean default true);
    create table cron.job_run_details(runid integer,jobid bigint,username name default current_user,
      start_time timestamptz,status text,end_time timestamptz);
    create function cron.schedule(text,text,text) returns bigint language sql as $$
      insert into cron.job(jobname,schedule,command) values ($1,$2,$3) returning jobid $$;
    select cron.schedule('cv-expire-connections','5 seconds','select public.cv_expire_connections()');
    insert into cron.job_run_details(runid,jobid,status,end_time) values
      (1,1,'succeeded',now()-interval '8 days'),(2,1,'failed',now()-interval '7 days'),
      (3,1,'succeeded',now()-interval '6 days'),(4,1,'running',null),(5,2,'succeeded',now()-interval '10 days');`);
  const original=await rows('select * from cron.job');
  await run(sql('cron_check'));
  await run(sql('cron_retention'));
  await run(sql('cron_retention'));
  assert.deepEqual(await rows('select * from cron.job where jobid=1'),original);
  assert.equal(await value('count(*) from cron.job'),2);
  assert.equal(await value('count(*) from cron.job_run_details'),5);
  assert.equal(await value('cv_guard.prune_connection_logs()'),2);
  assert.equal(await value('cv_guard.prune_connection_logs()'),0);
  assert.deepEqual(await value('array_agg(runid order by runid) from cron.job_run_details'),[3,4,5]);
  await run(sql('cron_check'));
  await run(sql('integrity_maintenance'));
  await run(sql('integrity_maintenance'));
  assert.equal(await value('count(*) from cron.job'),3);
  await run(sql('integrity_review'));
  await run(`insert into cv_guard.signals(actor,reason,outcome,hour_utc,last_seen) values
      (gen_random_uuid(),'expired','review',now(),now()-interval '31 days'),
      (gen_random_uuid(),'recent','review',now(),now());
    insert into cv_guard.attempts(player,mode,request,created_at)
      select id,'daily',gen_random_uuid(),now()-interval '8 days' from auth.users;
    select cv_guard.prune_integrity()`);
  assert.equal(await value("count(*) from cv_guard.signals where reason='expired'"),0);
  assert.equal(await value("count(*) from cv_guard.signals where reason='recent'"),1);
  assert.equal(await value('count(*) from cv_guard.attempts'),0);
  assert.equal(await value('count(*) from cv_chat_messages'),1);
  await login(a);
  await assert.rejects(run('select cv_guard.prune_connection_logs()'),/permission denied/);
});
