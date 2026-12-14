// Serve only dist via interception. All RPCs use synthetic, local records.
const {chromium}=require('playwright');
const {fixture,admin,developer,id}=require('../ops-fixture.js');
const {install,claims}=require('../deletion-fixture.js');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const root=path.resolve('dist'),origin='http://localhost:3437';
const captures=process.env.CV_SCREENSHOTS;
async function run(db,browser){
  await install(db);
  const {migrate,enable,executor,elevated}=require('../erasure-fixture.js');
  await migrate(db);
  await enable(db);
  await db.exec(`insert into cv_ops.settings(started) values(now()-interval '30 days');
    insert into cv_ops.activity
    select (now() at time zone 'Asia/Tokyo')::date-d,id,
      (array['pc','phone','tablet','unknown'])[1+(i%4)],(10+i)%24,(10+i)%24,i%3=0
    from (select row_number() over(order by id)::int i,id from auth.users) u cross join generate_series(0,29) d
      where i between 3 and 25+((d*17+13)%42);
    insert into cup_vision_matches(player_a,player_b,match_secret,status,rating_a_before,rating_b_before,
      rating_a_after,rating_b_after,created_at,completed_at,first_mix_a,confirmed_round,score_a,score_b,winner_id)
      select '${developer}','${id(3)}','local-only',
      case when i%18=0 then 'expired' when i%11=0 then 'forfeited' else 'completed' end,
      1000,1000,1016,984,now()-interval '1 hour'*i,now()-interval '1 hour'*i+interval '40 seconds',
      i%2=0,4,520,300,'${developer}' from generate_series(1,134) i;
    insert into cv_chat_messages(sender,recipient,body) values ('${id(3)}','${developer}','また対戦しましょう！');
    insert into cv_chat_reports values ('${developer}',3,now());`);
  const errors=[],calls=[];
  const csp=fs.readFileSync('dist/_headers','utf8').match(/Content-Security-Policy: (.+)/)[1];
  async function setup(uid) {
    const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:1000},hasTouch:true});
    await ctx.route('**/*',r=>{
      const url=new URL(r.request().url());
      const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
      if(url.origin!==origin || !file.startsWith(root+path.sep) || url.pathname.startsWith('/vendor/') ||
          !fs.existsSync(file)) return r.abort();
      return r.fulfill({path:file,headers:{'content-security-policy':csp}});
    });
    const p=await ctx.newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('dialog',d=>{
      if(d.message().startsWith('このアカウントの消去')||d.message().startsWith('対象者の意思'))return d.accept();
      errors.push(d.message());d.dismiss();
    });
    const factor=(await db.query('select factor_id from auth.sessions where user_id=$1',[uid])).rows[0].factor_id;
    await p.exposeFunction('verifyTestFactor',async()=>{
      await db.query("update auth.mfa_amr_claims set updated_at=clock_timestamp() where session_id=md5($1)::uuid",[uid]);
    });
    await p.exposeFunction('rpc',(name,args={})=>db.transaction(async tx=>{
      assert.match(name,/^cv_[a-z0-9_]+$/);calls.push(name);
      await tx.exec("set local test.uid='"+uid+"';"+elevated(uid)+"set local role authenticated;select cv_data_guard()");
      const params=Object.keys(args).map((k,n)=>{assert.match(k,/^[a-z0-9_]+$/);return k+'=> $'+(n+1);});
      const values=Object.values(args).map(x=>x && typeof x==='object'?JSON.stringify(x):x);
      const {rows}=await tx.query('select * from '+name+'('+params+')',values);
      return {data:rows[0]?.[name] ?? null};
    }).catch(e=>{
      if(e.message!=='ops_forbidden') errors.push(name+' '+e.message);
      return {error:{code:e.code,message:e.message}};
    }));
    await p.addInitScript(({uid,factor})=>{window.supabase={createClient:()=>({
      auth:{mfa:{
        listFactors:async()=>({data:{all:[{id:factor,factor_type:'totp',status:'verified',friendly_name:'管理端末'}]}}),
        challengeAndVerify:async({factorId})=>{if(factorId!==factor)throw Error('factor');await window.verifyTestFactor();return {data:{}};}
      },getSession:async()=>({data:{session:{user:{id:uid,is_anonymous:true}}}})},rpc:window.rpc
    })};},{uid,factor});
    await p.goto(origin);
    await p.click('#agreeTerms');
    return p;
  }
  const guest=await setup(developer);
  await guest.waitForFunction(()=>document.querySelector('#homeSyncBadge').textContent.includes('同期済'));
  await guest.waitForTimeout(300);
  assert.equal(await guest.locator('#opsOpen').isVisible(),false);
  assert.equal(calls.includes('cv_ops_read'),false);
  await guest.setViewportSize({width:390,height:844});
  await guest.tap('#accountOpen');await guest.tap('#deletionOpen');
  await guest.tap('#deletionAction');await guest.tap('#deletionBack');
  assert.equal((await db.query('select * from cv_ops.deletion_requests')).rows.length,0);
  await guest.tap('#deletionAction');await guest.tap('#deletionSend');
  await guest.locator('#deletionStatus').filter({hasText:'受付済み'}).waitFor();
  await guest.tap('#deletionClose');
  const p=await setup(admin);
  const nav=v=>p.locator('#cvOps [data-view="'+v+'"]').click();
  const snap=async name=>{
    await p.waitForTimeout(120);
    assert.equal(await p.locator('#cvOps .op-main').evaluate(n=>n.scrollWidth<=n.clientWidth+1),true);
    if(captures){
      fs.mkdirSync(captures,{recursive:true});
      await p.screenshot({path:path.join(captures,name+'.png')});
    }
  };
  try {
    await p.click('#opsOpen');
    await p.waitForSelector('.op-tile');
    await snap('overview');
    await nav('security');
    await p.getByText('AAL2 確認済み').waitFor();
    await snap('security-desktop');
    await p.setViewportSize({width:390,height:844});
    await snap('security-phone');
    await p.setViewportSize({width:820,height:1180});
    await snap('security-tablet');
    await p.setViewportSize({width:820,height:1180});
    await nav('analytics');await p.waitForSelector('.op-graph');
    await snap('analytics-tablet');
    await nav('people');await p.waitForSelector('.op-filters');
    await p.fill('.op-filters input','はるか');
    await p.click('.op-filters .op-primary');
    await p.getByText('はるか',{exact:true}).first().waitFor();
    await p.locator('#cvOps .op-card button').first().click();
    await p.getByText('520 対 300',{exact:true}).first().waitFor();
    await p.setViewportSize({width:390,height:844});
    await p.evaluate(()=>document.documentElement.dataset.theme='light');
    await nav('deletions');
    const review=p.locator('#cvOps .op-card select').first();
    await review.selectOption('checking');
    await p.locator('#cvOps .op-card button').first().tap();
    await p.getByText('申請の対応状況を保存しました。').waitFor();
    await snap('requests-phone');
    await guest.tap('#deletionOpen');
    await guest.locator('#deletionStatus').filter({hasText:'確認中'}).waitFor();
    await guest.tap('#deletionAction');await guest.tap('#deletionSend');
    await guest.locator('#deletionStatus').filter({hasText:'取消済み'}).waitFor();
    await guest.context().close();
    await review.selectOption('held');
    await p.locator('#cvOps .op-card button').first().tap();
    await p.getByText(/申請が既に更新/).waitFor();
    await p.locator('[aria-label="削除申請の絞り込み"]').selectOption('cancelled');
    await p.getByText('本人取消',{exact:true}).last().waitFor();
    await nav('reports');await p.waitForSelector('.op-message');
    assert.match(await p.locator('.op-body').innerText(),/<img src=x/);
    assert.doesNotMatch(await p.locator('.op-body').innerText(),/private-unreported/);
    assert.equal(await p.locator('#cvOps img').count(),0);
    await p.locator('.op-review select').first().selectOption('checking');
    await p.locator('.op-review textarea').first().fill('前後の対応履歴を確認中');
    await p.locator('.op-review button').first().tap();
    await p.getByText('対応を保存しました。').waitFor();
    await p.locator('.op-filters select[name=filter]').selectOption('checking');
    await p.click('.op-filters .op-primary');
    await p.waitForFunction(()=>document.querySelectorAll('.op-message').length===1);
    await snap('reports-phone');
    await nav('signals');await p.waitForSelector('.op-review');
    await p.locator('.op-review textarea').first().fill('<script>window.invalid = true</script>');
    await p.locator('.op-review button').first().tap();
    await p.getByText('対応を保存しました。').waitFor();
    assert.equal(await p.locator('#cvOps script').count(),0);
    await nav('audit');await p.getByText('検知への対応',{exact:true}).first().waitFor();
    await p.keyboard.press('Escape');
    await p.waitForSelector('#cvOps',{state:'hidden'});
    const count=calls.length;
    await p.waitForTimeout(300);
    assert.equal(calls.slice(count).filter(k=>k.startsWith('cv_ops')).length,0);
    await p.click('#opsOpen');await p.waitForSelector('.op-tile');
    const applicant=await setup(id(3));
    await applicant.click('#accountOpen');await applicant.click('#deletionOpen');
    await applicant.click('#deletionAction');await applicant.click('#deletionSend');
    await applicant.locator('#deletionStatus').filter({hasText:'受付済み'}).waitFor();
    await applicant.click('#deletionClose');
    await nav('deletions');
    const verify=async page=>{
      await page.getByLabel('6桁の認証コード').fill(String(Math.floor(100000+Math.random()*900000)));
      await page.getByText('コードを確認',{exact:true}).click();
    };
    const change=async v=>{
      await review.selectOption(v);
      await p.locator('#cvOps .op-card button').first().click();
      if(v==='ready')await verify(p);
      await p.getByText('申請の対応状況を保存しました。').waitFor();
    };
    await change('checking');
    await applicant.click('#deletionOpen');
    await applicant.click('#deletionConsent');
    await applicant.locator('#deletionStatus').filter({hasText:'消去の意思を確認しました'}).waitFor();
    await p.locator('#cvOps .op-heading button').tap();
    await p.waitForFunction(()=>document.querySelector('.op-card option[value="ready"]'));
    await change('ready');
    const runner=await setup(executor);
    await runner.click('#opsOpen');
    await runner.click('#cvOps [data-view="deletions"]');
    await runner.getByText('消去の影響を確認').click();
    const input=runner.locator('[aria-label="消去確認文字列"]');
    await input.waitFor();
    const submit=runner.getByText('消去処理を確定する');
    assert.ok(await submit.isDisabled());
    for(const phone of [false,true]){
      if(phone)await runner.setViewportSize({width:390,height:844});
      assert.ok(await runner.locator('#cvOps .op-main').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
      if(captures)await runner.screenshot({path:path.join(captures,'confirmation-'+(phone?'phone':'desktop')+'.png')});
    }
    for(const box of await runner.locator('.op-check input').all())await box.check();
    assert.ok(await submit.isDisabled());
    await input.fill(await runner.locator('#cvOps code').textContent());
    await submit.click();
    await verify(runner);
    await runner.locator('.op-card b').filter({hasText:'消去処理中'}).waitFor();
    await db.exec("update cv_ops.erasure_jobs set frozen_at=now()-interval '2 hours'");
    await runner.locator("#cvOps .op-heading button").tap();
    await runner.locator(".op-card .op-warning").filter({hasText:"要確認"}).waitFor();
    await runner.getByText(/承認申請　取消・凍結解除/).waitFor();
    await runner.context().close();
    await applicant.context().close();
    await db.exec('delete from cv_ops.admins');
    await p.locator('#cvOps .op-heading button').tap();
    await p.waitForSelector('#cvOps',{state:'hidden'});
    assert.equal(await p.locator('#opsOpen').isVisible(),false);
    // The former administrator remains a regular guest and can play locally.
    await p.tap('#cpuOpen');
    await p.tap('#cpuPractice');
    for(let i=0;i<2;i++){
      await p.tap('#floorCupsLayer .pickable:first-child',{timeout:20000});
      await p.tap('#floorStartMixBtn',{timeout:12000});
      await p.tap('#floorFinishMixBtn',{timeout:12000});
    }
    await p.waitForSelector('#cpuResult:not(.hidden)',{timeout:12000});
    assert.equal(await p.locator('#cpuRounds p').count(),4);
    assert.deepEqual(errors,[]);
    console.log('PASS desktop, tablet, phone, XSS, role gates, search, reviews, audit, close, revocation, CPU practice');
  } catch(e) {
    console.log(errors, calls.slice(-8), (await p.locator('#cvOps').allTextContents())[0]?.slice(0,110));
    throw e;
  }
}
(async()=>{
  const db=await fixture(),browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try{await run(db,browser);}finally{await browser.close();await db.close();}
})().catch(e=>{console.error(e.message,e.where);process.exit(1);});
