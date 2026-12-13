const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:uuid}=require('node:crypto');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const sql=n=>fs.readFileSync('supabase_'+n+'.sql','utf8');

test('incremental integrity rollout, authenticated evidence, attempts and review',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const run=q=>db.exec(q);
  const value=async(q,...args)=>Object.values((await db.query('select '+q,args)).rows[0])[0];
  const login=id=>run("reset role;set test.uid='"+id+"';set role authenticated");
  const owner=()=>run('reset role');
  await run(`create publication supabase_realtime; create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;
    grant usage on schema auth to anon,authenticated;`);
  await run(sql('setup').replace(/^create extension if not exists pg_cron;|^select cron.schedule.*;$/gm,''));
  await run(sql('security'));
  const [a,b,c]=(await db.query('insert into auth.users select gen_random_uuid() from generate_series(1,3) returning id')).rows.map(r=>r.id);
  await run('insert into cup_vision_profiles(user_id) select id from auth.users');
  const today=await value("(now() at time zone 'Asia/Tokyo')::date::text");
  const secret='local-secret';
  async function start(legacy=false){
    await login(b); const ticket=await value('cv_issue_ticket()');
    await login(a);
    return value((legacy?'cv_start_ranked_match':'cv_rank_open')+'($1,$2,$3)',b,secret,ticket);
  }
  const legacy=await start(true);
  const oldTower=uuid();
  await value("cv_tower_play($1,1,'start_v5')",oldTower);
  await owner();
  const before=(await run(sql('integrity_check'))).at(-2).rows;
  await run(sql('integrity'));
  await run(sql('integrity'));
  assert.deepEqual((await run(sql('integrity_check'))).at(-2).rows,before);
  await run('set role anon');
  await assert.rejects(run('select cv_rank_open(null,null,null)'),/permission denied/);
  await login(a);
  await assert.rejects(run('select * from cv_guard.signals'),/permission denied/);
  await assert.rejects(run('update cv_guard.integrity_mode set enforce=false'),/permission denied/);
  await assert.rejects(run("select cv_guard.cv_daily_start(null,null)"),/permission denied/);
  await value("cv_round_score($1,1,100,0)",legacy.match_id);
  await value("cv_forfeit_active_match($1,$2)",legacy.match_id,secret);
  await owner();
  await run(sql('integrity_enforce'));
  await run(sql('integrity'));
  assert.equal((await start(true)).reason,'update_required');
  await value("cv_tower_play($1,1,'open')",oldTower);
  await assert.rejects(value("cv_tower_play($1,1,'start')",uuid()),/update_required/);
  const match=await start();
  let id=match.match_id;
  assert.ok(id);
  const final=(x,y)=>value('cv_submit_ranked_result($1,$2,$3,$4,false)',id,secret,x,y);
  assert.equal((await final(400,0)).reason,'waiting');
  assert.equal(await value('cv_rank_identity($1,$2,$3,true,$4)',id,secret,b,match.first_a),true);
  assert.equal(await value('cv_rank_identity($1,$2,$3,true,$4)',id,secret,c,match.first_a),false);
  await assert.rejects(value('cv_round_score($1,1,100,0)',id),/round_evidence_required/);
  const relay=packet=>value('cv_recovery_exchange($1,$2,$3)',id,secret,packet);
  const ping={t:'LINK',game:id,probe:1,echo:0,ack:0,paused:false,offline:false};
  const packet={request:false,ping,actions:[],frame:null};
  assert.equal((await relay(packet)).status,'active');
  await assert.rejects(relay({...packet,actions:[{t:'FRAME',game:uuid(),round:1}]}),/invalid_recovery_action/);
  await assert.rejects(relay({...packet,actions:Array(33).fill({})}),/invalid_recovery_packet/);
  await login(c);
  await assert.rejects(relay(packet),/unauthorized/);
  await assert.rejects(final(400,0),/unauthorized/);
  const plan={cups:5,timer:2,mix:15,answer:0,dark:1,flash:true,images:true};
  const win={pick:0,ms:450,dark:1,flash:true,images:2};
  const lost={...win,pick:-1,ms:1300};
  function proof(r,who,mixing,outcome,config=plan){
    return value('cv_rank_round($1,$2,$3,$4,$5,$6,$7)',id,secret,who===a?b:a,r,mixing,config,outcome);
  }
  await assert.rejects(proof(1,c,true,null),/unauthorized/);
  await owner();
  await run("update cup_vision_matches set created_at=now()-interval '20 seconds' where status='active'");
  const mixer=match.first_a?a:b;
  await login(mixer);
  assert.equal((await proof(1,mixer,false,null)).reason,'round_context');
  assert.equal((await proof(3,mixer,true,null)).retry,true);
  for (const bad of [{...plan,mix:16},{...plan,answer:5},{...plan,cups:null},{...plan,timer:3}])
    assert.equal((await proof(1,mixer,true,null,bad)).reason,'invalid_round');
  for (const bad of [{...win,ms:1301},{...win,dark:2},{...win,images:3},{...win,pick:-1},{...win,points:500}])
    assert.equal((await proof(1,mixer,true,bad)).reason,'invalid_round');
  for(let r=1;r<=4;r++){
    const shuffler=(match.first_a===(r%2===1))?a:b;
    const outcome=shuffler===b?win:lost;
    const viewer=shuffler===a?b:a;
    await login(viewer);
    assert.equal((await proof(r,viewer,false,null,{positions:[[100,200],[200,200],[300,200],[400,200],[500,200]],origin:[100,200]})).accepted,true);
    await login(shuffler);
    assert.equal((await proof(r,shuffler,true,null)).accepted,true);
    assert.equal((await proof(r,shuffler,true,null,{...plan,answer:1})).reason,'plan_changed');
    for(const side of [b,a]){
      await login(side);
      const send=pick=>proof(r,side,side===shuffler,pick);
      assert.equal((await send(outcome)).accepted,true);
      assert.equal((await send(outcome)).accepted,true);
      assert.equal((await send({...outcome,pick:2})).reason,'round_changed');
    }
  }
  assert.equal((await final(1700,0)).reason,'score_mismatch');
  assert.equal((await final(1800,0)).reason,'waiting');
  await login(b);
  const result=await final(0,1800);
  assert.ok(result.settled && result.delta<0 && result.delta>=-48);
  assert.equal((await final(0,1800)).already_settled,true);
  await login(a);
  assert.equal((await final(1800,0)).delta,-result.delta);
  assert.equal((await value('cv_ensure_profile()')).wins,1);
  const dispute=await start();
  id=dispute.match_id;
  await owner();
  await run("update cup_vision_matches set created_at=now()-interval '20 seconds' where status='active'");
  const host=dispute.first_a?a:b,guest=host===a?b:a;
  await login(host); await proof(1,host,true,null); await proof(1,host,true,win);
  await login(guest);
  assert.equal((await proof(1,guest,false,lost)).reason,'round_disputed');
  assert.equal((await final(400,0)).reason,'expired');
  await owner();
  assert.equal(await value("count(*) from cv_guard.signals where reason='round_disputed'"),2);
  assert.equal(await value("max(occurrences)::int from cv_guard.signals where reason='invalid_round'"),9);

  // Isolated fixture for the review thresholds. No profile updates by the observer.
  const ratings=()=>value('jsonb_object_agg(user_id,rating) from cup_vision_profiles');
  const snapshot=await ratings();
  for(let n=0;n<6;n++){
    const key=await value('gen_random_uuid()');
    await db.query(`insert into cup_vision_matches(id,player_a,player_b,match_secret,rating_a_before,rating_b_before)
      values($1,$2,$3,'test-only',1000,1000)`,[key,c,b]);
    await db.query(`update cup_vision_matches set status=$2,winner_id=player_a,
      forfeit_loser_id=case when $2='forfeited' then player_b end,completed_at=now(),
      delta_a=$3,delta_b=-48 where id=$1`,[key,n<3?'forfeited':'completed',n<3?16:32]);
  }
  assert.deepEqual(await ratings(),snapshot);
  assert.equal(await value("count(*) from cv_guard.signals where reason='frequent_pair'"),2);
  assert.equal(await value("actor from cv_guard.signals where reason='rapid_rp'"),c);
  assert.equal(await value("actor from cv_guard.signals where reason='repeated_exit'"),b);

  const challenge=(mode,run,q,op,pick=null,token=null,day=mode==='daily'?today:null)=>
    value('cv_challenge($1,$2,$3,$4,$5,$6,$7)',mode,run,q,op,pick,token,day);
  const tower=uuid(), daily=uuid();
  await login(c);
  await assert.rejects(challenge('daily',daily,1,'start',null,null,'2001-01-01'),/invalid_request/);
  for(const mode of ['tower','daily']){
    const isDaily=mode==='daily',ref=isDaily?daily:tower;
    const play=(q,op,...args)=>challenge(mode,ref,q,op,...args);
    const started=await play(1,'start');
    assert.deepEqual(await play(1,'start'),started);
    assert.equal((await play(3,'open')).rejected,true);
    if(isDaily) await assert.rejects(value("cv_daily_step($1,1,'open',null)",ref),/update_required/);
    else await assert.rejects(value("cv_tower_play($1,1,'open')",ref),/update_required/);
    const count=isDaily?10:5;
    for(let q=1;q<=count;q++){
      const question=q===1&&!isDaily?started:await play(q,'open');
      assert.equal(question.solution,undefined);
      assert.ok(question.nonce);
      assert.equal((await play(q,'answer',0,uuid())).rejected,true);
      assert.equal((await play(q,'answer',0,question.nonce)).reason,mode+'_no_finish');
      await assert.rejects(play(q,'finish',null,question.nonce),/too_early/);
      await owner();
      let solution;
      if(isDaily){
        solution=await value('solution from cv_daily_patterns where question=$1',q);
        await run(`update cv_daily_players p set started=clock_timestamp()-(1300+jsonb_array_length(d.moves)*d.step_ms+25)*interval '1 millisecond'
          from cv_daily_patterns d where p.day=d.day and d.question=p.answered+1`);
      }else{
        solution=await value('solution from cv_tower where player=$1',c);
        await run("update cv_tower set ready_at=clock_timestamp()-interval '25 milliseconds' where v5_run");
      }
      await login(c);
      assert.equal((await play(q,'finish',null,question.nonce)).length,2);
      const answer=await play(q,'answer',solution,question.nonce);
      assert.equal(answer.correct,true);
      assert.deepEqual(await play(q,'answer',solution,question.nonce),answer);
      assert.equal((await play(q,'answer',-1,question.nonce)).rejected,true);
      if(!isDaily) assert.deepEqual([answer.lives,answer.stage],[3,q+1]);
    }
    if(isDaily){
      assert.equal((await challenge('daily',uuid(),1,'start')).attempt,2);
      assert.equal((await play(1,'start')).rejected,true);
      await owner();
      assert.equal(await value('ranked_hits from cv_daily_players where player=$1',c),10);
    }else{
      assert.equal((await value("cv_collection('CARBON')")).equipped,'CARBON');
      await assert.rejects(value("cv_collection('FROST')"),/skin_locked/);
    }
  }
  await owner();
  assert.equal(await value("count(*) from cv_guard.signals where reason='tower_fast_streak'"),1);
  await db.query("update cv_guard.budgets set hits=180,minute=floor(extract(epoch from now())/60)+1 where player=$1 and bucket='challenge_step'",[c]);
  await login(c);
  await assert.rejects(challenge('tower',tower,6,'open'),{code:'PT429'});
  assert.equal((await value('cv_collection(null)')).equipped,'CARBON');
});
