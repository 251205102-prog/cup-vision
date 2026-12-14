const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture,sql,admin,developer,other,id}=require('./ops-fixture.js');
const {install,claims}=require('./deletion-fixture.js');

test('deletion requests are owner bound, cancellable, audited and inert for matches',async t=>{
  const db=await fixture();
  t.after(()=>db.close());
  const exec=q=>db.exec(q);
  const as=(uid,q,args=[],session=uid,guard=false)=>db.transaction(async tx=>{
    if(uid)await tx.exec(`set local test.uid='${uid}'; ${session?claims(session):''} set local role authenticated`);
    else await tx.exec('set local role anon');
    if(guard)await tx.exec('select public.cv_data_guard()');
    return (await tx.query('select ('+q+') as result',args)).rows[0].result;
  });
  const request=(u,a='status',ref=null)=>as(u,'cv_deletion_request($1,$2)',[a,ref]);
  const list=(u,filter='')=>as(u,'cv_ops_deletions(0,$1)',[filter]);
  const review=(u,ref,revision,state)=>as(u,'cv_ops_deletion_review($1,$2,$3)',[ref,revision,state]);
  const deny=promise=>assert.rejects(promise,{code:'42501'});
  await exec(`insert into cup_vision_matches(player_a,player_b,match_secret,status,rating_a_before,
    rating_b_before,rating_a_after,rating_b_after,completed_at,score_a,score_b,winner_id)
    values('${developer}','${other}','fixture-only','completed',1000,1000,1016,984,now(),520,300,'${developer}');`);
  const records=async()=>Promise.all(['cup_vision_profiles','cup_vision_matches','cv_chat_messages','cv_chat_reports',
    'cv_guard.signals','cv_test.developers'].map(async table=>(await db.query('select * from '+table+' order by 1')).rows));
  // Demonstrate both FK hazards only in a rolled-back, synthetic database.
  await assert.rejects(exec(`delete from auth.users where id='${developer}'`),{code:'23503'});
  await assert.rejects(db.transaction(async tx=>{
    await tx.exec(`insert into cup_vision_matches(player_a,player_b,match_secret,status,rating_a_before,rating_b_before)
      values('${id(40)}','${id(41)}','fixture-only','completed',1000,1000);
      delete from auth.users where id='${id(40)}'`);
    assert.equal((await tx.query('select count(*) n from cup_vision_matches where player_b=$1',[id(41)])).rows[0].n,0);
    throw Error('simulation_rollback');
  }),/simulation_rollback/);
  const before=await records();
  const history=()=>as(other,"select jsonb_agg(x) from cv_history_filtered(0,'') x");
  const initial=await history();
  assert.equal(initial[0].after_rating,984);
  await install(db);
  for(const name of ['deletion_requests','deletion_guard','deletion_check'])await exec(sql(name));
  await deny(request(null,'submit'));
  await deny(as(developer,'select count(*) from cv_ops.deletion_requests'));
  await deny(as(admin,'select count(*) from cv_ops.deletion_requests'));
  await deny(as(developer,"cv_deletion_request('submit')",[],other));
  await deny(as(developer,"cv_deletion_request('submit')",[],null));
  await assert.rejects(as(developer,"cv_deletion_request('submit',p_player=>$1)",[other]),{code:'42883'});
  await assert.rejects(request(developer,'submit',other),/stale_request/);
  assert.equal((await request(developer)).state,'none');
  const first=await request(developer,'submit');
  assert.equal(first.state,'pending');
  await assert.rejects(request(developer,'submit'),/stale_request/);
  await assert.rejects(request(developer,'submit',first.id),/already_pending/);
  assert.equal((await request(other)).state,'none');
  await assert.rejects(request(other,'cancel',first.id),/stale_request/);
  for(const u of [null,developer,other]){
    await deny(list(u)); await deny(review(u,first.id,0,'checking'));
  }
  const queue=(await list(admin,'open')).data.rows;
  assert.equal(queue.length,1);assert.equal(queue[0].player,developer);
  await assert.rejects(review(admin,first.id,0,'deleted'),/invalid_review/);
  assert.equal((await review(admin,first.id,0,'checking')).result,'ok');
  assert.equal((await review(admin,first.id,0,'held')).result,'conflict');
  assert.equal((await request(developer)).state,'checking');
  assert.equal((await request(developer,'cancel',first.id)).state,'cancelled');
  assert.equal((await review(admin,first.id,1,'held')).result,'conflict');
  assert.equal((await list(admin,'open')).data.rows.length,0);
  const second=await request(developer,'submit',first.id);
  assert.notEqual(first.id,second.id);
  await assert.rejects(request(developer,'cancel',first.id),/stale_request/);
  assert.equal((await review(admin,second.id,0,'held')).result,'ok');
  assert.equal((await review(admin,second.id,1,'withdrawn')).result,'ok');
  assert.equal((await request(developer)).state,'withdrawn');
  assert.equal((await db.query("select count(*) n from cv_ops.audit where action='deletion_submit'")).rows[0].n,2);
  assert.deepEqual(await records(),before);
  assert.deepEqual(await history(),initial);
  await exec(`update auth.users set deleted_at=now() where id='${admin}'`);
  await deny(list(admin));await deny(review(admin,second.id,2,'checking'));
  await exec(`update auth.users set deleted_at=null where id='${admin}'`);
  await exec(`delete from cv_ops.admins where player='${admin}'`);
  await deny(list(admin));await deny(review(admin,second.id,2,'checking'));

  // Simulate the pre-request hook with valid sessions and after logout/expiry.
  await as(null,'cv_data_guard()');
  assert.ok(await as(null,"select count(*) from cv_leaderboard('rating')",[],null,true));
  await as(other,'cv_inbox()',[],other,true);
  assert.equal(await as(other,'select count(*) from cv_chat_messages'),2);
  await exec(`update auth.sessions set not_after=now()-interval '1 minute' where user_id='${other}'`);
  await deny(request(other));await deny(as(other,'cv_inbox()',[],other,true));
  assert.equal(await as(other,'select count(*) from cv_chat_messages'),0);
  // Only an unrelated disposable user with no shared history is removed in the local fixture.
  const disposable=id(82);
  await request(disposable,'submit');
  await exec(`delete from auth.users where id='${disposable}'`);
  await deny(request(disposable,'submit'));
  await deny(as(disposable,'cv_ensure_profile(null)',[],disposable,true));
  assert.equal((await db.query('select count(*) n from cv_ops.deletion_requests where player=$1',[disposable])).rows[0].n,0);
  for(let i=0;i<15;i++)await request(id(10));
  await assert.rejects(request(id(10)),{code:'PT429'});
  const policyCount=async()=>Number((await db.query("select count(*) n from pg_policies where tablename='cv_chat_messages'")).rows[0].n);
  const guarded=await policyCount();
  await exec(sql('deletion_guard_rollback'));
  assert.equal(await policyCount(),guarded-1);
  assert.equal((await request(developer)).id,second.id);
  await deny(request(disposable));
  await exec(sql('deletion_guard'));
  assert.equal(await policyCount(),guarded);
  await exec("alter role authenticator set pgrst.db_pre_request='public.another_hook'");
  await assert.rejects(exec(sql('deletion_guard')),/Existing pre-request hook/);
  await exec('rollback');
  await assert.rejects(exec(sql('deletion_guard_rollback')),/Not the CUP VISION guard/);
});
