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
  const sql=fs.readFileSync('supabase_balance_skins.sql','utf8');
  assert.ok(fs.readFileSync('supabase_setup.sql','utf8').endsWith(sql));
  await db.exec(sql);
  const [a,b] = await query('select id,gen_random_uuid() run from auth.users');
  const login = u=>db.exec("set test.uid='"+u.id+"'; set role authenticated");
  const play = async (q,action,pick=null,run=a.run)=>
    (await query('select cv_tower_play($1,$2,$3,$4) r',[run,q,action,pick]))[0].r;
  const equip = async (skin=null)=>(await query('select cv_collection($1) r',[skin]))[0].r;
  const board = async ()=>(await query('select cv_tower_current_board() r'))[0].r;
  async function advance(ms=150) {
    await db.exec('reset role');
    await query("update cv_tower set ready_at=clock_timestamp()-$1*interval '1 millisecond' where player=$2",[ms,a.id]);
    await login(a);
  }
  await login(a);
  await assert.rejects(query('select * from cv_tower'),/permission denied/);
  await assert.rejects(query('update cv_tower set stage=31'),/permission denied/);
  await assert.rejects(equip('PRISM'),/skin_locked/);
  assert.equal((await equip()).equipped,'DEFAULT');
  const first=await play(1,'start');
  assert.deepEqual(await play(1,'start'),first);
  await assert.rejects(play(1,'answer',0),/too_early/);
  await assert.rejects(play(2,'open'),/invalid_question/);
  await login(b);
  await assert.rejects(play(1,'open'),/invalid_run/);
  await play(1,'start',null,b.run);
  await login(a);
  for(let q=1;q<=40;q++){
    const p=await play(q,'open');
    assert.equal(p.solution,undefined);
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
    await query('update cv_tower set season_stage=41,season_lives=$1,season_ms=(select season_ms from cv_tower where player=$2)+$3 where player=$4',[lives,a.id,extra,b.id]);
    await login(b);
    assert.equal((await board()).mine,rank);
    assert.equal((await board()).scores[0].player,undefined);
  }
});
