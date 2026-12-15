'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {PGlite}=require('@electric-sql/pglite');
const {capture}=require('../tools/cv12-db-window.cjs');
const {evaluate}=require('../tools/cv12-evidence.cjs');
const from='2026-01-04T01:00:00Z',until='2026-01-04T01:11:00Z';
const observed='2026-01-04T01:05:00Z',clock=()=>Date.parse(observed);
const A='00000000-0000-4000-8000-000000000001',B='00000000-0000-4000-8000-000000000002',C='00000000-0000-4000-8000-000000000003';
const scope=kind=>({mode:'synthetic',project:'local',run:'LAB-AA123456',sha:'a'.repeat(40),from,until,kind,seats:[A,B]});
async function setup() {
  const db=new PGlite();
  await db.exec(`
   create table cup_vision_profiles(user_id uuid, rating int);
   create table cv_friend_finishes(game uuid, player uuid, opponent uuid, finished timestamptz);
   create table cv_chat_messages(sender uuid,recipient uuid, sent timestamptz,seen boolean,body text);
   create table cup_vision_matches(id uuid, player_a uuid,player_b uuid,completed_at timestamptz,status text,confirmed_round int,
     rating_a_before int,rating_b_before int,rating_a_after int,rating_b_after int,score_a int,score_b int,delta_a int,delta_b int,
     grace_a interval,grace_b interval,forfeit_loser_id uuid);
   create table cv_round_receipts(match_id uuid);
   insert into cup_vision_profiles values ('${A}',1000),('${B}',1000),('${C}',1000);
  `);
  return db;
}
test('DB snapshot correlates friend and read receipt and never returns identifiers/content', async()=>{
  const db=await setup();
  try {
    const s=scope('friend');
    const before=await capture(db,s,'before',null,()=>Date.parse('2026-01-04T01:03:00Z'));
    await db.exec(`
      insert into cv_friend_finishes values ('${C}','${A}','${B}','2026-01-04T01:04:00Z'),('${C}','${B}','${A}','2026-01-04T01:04:01Z');
      insert into cv_chat_messages values ('${A}','${B}','2026-01-04T01:04:02Z',true,'fake-private-fixture'),
       ('${C}','${B}','2026-01-04T01:04:03Z',false,'not-the-pair');
    `);
    const out=await capture(db,s,'after',before,clock);
    assert.equal(out.finishes,2); assert.equal(out.chatSent,1); assert.equal(out.chatSeen,1);
    assert.doesNotMatch(JSON.stringify(out),/fake-private-fixture|00000000-0000/);
    const ui={at:observed,run:s.run,mode:s.mode,sha:s.sha,completed:true,chatArrivedWithoutReload:true,chatRead:true};
    const {seats,...envelope}=s; assert.equal(evaluate({...envelope,schema:1,db:out,ui}).status,'PASS');
    await assert.rejects(capture(db,{...s,seats:[A,C]},'after',before,clock),/baseline/);
    await assert.rejects(capture(db,s,'after',{...before},clock),/baseline/);
  } finally { await db.close(); }
});
test('rank read-only aggregate retains database seat order, fails ambiguous matches',async()=>{
  const db=await setup();
  try {
    const s=scope('reconnect');
    await db.exec(`
      insert into cup_vision_matches values ('${C}','${B}','${A}','2026-01-04T01:04:00Z','completed',4,1000,1016,1024,992,580,240,24,-24,'0 seconds','15 seconds',null);
      insert into cv_round_receipts select '${C}' from generate_series(1,8);
    `);
    const out=await capture(db,s,'after',null,clock);
    assert.deepEqual(out.score,[580,240]); assert.deepEqual(out.graceConsumed,[true,false]); assert.equal(out.receipts,8);
    const ui={at:observed,run:s.run,mode:s.mode,sha:s.sha,completed:true,score:[240,580],paused:1,resumed:1};
    const {seats,...envelope}=s; assert.equal(evaluate({...envelope,schema:1,db:out,ui}).status,'PASS');
    await db.exec("insert into cup_vision_matches select * from cup_vision_matches");
    assert.equal((await capture(db,s,'after',null,clock)).matches,2);
  } finally { await db.close(); }
});
test('host or repeat identity is rejected before any query',async()=>{
  const db={query(){throw Error('query attempted');}};
  await assert.rejects(capture(db,{...scope('normal'),project:'ogoisztrzwhmkqdzoczg'},'after',null,clock),/scope/);
  await assert.rejects(capture(db,{...scope('normal'),seats:[A,A]},'after',null,clock),/scope/);
  await assert.rejects(capture(db,scope('normal'),'after',null,clock),/local_client_required/);
});
test('rank formula matches pinned PostgreSQL functions on representative limits and scores',async()=>{
  const fs=require('node:fs');
  const {normalDelta}=require('../tools/cv12-evidence.cjs');
  const db=new PGlite();
  try {
    for (const [filename,name] of [['supabase_setup.sql','cv_calc_elo_delta'],['supabase_rank_balance.sql','cv_match_delta']]) {
      const source=fs.readFileSync(require('node:path').join(__dirname,'..',filename),'utf8');
      const start=source.indexOf('create or replace function public.'+name+'(');
      const stop=source.indexOf('$$;',source.indexOf('$$',start)+2);
      assert.ok(start>=0 && stop>start);
      await db.exec(source.slice(start,stop+3));
    }
    const {rows}=await db.query(`
      select a,b,x,y,public.cv_match_delta(a,b,case when x=y then 0.5 when x>y then 1 else 0 end,abs(x-y)) delta
      from unnest(array[100,101,699,999,1000,1016,2501,3999,4000]) a
      cross join unnest(array[100,101,699,999,1000,1016,2501,3999,4000]) b
      cross join (values (0,0),(1,0),(0,1),(10,100),(200,100),(240,580),(1200,200)) score(x,y)`);
    assert.equal(rows.length,567);
    for (const {a,b,x,y,delta} of rows) assert.equal(normalDelta([a,b],[x,y])[0]||0,delta);
  } finally {await db.close();}
});
