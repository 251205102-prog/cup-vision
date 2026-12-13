const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');
const motion = require('node:vm').runInNewContext(fs.readFileSync('motion.js','utf8')+'\nCupMotion');

test('tower server progression, replay protection, ranking and collection',async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
  const query = async (sql,args=[]) => (await db.query(sql,args)).rows;
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;
    create table cup_vision_matches(id uuid,player_a uuid,player_b uuid);
    create table cv_friend_presence(game uuid,player uuid);
    create table cup_vision_profiles(user_id uuid primary key,display_name text,rating integer);
    insert into auth.users select gen_random_uuid() from generate_series(1,2);
    insert into cup_vision_profiles select id,'テスト',1300 from auth.users;`);
  await db.exec(fs.readFileSync('supabase_tower.sql','utf8'));
  await db.exec(fs.readFileSync('supabase_balance_skins.sql','utf8'));
  const sql=fs.readFileSync('supabase_tower_iris.sql','utf8');
  assert.ok(fs.readFileSync('supabase_setup.sql','utf8').endsWith(sql));
  const [a,b] = await query('select id,gen_random_uuid() run from auth.users');
  const login = u=>db.exec("set test.uid='"+u.id+"'; set role authenticated");
  const play = async (q,action,pick=null,run=a.run)=>
    (await query('select cv_tower_play($1,$2,$3,$4) r',[run,q,action,pick]))[0].r;
  const equip = async (skin=null)=>(await query('select cv_collection($1) r',[skin]))[0].r;
  const board = async ()=>(await query('select cv_tower_iris_board() r'))[0].r;
  async function advance(ms=150) {
    await db.exec('reset role');
    await query("update cv_tower set ready_at=clock_timestamp()-$1*interval '1 millisecond' where player=$2",[ms,a.id]);
    await login(a);
  }
  // Migrate a previous-season run in progress, then start a separate iris run.
  await query(`insert into cv_tower(player,current_run,run,stage,question,season_stage,season_lives,best_stage)
    values ($1,true,gen_random_uuid(),16,16,16,3,17)`,[a.id]);
  const [{run:oldRun}]=await query('select run from cv_tower');
  await db.exec(sql);
  await login(a);
  const previous=async ()=>(await query('select cv_tower_current_board() r'))[0].r;
  const oldBoard=await previous();
  assert.equal(oldBoard.scores[0].stage,16);
  assert.equal((await play(16,'open',null,oldRun)).hazard,'blackout');
  assert.equal((await board()).participants,0);
  await assert.rejects(query('select * from cv_tower'),/permission denied/);
  await assert.rejects(query('update cv_tower set stage=31'),/permission denied/);
  await assert.rejects(equip('PRISM'),/skin_locked/);
  assert.equal((await equip()).equipped,'DEFAULT');
  const first=await play(1,'start_iris');
  assert.deepEqual(await play(1,'start_iris'),first);
  await assert.rejects(play(1,'start'),/invalid_division/);
  assert.equal((await equip()).best,17);
  assert.equal((await board()).scores[0].stage,1);
  await assert.rejects(play(1,'answer',0),/too_early/);
  await assert.rejects(play(2,'open'),/invalid_question/);
  await login(b);
  await assert.rejects(play(1,'open'),/invalid_run/);
  await play(1,'start_iris',null,b.run);
  await login(a);
  for(let q=1;q<=40;q++){
    const p=await play(q,'open');
    assert.equal(p.solution,undefined);
    assert.equal(p.hazard,q>15?'iris':q>10?'image':'');
    assert.equal(p.extraImage,q>20);
    assert.equal(p.boss,q%5===0);
    assert.equal(p.count,q<8?3:q<16?4:5);
    const count=kind=>p.moves.filter(m=>m[3]===kind).length;
    if(q<=3) {
      assert.equal(p.duration,830-(q-1)*15);
      assert.equal(p.moves.length,4+Math.floor(q/3));
      assert.equal(count('swap'),p.moves.length);
    } else {
      assert.ok(count('rotate')>=1 && count('feint')>=1);
      assert.ok(p.duration>=385 && p.duration<=700);
      if(q>=10) assert.ok(count('double')>=2 && count('feint')>=2 && p.moves.length>=12);
      if(p.boss) assert.ok(count('rotate')>=2 && p.moves.length>=10);
    }
    const slots=Array.from({length:p.count},(_,k)=>({x:100*k,y:268}));
    let slot=p.start;
    let ms=0;
    p.moves.forEach((move,i)=>{
      const cups=structuredClone(slots);
      motion.path(slots,move,i)(cups,1);
      slot=Math.round(cups[slot].x/100);
      ms+=motion.duration(p,i);
    });
    assert.equal(ms,p.duration*p.moves.length);
    await advance();
    const result=await play(q,'answer',slot);
    assert.equal(result.stage,q+1);
    assert.equal(result.record,q);
    assert.deepEqual(await play(q,'answer',-1),result);
    if(result.reward) assert.equal((await equip(result.reward)).equipped,result.reward);
  }
  for(let q=41;q<=43;q++){
    const plan=await play(q,'open');
    await advance(q===41?3500:100);
    const result=await play(q,'answer',q===41?0:-1);
    assert.ok(result.timeout);
    assert.equal(result.lives,43-q);
    assert.equal(result.stage,41);
    assert.equal(result.streak,0);
    assert.equal(result.reward,null);
  }
  await assert.rejects(play(44,'open'),/invalid_question/);
  assert.equal((await board()).mine,1);
  assert.deepEqual(await previous(),oldBoard);
  assert.equal((await query('select cv_tower_board() r'))[0].r.scores[0].stage,17);
  await login(b);
  assert.equal((await board()).mine,2);
  await assert.rejects(equip('CARBON'),/skin_locked/);
  await db.exec('reset role');
  await db.exec(sql);
  assert.equal((await query('select min(rating) r from cup_vision_profiles'))[0].r,1300);
  await login(a);
  const c=await equip();
  assert.equal(c.equipped,'PRISM');
  assert.equal(c.skins.filter(s=>s.owned).length,6);
  assert.equal(c.best,41);
  // Only the test owner can seed exact ties.
  for (const [lives,extra,rank] of [[2,-100,2],[3,100,2],[3,0,1]]) {
    await db.exec('reset role');
    await query('update cv_tower set iris_stage=41,iris_lives=$1,iris_ms=(select iris_ms from cv_tower where player=$2)+$3 where player=$4',[lives,a.id,extra,b.id]);
    await login(b);
    assert.equal((await board()).mine,rank);
    assert.equal((await board()).scores[0].player,undefined);
  }
});

test('tower iris closes, holds and opens once, with a bounded aperture',()=>{
  const animation = require('node:vm').runInNewContext(fs.readFileSync('tower.js','utf8')+'\ntowerIrisAnimation');
  let previous = Infinity;
  for (const stage of [16,20,30,40,41,5000]) {
    const {duration,frames} = animation(stage);
    assert.deepEqual(Array.from(frames,f=>f.offset*duration),[0,150,350,800]);
    assert.deepEqual(Array.from(frames,f=>f.opacity),[0,1,1,0]);
    assert.equal(frames[0].transform,frames[3].transform);
    assert.equal(frames[1].transform,frames[2].transform);
    const scale = Number(frames[1].transform.match(/^scale\(([\d.]+)\)$/)[1]);
    assert.ok(scale>=1 && scale<=1.2);
    if (stage<=40) assert.ok(scale<previous);
    else assert.equal(scale,previous);
    previous=scale;
  }
});
