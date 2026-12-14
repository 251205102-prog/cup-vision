// Run after node build.cjs with Playwright, Chromium and @electric-sql/pglite.
// Only local files and an isolated DB. The production URL and SDK are never used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const {install,claims}=require('../deletion-fixture.js');
const { PGlite } = require('@electric-sql/pglite');
const root = path.resolve(process.env.CV_DIST || 'dist');
const width = Number(process.argv[2] || 820);
const delay = Number(process.argv[3] ?? 1400);
const origin = 'http://localhost:3437';
const sql = name => fs.readFileSync('supabase_'+name+'.sql','utf8');

async function run(db,browser) {
  await db.exec(`create publication supabase_realtime; create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;`);
  await db.exec(sql('setup').replace(/^create extension if not exists pg_cron;|^select cron.schedule.*;$/gm,''));
  const tools=fs.existsSync(path.join(root,'test-tools.js'));
  if(tools) await db.exec(sql('test_tools'));
  await db.exec(sql('security'));
  await db.exec(sql('integrity'));
  await db.exec('alter table auth.users add column created_at timestamptz default now()');
  await db.exec(sql('integrity_enforce'));
  await db.exec(sql('operations'));
  const ids=(await db.query('insert into auth.users select gen_random_uuid() from generate_series(1,2) returning id')).rows;
  await db.exec('insert into cup_vision_profiles (user_id) select id from auth.users');
  if(tools) await db.query('insert into cv_test.developers(player) values ($1)',[ids[0].id]);
  await install(db);
  await db.exec("alter table auth.users add column is_anonymous boolean default true;alter table auth.sessions add column created_at timestamptz default now()");
  if(tools)await db.exec(sql("erasure"));
  const ctx=await browser.newContext({serviceWorkers:'block',hasTouch:true});
  await ctx.route('**/*',r=>{
    const url=new URL(r.request().url());
    const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(url.origin!==origin || !file.startsWith(root+path.sep) || url.pathname.startsWith('/vendor/') ||
        !fs.existsSync(file)) return r.abort();
    return r.fulfill({path:file});
  });
  const pages=await Promise.all([ctx.newPage(),ctx.newPage()]);
  const [pc,touch]=pages;
  await touch.setViewportSize({width,height:width<500?844:1180});
  await (await ctx.newCDPSession(pc)).send('Emulation.setTouchEmulationEnabled',{enabled:false});
  const cdp=await ctx.newCDPSession(touch);
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const errors=[];
  for(const [i,page] of pages.entries()) {
    page.setDefaultTimeout(12000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.dismiss());
    await page.exposeFunction('rpc',(name,args={})=>db.transaction(async tx=>{
      assert.match(name,/^cv_[a-z_0-9]+$/);
      await tx.exec("set local test.uid='"+ids[i].id+"';"+claims(ids[i].id)+"set local role authenticated;select cv_data_guard()");
      // Exercise PC as first mixer at tablet width, touch first at phone width.
      if(name==='cv_rank_open'){
        for(let k=0;k<20;k++){
          const seed=k/20;
          await tx.query('select setseed($1)',[seed]);
          const firstA=(await tx.query('select random()<0.5 as a')).rows[0].a;
          if(firstA===((width>=500)===(i===0))){
            await tx.query('select setseed($1)',[seed]);
            break;
          }
        }
      }
      const values=Object.values(args).map(v=>v && typeof v==='object'?JSON.stringify(v):v);
      const params=Object.keys(args).map((k,n)=>{
        assert.match(k,/^p_[a-z_0-9]+$/);
        return k+'=> $'+(n+1);
      });
      const {rows}=await tx.query('select * from '+name+'('+params+')',values);
      return {data:rows[0]?.[name] ?? null};
    }).catch(e=>{errors.push(name+': '+e.message);return {error:{message:e.message}};}));
    await page.addInitScript(({delay,uid})=>{
      sessionStorage.setItem('cv_net_debug','1');
      window.traceReasons=[];
      const debug=console.debug;
      console.debug=(label,...rest)=>{
        if(label==='[CV network]') window.traceReasons.push(rest[0].reason);
        else debug(label,...rest);
      };
      window.supabase={createClient:()=>({auth:{getSession:async()=>({data:{session:{user:{id:uid,is_anonymous:true}}}})},rpc:window.rpc})};
      const send=BroadcastChannel.prototype.postMessage;
      window.sent=[];
      window.delayedReveals=0;
      const schedule=window.setTimeout;
      window.setTimeout=(fn,ms,...args)=>{
        // Simulate the receiver's reveal callback running late on a busy tablet.
        if(delay && ms>1280 && ms<=1290 && document.querySelector('#arenaRoundBadge')?.textContent==='ROUND 4 / 4'
           && document.querySelector('#floorPhaseBadge')?.textContent.includes('位置をしっかり')){
          ms+=1800;
          window.delayedReveals++;
        }
        return schedule(fn,ms,...args);
      };
      BroadcastChannel.prototype.postMessage=function(m){
        if (m.seq) window.sent.push([m.t,m.round,m.seq]);
        // Include retransmissions. Later packets can overtake the missing action.
        if(m.t==='NEXT_ROUND' && delay && m.round<=2) {
          setTimeout(()=>send.call(this,m),delay);
          return;
        }
        if(delay && m.t==='HAZARD' && m.round===3) {
          setTimeout(()=>send.call(this,m),1450);
          return;
        }
        return send.call(this,m);
      };
    },{delay,uid:ids[i].id});
  }
  const phase=(p,label)=>p.waitForFunction(s=>document.querySelector('#floorPhaseBadge')?.textContent.includes(s),label);
  const click=(p,selector)=>p===pc?p.click(selector):p.locator(selector).first().tap();
  try {
    await pc.goto(origin);
    await pc.click('#agreeTerms');
    await pc.click('#openRandomMatchBtn');
    await pc.click('#startRandomSearchBtn');
    await touch.goto(origin+'/?autosearch=1');
    let first;
    for (let n=1;n<=4;n++) {
      await Promise.all(pages.map(p=>phase(p,'R'+n+'/4')));
      const mixer=(await pc.innerText('#floorPhaseBadge')).includes('15秒以内')?pc:touch;
      const viewer=mixer===pc?touch:pc;
      if(n===1) {first=mixer;assert.equal(first===pc,width>=500);}
      assert.equal(mixer===first,n%2===1);
      console.log('round',n,mixer===pc?'mouse':'touch');
      if(n===1) await click(mixer,'#arenaDistractToggle');
      await click(mixer,'#floorStartMixBtn');
      await phase(mixer,'自由に混ぜよう');
      if(n!==4 || !delay) await phase(viewer,'混ぜています');
      if(mixer===touch) {
        const cup=touch.locator('#floorCupsLayer .floor-cup').first();
        await cup.scrollIntoViewIfNeeded();
        const {x,y,width:w,height:h}=await cup.boundingBox();
        const point={x:x+w/2,y:y+h/2};
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:point.x+32,y:point.y-32}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await touch.waitForFunction(x=>Math.abs(document.querySelector('#floorCupsLayer .floor-cup').getBoundingClientRect().x-x)>5,x);
      }
      await mixer.waitForTimeout(250);
      await click(mixer,'#triggerDistractBtn');
      await mixer.waitForFunction(r=>window.sent.some(([t,n])=>t==='HAZARD' && n===r),n);
      await mixer.waitForTimeout(500);
      await click(mixer,'#floorFinishMixBtn');
      await mixer.waitForFunction(r=>window.sent.some(([t,n])=>t==='MIX_END' && n===r),n,{timeout:2000});
      await phase(viewer,'タッチ');
      if(n===4 && delay) assert.ok(await viewer.evaluate(()=>window.delayedReveals>0));
      await click(viewer,'#floorCupsLayer .pickable:first-child');
    }
    await Promise.all(pages.map(p=>p.waitForSelector('#matchResultScreen:not(.hidden)')));
    const {rows}=await db.query('select status,confirmed_round,first_mix_a is not null as v2 from cup_vision_matches');
    assert.deepEqual(rows,[{status:'completed',confirmed_round:4,v2:true}]);
    assert.equal((await db.query('select count(*)::int n from cv_round_receipts')).rows[0].n,8);
    assert.equal((await db.query("select count(*)::int n from cv_round_receipts where evidence#>>'{outcome,images}'='1' and (evidence#>>'{outcome,pick}')::int>=0")).rows[0].n,8);
    const traces=await Promise.all(pages.map(p=>p.evaluate(()=>window.traceReasons)));
    assert.equal(traces[0].includes('applied'),tools);
    assert.equal(traces[1].length,0);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,delay,rows);
  } catch(e) {
    for(const p of pages) console.log(await p.evaluate(()=> {
      const s=JSON.parse(sessionStorage.getItem('cv_ranked_checkpoint_v2')||'{}');
      return {phase:s.round?.phase,round:s.live?.roundIndex,host:s.live?.isHost,received:s.wire?.received,
        applied:s.applied,pending:s.pending?.map(([n,m])=>[n,m.t]),sent:window.sent.slice(-3)};
    }));
    console.log(errors);
    throw e;
  }
}
(async()=>{
  const db=new PGlite();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try { await run(db,browser); } finally { await browser.close(); await db.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
