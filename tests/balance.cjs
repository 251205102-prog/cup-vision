const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');

test('upgrade preserves legacy runs and verifies both online finishes per match',async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
  const value = async (sql,args=[]) => (await db.query('select '+sql+' as v',args)).rows[0].v;
  const login = id=>db.exec("reset role; set test.uid='"+id+"'; set role authenticated;");
  const setup = fs.readFileSync('supabase_setup.sql','utf8');
  const upgrade = fs.readFileSync('supabase_balance_skins.sql','utf8');
  const boundary = setup.indexOf(upgrade);
  assert.ok(boundary>0);
  await db.exec(`create publication supabase_realtime;
    create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;`);
  await db.exec(setup.slice(0,boundary).replace(/^create extension if not exists pg_cron;|^select cron.schedule.*;$/gm,''));
  const [a,b,c] = (await db.query('insert into auth.users select gen_random_uuid() from generate_series(1,3) returning id')).rows.map(r=>r.id);
  await db.exec('insert into cup_vision_profiles(user_id) select id from auth.users');
  const run = await value('gen_random_uuid()');
  // A is midway through an old run. B has an invalid equipped value without a grant.
  await db.query(`insert into cv_tower(player,best_stage,best_streak,unlocked,equipped,run,question,stage)
    values ($1,16,15,array['DEFAULT','GOLD'],'GOLD',$3,10,10),
           ($2,0,0,array['DEFAULT'],'PRISM',null,1,1)`,[a,b,run]);
  await db.exec(upgrade);
  await db.exec(upgrade);
  await login(a);
  const legacy = await value('cv_tower_board()');
  assert.equal(legacy.scores[0].stage,16);
  assert.equal((await value('cv_tower_current_board()')).participants,0);
  const oldPlan = await value("cv_tower_play($1,10,'open')",[run]);
  assert.deepEqual([oldPlan.count,oldPlan.duration,oldPlan.moves.length],[3,695,9]);
  await value("cv_tower_play(gen_random_uuid(),1,'start')");
  assert.equal((await value('cv_tower_current_board()')).scores[0].stage,1);
  assert.deepEqual(await value('cv_tower_board()'),legacy);
  const inventory = await value('cv_collection()');
  assert.deepEqual([inventory.best,inventory.record,inventory.equipped],[16,15,'GOLD']);
  await assert.rejects(value("cv_collection('PRISM')"),/skin_locked/);
  await assert.rejects(value('cv_verified_finish($1)',[b]),/permission denied/);
  await assert.rejects(db.exec("update cv_tower set equipped='PRISM'"),/permission denied/);

  await db.exec('reset role');
  const [{id}] = (await db.query(`insert into cup_vision_matches
    (player_a,player_b,rating_a_before,rating_b_before,match_secret,seen_a,seen_b)
    values ($1,$2,1000,1000,gen_random_uuid()::text,now(),now()) returning id`,[a,b])).rows;
  const ranked = ()=>value('cv_connection_state($1)',[id]);
  const finishes = ({mySkin,peerSkin})=>[mySkin,peerSkin];
  await login(a);
  assert.deepEqual(finishes(await ranked()),['GOLD','DEFAULT']);
  await value("cv_collection('DEFAULT')");
  await login(b);
  assert.deepEqual(finishes(await ranked()),['DEFAULT','GOLD']);
  await login(c);
  await assert.rejects(ranked());
  await login(a);
  assert.deepEqual(finishes(await ranked()),['GOLD','DEFAULT']);

  await value("cv_collection('GOLD')");
  const room = await value('gen_random_uuid()');
  const friend = peer=>value('cv_friend_connection($1,$2)',[room,peer]);
  assert.equal((await friend(b)).status,'waiting');
  await value("cv_collection('DEFAULT')");
  await login(c);
  assert.equal((await friend(a)).peerSkin,undefined);
  await login(b);
  assert.deepEqual(finishes(await friend(a)),['DEFAULT','GOLD']);
  await login(a);
  assert.deepEqual(finishes(await friend(b)),['GOLD','DEFAULT']);
});
