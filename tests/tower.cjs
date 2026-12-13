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
  await db.exec(fs.readFileSync('supabase_tower_iris.sql','utf8'));
  await db.exec(fs.readFileSync('supabase_tunnel.sql','utf8'));
  const sql=fs.readFileSync('supabase_tower_v5.sql','utf8');
  assert.ok(fs.readFileSync('supabase_setup.sql','utf8').endsWith(sql));
  const [a,b] = await query('select id,gen_random_uuid() run from auth.users');
  const login = u=>db.exec("set test.uid='"+u.id+"'; set role authenticated");
  const play = async (q,action,pick=null,run=a.run)=>
    (await query('select cv_tower_play($1,$2,$3,$4) r',[run,q,action,pick]))[0].r;
  const equip = async (skin=null)=>(await query('select cv_collection($1) r',[skin]))[0].r;
  const board = async ()=>(await query('select cv_tower_v5_board() r'))[0].r;
  async function advance(ms=150) {
    await db.exec('reset role');
    await query("update cv_tower set ready_at=clock_timestamp()-$1*interval '1 millisecond' where player=$2",[ms,a.id]);
    await login(a);
  }
  // Migrate a previous iris run in progress, then start a separate v5 run.
  await query(`insert into cv_tower(player,current_run,run,stage,question,season_stage,season_lives,best_stage,iris_run,iris_stage,iris_lives,tunnel_stage,tunnel_lives)
    values ($1,true,gen_random_uuid(),16,16,16,3,17,true,18,3,19,2)`,[a.id]);
  const [{run:oldRun}]=await query('select run from cv_tower');
  await db.exec(sql);
  await login(a);
  const previous=async ()=>(await query('select cv_tower_iris_board() r'))[0].r;
  const oldBoard=await previous();
  await assert.rejects(play(16,'start_tunnel',null,oldRun),/invalid_division/);
  assert.equal(oldBoard.scores[0].stage,18);
  assert.equal((await play(16,'open',null,oldRun)).hazard,'iris');
  assert.equal((await board()).participants,0);
  await assert.rejects(query('select * from cv_tower'),/permission denied/);
  await assert.rejects(query('update cv_tower set stage=31'),/permission denied/);
  await assert.rejects(equip('PRISM'),/skin_locked/);
  assert.equal((await equip()).equipped,'DEFAULT');
  const first=await play(1,'start_v5');
  assert.deepEqual(await play(1,'start_v5'),first);
  await assert.rejects(play(1,'start'),/invalid_division/);
  await assert.rejects(play(1,'start_iris'),/invalid_division/);
  assert.equal((await equip()).best,19);
  assert.equal((await board()).scores[0].stage,1);
  await assert.rejects(play(1,'answer',0),/too_early/);
  await assert.rejects(play(2,'open'),/invalid_question/);
  await login(b);
  await assert.rejects(play(1,'open'),/invalid_run/);
  await play(1,'start_v5',null,b.run);
  await login(a);
  for(let q=1;q<=40;q++){
    const p=await play(q,'open');
    assert.equal(p.solution,undefined);
    assert.equal(p.hazard,q>15?'tunnel':q>10?'image':'');
    assert.equal(p.extraImage,q>20);
    assert.equal(p.boss,q%5===0);
    assert.equal(p.count,q<8?3:q<16?4:5);
    const count=kind=>p.moves.filter(m=>m[3]===kind).length;
    if(q<=5) assert.ok(p.duration>=660 && p.moves.length<=8);
    if(q>=6) assert.ok(count('rotate')>=1 && p.moves.some(m=>m[2]));
    if(q>=11) assert.ok(count('double')>=2 && p.moves.length>=14);
    if(q>=16) assert.ok(count('cascade')>=1 && p.pace>14);
    if(q>=31) assert.ok(p.duration<=350 && p.moves.length>=24);
    if(q%5===0 && q>=16) assert.ok(count('cascade')>=2 && p.pace===22);
    const slots=Array.from({length:p.count},(_,k)=>({x:100*k,y:268}));
    let slot=p.start;
    let ms=0;
    p.moves.forEach((move,i)=>{
      const cups=structuredClone(slots);
      motion.path(slots,move,i)(cups,1);
      slot=Math.round(cups[slot].x/100);
      assert.ok(motion.duration(p,i)>=310);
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
  assert.equal((await query('select cv_tower_tunnel_board() r'))[0].r.scores[0].stage,19);
  assert.equal((await query('select cv_tower_current_board() r'))[0].r.scores[0].stage,16);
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
    await query('update cv_tower set v5_stage=41,v5_lives=$1,v5_ms=(select v5_ms from cv_tower where player=$2)+$3 where player=$4',[lives,a.id,extra,b.id]);
    await login(b);
    assert.equal((await board()).mine,rank);
    assert.equal((await board()).scores[0].player,undefined);
  }
});

test('tunnel vision closes, holds and opens once, with a bounded aperture',()=>{
  const tunnel = require('node:vm').runInNewContext(fs.readFileSync('tunnel.js','utf8')+'\nTunnelVision');
  const {duration} = tunnel;
  assert.equal(duration,1200);
  assert.deepEqual(tunnel.frames(),tunnel.frames(16));
  let previous = Infinity;
  for (const stage of [16,20,30,40,41,5000]) {
    const frames = tunnel.frames(stage);
    assert.deepEqual(Array.from(frames,f=>f.offset*duration),[0,150,550,1200]);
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

test('legacy blackout recordings leave room for a following flash',()=>{
  const tunnel = require('node:vm').runInNewContext(fs.readFileSync('tunnel.js','utf8')+'\nTunnelVision');
  const old = {kind:'blackout',tick:2,durMs:350};
  assert.equal(tunnel.replayDuration(old,[old],50),1200);
  assert.equal(tunnel.replayDuration(old,[old,{tick:9,kind:'flash'}],50),350);
  assert.equal(tunnel.replayDuration(old,[old,{tick:12,kind:'distract'}],50),1200);
});

test('reopening a match restores only the remaining tunnel on each screen',()=>{
  const tunnel = require('node:vm').runInNewContext(fs.readFileSync('tunnel.js','utf8')+'\nTunnelVision');
  function layer() {
    const classes = new Set();
    return {
      classes,
      classList:{
        toggle:(name,on)=>on ? classes.add(name) : classes.delete(name),
        add:name=>classes.add(name),
        remove:(...names)=>names.forEach(name=>classes.delete(name))
      },
      animate(frames,{duration}) {
        return this.animation = {duration,currentTime:0,cancel(){this.cancelled=true;}};
      }
    };
  }
  const mirror=layer(), stage=layer();
  tunnel.play(mirror,true,{elapsed:420});
  tunnel.play(stage,false,{elapsed:420});
  assert.equal(mirror.animation.duration-mirror.animation.currentTime,780);
  assert.equal(mirror.classes.has('soft'),true);
  assert.equal(stage.classes.has('soft'),false);
  const old=stage.animation;
  tunnel.play(stage,false,{elapsed:670});
  assert.equal(old.cancelled,true);
  old.onfinish();
  assert.equal(stage.classes.has('active'),true);
  tunnel.clear(mirror);
  assert.equal(mirror.classes.size,0);
  assert.equal(stage.animation.currentTime,670);
  stage.animation.onfinish();
  assert.equal(stage.classes.size,0);
  tunnel.play(stage,true,{elapsed:1200});
  assert.equal(stage.classes.size,0);
});

test('complete blackout restores independently of tunnel timing, then clears',()=>{
  const vision = require('node:vm').runInNewContext(fs.readFileSync('tunnel.js','utf8')+'\nTunnelVision');
  const css=new Set();
  const layer={classList:{remove:(...keys)=>keys.forEach(k=>css.delete(k)),add:k=>css.add(k),
    toggle:(k,on)=>on?css.add(k):css.delete(k)},animate:(frames,options)=>layer.anim={frames,...options,cancel(){}}};
  const deadlines=[];
  const schedule=(end,delay)=>deadlines.push({end,delay});
  vision.play(layer,true,{full:true,elapsed:100},schedule);
  assert.equal(deadlines[0].delay,250);
  assert.ok(css.has('full-dark') && css.has('soft'));
  assert.equal(layer.anim.duration-layer.anim.currentTime,250);
  assert.equal(layer.anim.frames[0].opacity,1);
  assert.equal(layer.anim.frames[0].easing,'step-end');
  assert.equal(layer.anim.frames[1].opacity,0);
  vision.play(layer,false,{},schedule);
  deadlines[0].end();
  assert.equal(css.has('active'),true);
  assert.equal(css.has('full-dark'),false);
  assert.equal(layer.anim.duration,1200);
  assert.equal(deadlines[1].delay,1200);
  deadlines[1].end();
  assert.equal(css.size,0);
});

test('darkness options share a single slot without changing flash or image settings',()=>{
  const vision = require('node:vm').runInNewContext(fs.readFileSync('tunnel.js','utf8')+'\nTunnelVision');
  const mode={blackoutOn:false,fullBlackout:false,flashOn:true,distractOn:true};
  for (const [full,expected] of [[false,1200],[true,350],[true,0],[true,350],[false,1200],[false,0]]) {
    vision.toggle(mode,full);
    assert.equal(mode.blackoutOn ? vision.time(mode) : 0,expected);
    assert.ok(mode.flashOn && mode.distractOn);
  }
});
