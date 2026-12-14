// Isolated schema regression. The Auth conversion is simulated, not a live OAuth test.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture,developer,other,id}=require('./ops-fixture.js');
test('Google identity conversion keeps the same UUID, scores, conversation and grants',async t=>{
  const db=await fixture();
  t.after(()=>db.close());
  await db.exec(`alter table auth.users add column is_anonymous boolean default true;
    insert into cv_ops.admins(player) values('${developer}');
    update cup_vision_profiles set rating=1468,wins=19,losses=7,draws=2,current_streak=4,best_streak=8
      where user_id='${developer}';
    insert into cup_vision_matches(player_a,player_b,match_secret,status,rating_a_before,rating_b_before,
      completed_at,score_a,score_b,winner_id) values
      ('${developer}','${other}','local-only','completed',1450,1450,now(),960,580,'${developer}');
    insert into cv_tower(player,v5_stage,unlocked,equipped)
      values('${developer}',16,array['DEFAULT','CARBON','FROST','GOLD'],'GOLD');
    insert into cv_daily_players(day,player,run,attempts,ranked_hits,ranked_ms)
      values((now() at time zone 'Asia/Tokyo')::date,'${developer}',gen_random_uuid(),2,9,3600);`);
  const login=uid=>db.exec("reset role;set test.uid='"+uid+"';set role authenticated");
  const snapshot=async()=>{
    const {rows}=await db.query(`select cv_ensure_profile(null) as profile,cv_collection(null) as tower,
      cv_daily_board(null)->'mine' as daily,cv_inbox() as inbox,cv_test_status()->'developer' as developer,
      cv_ops_read('signals',jsonb_build_object('player',auth.uid()))#>'{data,totals}' as signals,
      cv_ops_read('reports',jsonb_build_object('player',auth.uid()))#>'{data,rows}' as reports,
      (select jsonb_agg(h) from cv_history_filtered(0,'') h) history`);
    return rows[0];
  };
  await login(developer);
  const before=await snapshot();
  assert.equal(before.profile.rating,1468);assert.equal(before.profile.display_name,'はるか');
  assert.equal(before.history[0].my_score,960);assert.equal(before.daily,1);
  assert.equal(before.tower.equipped,'GOLD');assert.equal(before.tower.best,16);
  assert.equal(before.developer,true);assert.equal(before.reports.length,1);
  assert.equal(before.signals.frequent_pair,3);assert.match(JSON.stringify(before.inbox),/ミナト/);
  await db.exec(`reset role;update auth.users set is_anonymous=false where id in ('${developer}','${id(5)}')`);
  await login(developer);assert.deepEqual(await snapshot(),before);
  await login(id(5));
  await assert.rejects(db.query("select cv_ops_read('overview')"),{code:'42501'});
  const {rows}=await db.query("select cv_test_status()->'developer' developer,cv_collection(null)->>'equipped' skin");
  assert.deepEqual(rows,[{developer:false,skin:'DEFAULT'}]);
});
