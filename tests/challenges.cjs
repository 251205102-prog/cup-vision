// Run from the repository root. All database state lives in memory.
const {PGlite} = require('@electric-sql/pglite');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const {test} = require('node:test');

const source = name => readFileSync(name, 'utf8');

test('rank boundaries and CPU plans', () => {
  const ranks = runInNewContext(source('ranks.js') + '\nVisionRanks');
  const cpu = runInNewContext(source('cpu.js') + '\nCupCPU');
  const limits = [100, 800, 1000, 1200, 1400, 1600, 1800, 4001];
  for (let i = 0; i < limits.length - 1; i++) {
    assert.equal(ranks.index(limits[i]), i);
    assert.equal(ranks.index(limits[i+1]-1), i);
  }
  for (const level of [1, 4, 7, 9, 12, 50]) {
    const plan = cpu.plan(level);
    assert.equal(plan.count, level < 4 ? 3 : level < 9 ? 4 : 5);
    assert.ok(plan.start >= 0 && plan.start < plan.count);
    for (const [a,b,feint] of plan.moves) {
      assert.ok(a !== b && a >= 0 && b >= 0 && a < plan.count && b < plan.count);
      assert.equal(typeof feint, 'boolean');
    }
  }
  assert.ok(cpu.plan(1).duration > cpu.plan(9).duration);
  assert.ok(cpu.plan(11).extraImage);
  // The observation API needs only points. Reorder them before the final choice.
  const tracker = cpu.observer(1, {x:0,y:0});
  tracker.observe(500, [{x:10,y:0}, {x:500,y:0}]);
  assert.equal(tracker.choose([{x:500,y:0},{x:20,y:0}]), 1);
});

test('daily access, common shuffles, server scoring, retries and rankings', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql, args = []) => (await db.query(sql, args)).rows;
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as
      $$select current_setting('test.uid',true)::uuid$$;
    create table cup_vision_profiles(user_id uuid primary key, display_name text, rating integer);
    insert into auth.users select gen_random_uuid() from generate_series(1,3);
    insert into cup_vision_profiles select id,'プレイヤー',1290 from auth.users;
  `);
  const migration = source('supabase_daily.sql');
  assert.ok(source('supabase_setup.sql').includes(migration));
  await db.exec(migration);
  await db.exec(migration);
  const players = await query('select id,gen_random_uuid() run from auth.users');
  const board = async () => (await query('select cv_daily_board(null) b'))[0].b;
  const today = (await board()).today;
  assert.equal(today, new Date(Date.now()+9*3600000).toISOString().slice(0,10));
  const plans = [];
  for (const player of players) {
    const login = () => db.exec("set test.uid='" + player.id + "'; set role authenticated");
    const start = async (run, day = today) =>
      (await query('select cv_daily_start($1,$2) s',[run,day]))[0].s;
    const step = async (i, action, pick = null) =>
      (await query('select cv_daily_step($1,$2,$3,$4) s',[player.run,i,action,pick]))[0].s;
    // Move the server clock relative to this question without a real-time wait.
    async function advance(ms) {
      await db.exec('reset role');
      await query("update cv_daily_players set started=started-$1*interval '1 millisecond' where player=$2",[ms,player.id]);
      await login();
    }
    await login();
    await assert.rejects(query('select * from cv_daily_patterns'), /permission denied/);
    await assert.rejects(query('select * from cv_daily_players'), /permission denied/);
    await assert.rejects(query('select cv_daily_pattern(current_date,1)'), /permission denied/);
    await assert.rejects(start(player.run, '2000-01-01'), /invalid_day/);
    assert.equal((await start(player.run)).attempt, 1);
    assert.equal((await start(player.run)).attempt, 1);
    await assert.rejects(step(2,'open'), /invalid_question/);
    for (let i=1; i<=10; i++) {
      const plan = await step(i,'open');
      assert.equal(plan.solution, undefined);
      assert.equal(plan.moves.length, i+3);
      await assert.rejects(step(i,'finish'), /too_early/);
      await assert.rejects(step(i,'answer',0), /invalid_pick/);
      await advance(1300 + (i+1)*plan.duration);
      plan.moves.push(...await step(i,'finish'));
      if (player === players[0]) plans.push(plan);
      else assert.deepEqual(plan, plans[i-1]);
      await assert.rejects(step(i,'answer',0), /too_early/);
      const late = i === 1 && player === players[2];
      await advance(4*plan.duration + (late ? 3100 : 100));
      let slot = plan.start;
      for (const [a,b,feint] of plan.moves) {
        if (!feint) slot = slot === a ? b : slot === b ? a : slot;
      }
      const result = await step(i,'answer',slot);
      assert.equal(result.solution, slot);
      assert.equal(result.correct, !late);
      if (late) assert.equal(result.ms, 0);
      assert.deepEqual(await step(i,'answer',-1), result);
    }
    const ranked = await board();
    assert.ok(ranked.mine);
    assert.equal((await start(players.find(other => other !== player).run)).attempt, 2);
    assert.deepEqual((await board()).scores, ranked.scores);
    await assert.rejects(step(1,'open'), /invalid_run/);
  }
  await db.exec('reset role');
  await query('update cv_daily_players set ranked_ms=case when ranked_hits=10 then 1500 else 300 end');
  assert.deepEqual((await board()).scores.map(x => x.place), [1,1,3]);
  await query('update cv_daily_players set ranked_ms=1600 where player=$1',[players[0].id]);
  const result = await board();
  assert.deepEqual(result.scores.map(x => x.ms), [1500,1600,300]);
  assert.equal(result.participants, 3);
  assert.equal((await query('select min(rating) r from cup_vision_profiles'))[0].r,1290);
});
