// Run with the built, pinned Supabase SDK. All HTTP and WebSocket traffic is intercepted.
// Only synthetic sessions and local dist files. No production or provider requests.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs'), path=require('node:path');
const web=process.argv[2]==='--staging-https';
const staging=web||process.argv[2]==='--staging';
const origin=web?'https://cup-vision-staging.unkn0wn-games.workers.dev':staging?'http://localhost:43120':'https://cup-vision.unkn0wn-games.workers.dev';
const project=staging?'https://ogoisztrzwhmkqdzoczg.supabase.co':'https://rpcktfgokbtqfgwiavlt.supabase.co';
const key=staging?'sb-cv-stage-main':'sb-cupvision-main-auth',root=path.resolve(web?'dist-staging-https':staging?'dist-staging':'dist');
const csp=fs.readFileSync(path.join(root,'_headers'),'utf8').match(/Content-Security-Policy: (.+)/)[1];
const captcha=csp.includes('challenges.cloudflare.com');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const A=id(1),B=id(2),C=id(3);
const profile=(user_id,display_name,rating)=>({user_id,display_name,rating,wins:9,losses:3});
const profiles=new Map([[A,profile(A,'ナツメ',1468)],[B,profile(B,'リク',1290)]]);
const linked=new Set([B,C]);
const identity=uid=>({id:uid,is_anonymous:!linked.has(uid),
  identities:linked.has(uid)?[{provider:'google'}]:[],user_metadata:{full_name:'Hidden Real Name'},email:'hidden@example.invalid'});
const base=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function session(uid){
  const exp=Math.floor(Date.now()/1000)+3600;
  return {access_token:base({alg:'HS256'})+'.'+base({sub:uid,exp})+'.dGVzdA',
    refresh_token:'test-only',expires_at:exp,expires_in:3600,token_type:'bearer',user:identity(uid)};
}
async function run(browser){
  const errors=[],writes=[],retries=[],loads=[];
  let removal={id:null,state:'none'};
  let signups=0,exchanges=0,logouts=0,challenge,answer,fail=false,wrongOrigin=false;
  const setup=async(width,height,initial)=>{
    const ctx=await browser.newContext({hasTouch:true,viewport:{width,height},serviceWorkers:'block'});
    await ctx.routeWebSocket('**/*',()=>{});
    await ctx.route('**/*',async route=>{
      const r=route.request(),url=new URL(r.url()),u=url.pathname;
      const reply=json=>route.fulfill({json});
      if(url.origin===origin){
        const file=path.resolve(root,'.'+(u==='/'?'/index.html':u));
        if(file.startsWith(root+path.sep)&&fs.existsSync(file))return route.fulfill({path:file,headers:{'content-security-policy':csp}});
        return route.abort();
      }
      if(url.origin==='https://challenges.cloudflare.com')return route.fulfill({contentType:'application/javascript',
        body:'window.turnstile={render:(slot,o)=>{setTimeout(()=>o.callback("mock-captcha"),10);return 1},remove(){}}'});
      if(url.origin==='https://accounts.google.com')return route.fulfill({contentType:'text/html',body:'Test consent'});
      if(url.origin!==project)return route.abort();
      const jwt=r.headers().authorization?.split('.')[1];
      const uid=jwt?JSON.parse(Buffer.from(jwt,'base64url')).sub:null;
      if(u==='/auth/v1/signup'){
        signups++;
        if(captcha)assert.equal(r.postDataJSON().gotrue_meta_security.captcha_token,'mock-captcha');
        return reply(session(signups===1?A:id(signups+4)));
      }
      if(u==='/auth/v1/user')return reply(identity(uid));
      if(u.endsWith('/authorize')){
        assert.equal(url.searchParams.get('redirect_to'),origin+'/');
        assert.equal(url.searchParams.get('provider'),'google');
        assert.equal(url.searchParams.get('code_challenge_method'),'s256');
        challenge=url.searchParams.get('code_challenge');
        if(u.includes('/identities/')){
          assert.equal(uid,A);
          return reply({url:wrongOrigin?'https://example.invalid/':'https://accounts.google.com/o/oauth2/v2/auth'});
        }
        return route.fulfill({contentType:'text/html',body:'Test consent'});
      }
      if(u==='/auth/v1/token'){
        if(url.searchParams.get('grant_type')==='refresh_token')return reply(session(A));
        exchanges++;
        assert.equal(url.searchParams.get('grant_type'),'pkce');
        const {code_verifier}=r.postDataJSON();
        assert.equal(createHash('sha256').update(code_verifier).digest('base64url'),challenge);
        if(fail)return route.abort();
        if(answer===A)linked.add(A);
        return reply({...session(answer),provider_token:'discard-me'});
      }
      if(u==='/auth/v1/logout'){
        logouts++;assert.equal(url.searchParams.get('scope'),'local');
        return route.fulfill({status:204});
      }
      if(u.includes('/rpc/')){
        const rpc=u.split('/').pop(),args=r.postDataJSON();
        if(rpc==='cv_ensure_profile'){
          writes.push(args.p_name);
          return reply(profiles.get(uid)||profile(uid,'チャレンジャー',1000));
        }
        if(rpc==='cv_collection'){
          loads.push(uid);return reply({equipped:uid===A?'GOLD':'DEFAULT',skins:[]});
        }
        if(rpc==='cv_deletion_request'){
          assert.equal(uid,A);
          assert.deepEqual(Object.keys(args).sort(),['p_action','p_request']);
          if(args.p_action==='submit'){
            assert.equal(args.p_request,removal.id);
            removal={id:id(112),state:'pending',requested_at:'2026-01-01T00:00:00Z'};
          }else if(args.p_action==='cancel'){
            assert.equal(args.p_request,removal.id);
            removal.state='cancelled';
          }else assert.equal(args.p_action,'status');
          return reply(removal);
        }
        if(rpc==='cv_activity')return reply({id:uid,admin:uid===A});
        if(['cv_forfeit_active_match','cv_submit_ranked_result','cv_rank_round'].includes(rpc))retries.push(uid);
        return reply(rpc==='cv_test_status'?{}:[]);
      }
      return route.abort();
    });
    const p=await ctx.newPage();p.setDefaultTimeout(12000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('console',m=>{if(/discard-me|test-only|hidden@example|mock-captcha/.test(m.text()))errors.push('sensitive output');});
    if(initial)await p.addInitScript(({key,s})=>{
      if(!localStorage.getItem('seeded')){
        localStorage.setItem('seeded','1');localStorage.setItem(key,JSON.stringify(s));
      }
    },{key,s:session(initial)});
    await p.goto(origin);
    await p.click('#agreeTerms');
    return p;
  };
  const sync=p=>p.waitForFunction(()=>document.querySelector('#homeSyncBadge')?.textContent.includes('同期済'));
  const name=async(p,x)=>{
    await sync(p);
    assert.equal(await p.innerText('#playerName'),x);
    assert.doesNotMatch(await p.locator('body').textContent(),/Hidden Real Name|hidden@example/);
  };
  const snap=async(p,file)=>{
    await p.waitForSelector('#accountDialog[open]');
    assert.ok(await p.locator('#accountDialog').evaluate(d=>d.clientWidth>=d.scrollWidth-1));
    if(process.env.CV_SCREENSHOTS){
      fs.mkdirSync(process.env.CV_SCREENSHOTS,{recursive:true});
      await p.screenshot({path:path.join(process.env.CV_SCREENSHOTS,file+'.png')});
    }
  };
  const go=async(p,btn)=>{
    await p.tap('#'+btn);
    await p.waitForURL(u=>u.pathname.endsWith('/authorize')||u.hostname==='accounts.google.com');
  };
  const callback=async(p,uid,params='?code=synthetic')=>{
    answer=uid;
    await p.goto(origin+'/'+params);
    await p.waitForSelector('#accountDialog[open]');
    assert.equal(p.url(),origin+'/');
  };
  const p=await setup(390,844);
  await snap(p,'welcome-phone');assert.equal(signups,0);
  assert.equal(await p.isVisible('#deletionOpen'),false);
  await p.tap('#accountGuest');await name(p,'ナツメ');
  assert.equal(signups,1);
  await p.click('#accountOpen');
  await snap(p,'guest-phone');
  assert.equal(await p.isVisible('#accountLogout'),false);
  await p.tap('#deletionOpen');await p.tap('#deletionAction');
  assert.equal(removal.state,'none');
  assert.ok(await p.locator('#deletionDialog').evaluate(d=>d.clientWidth>=d.scrollWidth-1));
  if(process.env.CV_SCREENSHOTS)await p.screenshot({path:path.join(process.env.CV_SCREENSHOTS,'request-phone.png')});
  await p.tap('#deletionSend');
  await p.locator('#deletionStatus').filter({hasText:'受付済み'}).waitFor();
  await p.tap('#deletionClose');
  wrongOrigin=true;
  await p.tap('#accountLink');await p.getByText(/認証を確認できませんでした/).waitFor();
  assert.equal(p.url(),origin+'/');
  wrongOrigin=false;
  const second=await p.context().newPage();
  await second.goto(origin);await sync(second);
  await p.tap('#accountLink');await p.getByText(/ほかのCUP VISION/).waitFor();
  await second.close();
  await go(p,'accountLink');
  await callback(p,B,'?error=access_denied&error_code=identity_already_exists');
  await name(p,'ナツメ');assert.match(await p.innerText('#accountStatus'),/別のアカウント/);
  await go(p,'accountLink');await callback(p,B,'#error=access_denied');
  await name(p,'ナツメ');assert.equal(exchanges,0);
  await go(p,'accountLink');await callback(p,B);
  await name(p,'ナツメ');assert.equal(exchanges,1);
  assert.equal(await p.evaluate(k=>JSON.parse(localStorage[k]).user.id,key),A);
  await go(p,'accountLink');fail=true;await callback(p,B);fail=false;
  await name(p,'ナツメ');
  await go(p,'accountLink');await callback(p,A);
  await name(p,'ナツメ');
  assert.match(await p.innerText('#accountStatus'),/連携しました/);
  assert.equal(await p.innerText('#homeRatingText'),'1468');
  assert.equal(await p.evaluate(k=>JSON.parse(localStorage[k]).user.id,key),A);
  assert.equal(await p.isVisible('#accountLink'),false);
  await p.waitForSelector('#opsOpen');
  assert.ok(loads.includes(A));
  const before=exchanges;
  await p.reload();await name(p,'ナツメ');
  await callback(p,B);await name(p,'ナツメ');
  assert.equal(exchanges,before);
  await p.context().close();

  const pc=await setup(1440,960);
  await snap(pc,'welcome-desktop');
  await go(pc,'accountLogin');await callback(pc,A);
  await name(pc,'ナツメ');assert.equal(signups,1);
  await pc.waitForSelector('#opsOpen');
  assert.doesNotMatch(await pc.evaluate(k=>localStorage[k].includes('discard-me')?'leak':'ok',key),/leak/);
  await snap(pc,'linked-desktop');
  await pc.click('#deletionOpen');await pc.locator('#deletionStatus').filter({hasText:'受付済み'}).waitFor();
  await pc.click('#deletionAction');await pc.click('#deletionSend');
  await pc.locator('#deletionStatus').filter({hasText:'取消済み'}).waitFor();
  await pc.click('#deletionAction');await pc.click('#deletionSend');
  await pc.locator('#deletionStatus').filter({hasText:'受付済み'}).waitFor();
  await pc.click('#deletionClose');
  pc.once('dialog',d=>d.accept());await pc.click('#accountLogout');
  await pc.waitForSelector('#accountGuest');assert.equal(logouts,1);assert.equal(signups,1);
  assert.equal(await pc.evaluate(k=>localStorage.getItem(k),key),null);
  await go(pc,'accountLogin');await callback(pc,A);await name(pc,'ナツメ');
  pc.once('dialog',d=>d.accept());await pc.click('#accountLogout');
  await pc.waitForSelector('#accountGuest');await pc.tap('#accountGuest');
  await name(pc,'チャレンジャー');assert.equal(signups,2);
  await pc.context().close();

  const tab=await setup(820,1180,id(8));
  await sync(tab);
  await tab.evaluate(uid=>{
    localStorage.cv_pending_name='古い名前';
    localStorage.cv_name='古い名前';
    localStorage.cv_cpu_streak_v1=JSON.stringify({streak:5,best:10,level:11});
    localStorage['cv_final_'+uid+'_old']=JSON.stringify({p_match_id:'old'});
  },id(8));
  await tab.evaluate(()=>document.documentElement.dataset.theme='light');
  await tab.tap('#accountOpen');await snap(tab,'guest-tablet');
  tab.once('dialog',d=>d.dismiss());await tab.tap('#switchLogin');
  assert.equal(tab.url(),origin+'/');
  tab.once('dialog',d=>d.accept());await go(tab,'switchLogin');await callback(tab,B);
  await name(tab,'リク');assert.equal(await tab.innerText('#homeRatingText'),'1290');
  assert.equal(await tab.isVisible('#opsOpen'),false);
  await tab.tap('#accountClose');await tab.tap('#cpuOpen');
  assert.match(await tab.innerText('#cpuStats'),/最高 0連勝/);
  // Even a programmatic click outside the home screen must not start logout.
  await tab.evaluate(()=>{document.getElementById('accountOpen').click();document.getElementById('accountLogout').click();});
  assert.match(await tab.innerText('#accountStatus'),/送信が終わってから/);
  assert.equal(logouts,2);
  assert.deepEqual(retries,[]);assert.ok(writes.every(n=>n===null));
  await tab.context().close();
  const first=await setup(390,844);
  await go(first,'accountLogin');await callback(first,C);await name(first,'チャレンジャー');
  assert.equal(signups,2);
  await first.tap('#accountClose');
  await first.evaluate(()=>{localStorage.cv_name='別のゲスト';localStorage.cv_pending_name='他人';});
  await first.reload();await name(first,'チャレンジャー');
  assert.ok(writes.every(n=>n===null));
  assert.deepEqual(errors,[]);
  console.log('PASS pinned SDK + intercepted OAuth, PKCE, link, conflict, cancel, failure, duplicate, multi-tab, switch, logout, account isolation, captcha='+captcha);
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try{await run(browser);}finally{await browser.close();}
})().catch(e=>{console.error(e.message,e.stack?.split('\n').filter(x=>x.includes('account.cjs')).slice(-3));process.exitCode=1;});
