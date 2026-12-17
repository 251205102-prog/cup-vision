// Run after node build.cjs with Playwright, Chromium and @electric-sql/pglite.
// Only local files and an isolated DB. Outbound requests are blocked.
// CV_BROWSER_SCENARIO: normal, reconnect, forfeit.
// CV_DIST=dist-staging-https can use a build with synthetic public config.
// Real runner-local RTCDataChannel; synthetic auth/RPC and in-memory DB, not hosted PeerJS or Supabase.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const {install,claims}=require('../../tests/deletion-fixture.js');
const wire=require('./wire.cjs');
const {expectedRankedRP}=require('./ranked-rp.cjs');
const { PGlite } = require('@electric-sql/pglite');
const root = path.resolve(process.env.CV_DIST || 'dist');
const width = Number(process.argv[2] || 820);
const delay = Number(process.argv[3] ?? 1400);
const origin = 'http://localhost:3437';
const kind = process.env.CV_BROWSER_SCENARIO || 'normal';
assert.ok(['normal','forfeit','reconnect'].includes(kind));
assert.equal(delay,0);
assert.equal(fs.existsSync(path.join(root,'test-tools.js')),false);
const sql = name => fs.readFileSync('supabase_'+name+'.sql','utf8');

async function run(db,browser) {
  await db.exec(`create publication supabase_realtime; create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;`);
  await db.exec(sql('setup').replace(/^create extension if not exists pg_cron;|^select cron.schedule.*;$/gm,''));
  await db.exec(sql('test_tools'));
  await db.exec(sql('security'));
  await db.exec(sql('integrity'));
  await db.exec('alter table auth.users add column created_at timestamptz default now()');
  await db.exec(sql('integrity_enforce'));
  await db.exec(sql('operations'));
  const ids=(await db.query('insert into auth.users select gen_random_uuid() from generate_series(1,2) returning id')).rows;
  await db.exec('insert into cup_vision_profiles (user_id) select id from auth.users');
  await install(db);
  await db.exec("alter table auth.users add column is_anonymous boolean default true;alter table auth.sessions add column created_at timestamptz default now()");
  await db.exec("create table auth.identities(user_id uuid references auth.users on delete cascade,provider text);create schema storage; create table storage.objects(owner uuid,owner_id text)");
  await db.exec(sql("erasure"));
  await db.exec("alter table auth.sessions add column aal text,add column factor_id uuid;create table auth.mfa_factors(id uuid primary key,user_id uuid references auth.users on delete cascade,factor_type text,status text);create table auth.mfa_amr_claims(session_id uuid references auth.sessions on delete cascade,authentication_method text,updated_at timestamptz)");
  await db.exec(sql("admin_mfa"));
  assert.equal((await db.query("select cv_ops.erasure_enabled() as enabled")).rows[0].enabled,false);
  // Browser state, storage and synthetic identities stay independent. Only app test
  // transport messages cross contexts using the real runner-local WebRTC data channel.
  const contexts=await Promise.all([false,true].map(hasTouch=>browser.newContext({serviceWorkers:'block',hasTouch})));
  await Promise.all(contexts.map(ctx=>ctx.route('**/*',r=>{
    const url=new URL(r.request().url());
    const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(url.origin!==origin || !file.startsWith(root+path.sep) || url.pathname.startsWith('/vendor/') ||
        !fs.existsSync(file)) return r.abort();
    if(url.pathname==='/') {
      let html=fs.readFileSync(file,'utf8');
      html=html.replace(/https:\/\/[a-z0-9-]+\.supabase\.co/g,'https://fixture.invalid')
               .replace(/supabaseAnonKey:\s*['"][^'"]+['"]/g,"supabaseAnonKey: 'sb_publishable_CV14_isolated_test_only'");
      if(/\.supabase\.co/i.test(html)||!html.includes('sb_publishable_CV14_isolated_test_only'))throw Error('ISOLATION_BUILD_REJECTED');
      return r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html});
    }
    return r.fulfill({path:file});
  })));
  await Promise.all(contexts.map(ctx=>ctx.routeWebSocket('**/*',ws=>ws.close())));
  const pages=await Promise.all(contexts.map(ctx=>ctx.newPage()));
  const [pc,touch]=pages;
  await touch.setViewportSize({width,height:width<500?844:1180});
  await (await contexts[0].newCDPSession(pc)).send('Emulation.setTouchEmulationEnabled',{enabled:false});
  const cdp=await contexts[1].newCDPSession(touch);
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const errors=[];
  const offline=[false,false];
  for(const [i,page] of pages.entries()) {
    page.setDefaultTimeout(30000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.dismiss());
    await page.exposeFunction('rpc',(name,args={})=>{
      if(offline[i])return {error:{message:'Synthetic connection offline'}};
      return db.transaction(async tx=>{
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
        const allowed={
          cv_friend_finish:['g','p'],cv_chat_send:['p','msg'],
          cv_chat_read:['p','before_id'],cv_chat_seen:['p','through_id']
        }[name];
        if (allowed) assert.ok(allowed.includes(k));
        else assert.match(k,/^p_[a-z_0-9]+$/);
        return k+'=> $'+(n+1);
      });
      const {rows}=await tx.query('select * from '+name+'('+params+')',values);
      return {data:name==='cv_chat_read'?rows:(rows[0]?.[name] ?? null)};
    }).catch(e=>{errors.push(name+': '+e.message);return {error:{message:e.message}};});
    });
    await page.addInitScript(({delay,uid})=>{
      sessionStorage.setItem('cv_net_debug','1');
      window.traceReasons=[];
      const debug=console.debug;
      console.debug=(label,...rest)=>{
        if(label==='[CV network]') window.traceReasons.push(rest[0].reason);
        else debug(label,...rest);
      };
      window.supabase={createClient:()=>({auth:{getSession:async()=>({data:{session:{user:{id:uid,is_anonymous:true}}}})},rpc:window.rpc})};
      const channels=new Map();
      class SyntheticChannel extends EventTarget {
        constructor(name){
          super();
          this.name=String(name);
          if(!channels.has(this.name)) channels.set(this.name,new Set());
          channels.get(this.name).add(this);
        }
        close(){ channels.get(this.name)?.delete(this); this.closed=true; }
        postMessage(message){
          if(!this.closed)window.fixtureRtcSend?.(this.name,message);
        }
      }
      window.BroadcastChannel=SyntheticChannel;
      window.receiveSyntheticBroadcast=(name,data)=>{
        for(const target of channels.get(name)||[]){
          const event=new MessageEvent('message',{data});
          target.dispatchEvent(event);
          target.onmessage?.(event);
        }
      };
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
    await Promise.all(pages.map(p=>p.goto(origin)));
    await wire.connect(pages);
    assert.ok((await wire.totals(pages)).every(x=>x.open&&x.selected));
    await pc.click('#agreeTerms');
    await pc.click('#openRandomMatchBtn');
    await pc.click('#startRandomSearchBtn');
    await touch.tap('#agreeTerms');
    await touch.tap('#openRandomMatchBtn');
    await touch.tap('#startRandomSearchBtn');
    if(kind==='forfeit'){
      await Promise.all(pages.map(p=>phase(p,'R1/4')));
      assert.ok((await wire.totals(pages)).every(x=>x.tx>0&&x.rx>0));
      await pc.click('#brandHome');
      await pc.click('#exitConfirm');
      await touch.waitForSelector('#matchResultScreen:not(.hidden)');
      const inspect=()=>db.query('select status,case when player_a=$1 then delta_a else delta_b end quit_delta,case when player_a=$1 then delta_b else delta_a end peer_delta from cup_vision_matches',[ids[0].id]);
      const expected=[{status:'forfeited',quit_delta:-48,peer_delta:16}];
      assert.deepEqual((await inspect()).rows,expected);
      const snapshot=()=>db.query('select id,completed_at from cup_vision_matches');
      const beforeReload=(await snapshot()).rows;
      assert.equal(beforeReload.length,1);
      assert.ok(beforeReload[0].completed_at);
      await Promise.all(pages.map(p=>p.reload()));
      assert.deepEqual((await snapshot()).rows,beforeReload);
      assert.deepEqual((await inspect()).rows,expected);
      assert.deepEqual((await db.query('select rating from cup_vision_profiles where user_id=$1',[ids[0].id])).rows,[{rating:952}]);
      assert.deepEqual((await db.query('select rating from cup_vision_profiles where user_id=$1',[ids[1].id])).rows,[{rating:1016}]);
      assert.deepEqual(errors,[]);
      console.log('PASS local RTC explicit forfeit / one DB settlement');
      return;
    }
    let first;
    for (let n=1;n<=4;n++) {
      await Promise.all(pages.map(p=>phase(p,'R'+n+'/4')));
      const mixer=(await pc.innerText('#floorPhaseBadge')).includes('15秒以内')?pc:touch;
      const viewer=mixer===pc?touch:pc;
      if(n===1) {first=mixer;if(kind==='normal')assert.equal(first===pc,width>=500);}
      assert.equal(mixer===first,n%2===1);
      if(kind==='reconnect' && n===1){
        const pausedMatch=(await db.query("select id,confirmed_round from cup_vision_matches where status='active'")).rows;
        assert.equal(pausedMatch.length,1);
        const rpSql='select rating from cup_vision_profiles order by user_id';
        const before=(await db.query(rpSql)).rows;
        const previousEpoch=(await wire.totals(pages))[0].epoch;
        await wire.disconnect(pages);
        assert.ok((await wire.totals(pages)).every(x=>!x.open));
        offline[1]=true;
        await contexts[1].setOffline(true);
        await pc.waitForSelector('#recoveryDialog[open]',{timeout:8000});
        assert.deepEqual((await db.query(rpSql)).rows,before);
        await touch.waitForTimeout(1000);
        offline[1]=false;
        await contexts[1].setOffline(false);
        await wire.connect(pages);
        assert.ok((await wire.totals(pages)).every(x=>x.selected&&x.epoch!==previousEpoch));
        await Promise.all(pages.map(p=>p.waitForSelector('#recoveryDialog[open]',{state:'hidden',timeout:10000})));
        assert.equal((await db.query("select count(*)::int n from cup_vision_matches where status='active' and ((player_a=$1 and grace_a=interval '0') or (player_b=$1 and grace_b=interval '0'))",[ids[1].id])).rows[0].n,1);
        await Promise.all(pages.map(p=>phase(p,'R1/4')));
        assert.deepEqual((await db.query("select id,confirmed_round from cup_vision_matches where status='active'")).rows,pausedMatch);
        assert.deepEqual((await db.query(rpSql)).rows,before);
        console.log('PASS local RTC closed and renegotiated / same match and round / RP unchanged while paused / one grace');
      }
      console.log('Fixture round',n);
      if(n===1) await click(mixer,'#arenaDistractToggle');
      const ball=viewer===pc?1:2;
      await click(mixer,'#floorBallSlotGroup button:nth-child('+ball+')');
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
    const result=(await db.query('select player_a,player_b,rating_a_before,rating_b_before,rating_a_after,rating_b_after,delta_a,delta_b,score_a,score_b from cup_vision_matches')).rows[0];
    const xp=expectedRankedRP({before:[result.rating_a_before,result.rating_b_before],scores:[result.score_a,result.score_b],outcome:'completed'});
    assert.deepEqual([result.rating_a_after,result.rating_b_after],xp.after);
    assert.deepEqual([result.delta_a,result.delta_b],xp.delta);
    assert.ok(xp.delta.some(x=>x!==0),'A draw cannot prove a nonzero RP calculation');
    const ratings=(await db.query('select user_id,rating from cup_vision_profiles')).rows;
    assert.deepEqual([result.player_a,result.player_b].map(id=>ratings.find(x=>x.user_id===id).rating),xp.after);
    assert.ok((await wire.totals(pages)).every(x=>x.open&&x.selected&&x.tx>0&&x.rx>0));
    console.log('PASS local RTC rated result / score and independent RP:', [result.score_a,result.score_b],xp.delta);
    assert.deepEqual(errors,[]);
    console.log('PASS four rounds / eight DB receipts');
  } catch(e) {
    const wireCodes=new Set(['WIRE_NO_HOST_ICE','WIRE_HOST_ICE_NOT_CONNECTED','WIRE_NONHOST_ICE','WIRE_EPOCH_CHANGED']);
    const code=Array.from(wireCodes).find(x=>String(e?.message??'').includes(x));
    throw Error(code??'RANKED_FIXTURE_FAILED');
  }
}
(async()=>{
  const db=new PGlite();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM,args:['--disable-background-networking']});
  try { await run(db,browser); } finally { await browser.close(); await db.close(); }
})().catch(e=>{console.error('FAIL',/^(?:WIRE_[A-Z_]+|RANKED_FIXTURE_FAILED)$/.test(e?.message)?e.message:'RANKED_FIXTURE_FAILED');process.exitCode=1;});
