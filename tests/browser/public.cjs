// No live requests. Check static direct entry, browser consent and stage geometry.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve('dist'), origin='http://localhost:3407';
const csp=fs.readFileSync('dist/_headers','utf8').match(/Content-Security-Policy: (.+)/)[1];
const captures=process.env.CV_SCREENSHOTS;
async function test(browser){
  const ctx=await browser.newContext({serviceWorkers:'block',hasTouch:true});
  const errors=[],files=[];
  await ctx.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.origin!==origin){errors.push(url.hostname);return r.abort();}
    const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
    files.push(name);
    if(name.startsWith('vendor/'))return r.abort();
    const file=path.resolve(root,name);
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){errors.push(name);return r.abort();}
    return r.fulfill({path:file,headers:{'content-security-policy':csp}});
  });
  await ctx.addInitScript(()=>{
    window.clients=0;
    window.supabase={createClient:()=>{
      window.clients++;
      return {auth:{getSession:async()=>({data:{session:null}})}};
    }};
  });
  const p=await ctx.newPage();
  p.setDefaultTimeout(9000);
  p.on('pageerror',e=>errors.push(e.message));
  const visit=name=>p.goto(origin+'/'+name);
  const snap=async file=>{
    if(!captures)return;
    fs.mkdirSync(captures,{recursive:true});
    await p.screenshot({path:path.join(captures,file+'.png')});
  };
  for(const [width,height] of [[1366,960],[820,1180],[390,844],[320,650]]){
    await p.setViewportSize({width,height});
    for(const key of ['about','terms','privacy','contact']){
      await visit(key+'.html');
      assert.equal(await p.locator('main h1').count(),1);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,key+' '+width);
      assert.equal(await p.evaluate(()=>window.clients),0);
      assert.equal(await p.evaluate(()=>localStorage.cv_terms_version||null),null);
      assert.equal(await p.locator('a[href^="mailto:"]').count(),0);
      assert.deepEqual(await p.evaluate(()=>Array.from(document.links).filter(a=>a.pathname===location.pathname &&
        a.hash&&!document.getElementById(a.hash.slice(1))).map(a=>a.hash)),[]);
      if(width===1366 && key==='terms' || width===390 && key==='contact')await p.click('#mode');
      if(width===1366 && ['about','privacy'].includes(key) || width===820 && key==='terms'||width===390&&key==='contact'){
        if(key==='privacy'||key==='contact')await p.locator('#operator').evaluate(el=>el.scrollIntoView());
        await snap(key);
      }
      if(width===1366 && key==='privacy' || width===390 && key==='contact')await p.click('#mode');
    }
  }
  await visit('privacy.html#operator');
  await p.tap('#operator a[href="/contact.html#operator"]');
  await p.waitForURL('**/contact.html#operator');
  await p.tap('#operator a[href="#desk"]');
  await p.waitForURL('**/contact.html#desk');
  assert.equal(await p.evaluate(()=>window.clients),0);
  assert.equal(files.some(n=>n.endsWith('.js')&&n!=='public.js'),false);
  await p.setViewportSize({width:390,height:844});
  await visit('?autosearch=1');
  await p.waitForSelector('#termsGate[open]');
  assert.equal(await p.evaluate(()=>window.clients),0);
  await p.tap('.gate-back');
  await p.waitForURL('**/about.html');
  assert.equal(await p.evaluate(()=>localStorage.cv_terms_version||null),null);
  await p.evaluate(()=>{
    localStorage.cv_terms_version='0.9';
    localStorage['sb-cupvision-main-auth']=JSON.stringify({user:{id:'test-existing'}});
    localStorage.cv_name='保持する名前';
  });
  await visit('');
  await p.waitForSelector('#termsGate[open]');
  await snap('consent');
  await p.keyboard.press('Escape');
  assert.equal(await p.isVisible('#termsGate'),true);
  assert.equal(await p.evaluate(()=>window.clients),0);
  const [info]=await Promise.all([ctx.waitForEvent('page'),p.tap('#termsGate a[href="/terms.html"]')]);
  await info.waitForURL('**/terms.html');
  assert.equal(await info.evaluate(()=>localStorage.cv_terms_version),'0.9');
  await info.close();
  await p.tap('.gate-back');await p.waitForURL('**/about.html');
  assert.equal(await p.evaluate(()=>JSON.parse(localStorage['sb-cupvision-main-auth']).user.id),'test-existing');
  assert.equal(await p.evaluate(()=>localStorage.cv_name),'保持する名前');
  await p.evaluate(()=>localStorage.removeItem('sb-cupvision-main-auth'));
  await visit('');
  await p.tap('#agreeTerms');
  await p.waitForSelector('#accountDialog[open]');
  assert.equal(await p.evaluate(()=>localStorage.cv_terms_version),'1.0');
  assert.equal(await p.locator('#accountDialog .info-links a').count(),2);
  await p.reload();await p.waitForSelector('#accountDialog[open]');
  assert.equal(await p.evaluate(()=>window.clients),1);
  assert.equal(await p.locator('#startScreen footer a').count(),4);
  for(const id of ['floorArenaScreen','gameScreen','visionMenu','challengeIntroScreen','cpuMenu','towerMenu','dailyMenu','randomMatchScreen','liveLobbyScreen'])
    assert.equal(await p.locator('#'+id+' a[href="/about.html#health"]').count(),1);
  // Measure a static stage only; never present flashing test footage.
  for(const [width,height] of [[1366,960],[820,1180],[390,844],[844,390]]){
    await p.setViewportSize({width,height});
    console.log(width,height,await p.evaluate(()=>{
      const values={};
      for(const id of ['floorStage','stageWrap']){
        const stage=document.getElementById(id);
        stage.closest('section').classList.remove('hidden');
        const r=stage.getBoundingClientRect();
        values[id]=[Math.round(r.width),Math.round(r.height),Math.round(100*r.width*r.height/(innerWidth*innerHeight))];
        stage.closest('section').classList.add('hidden');
      }
      return values;
    }));
  }
  // A crawler or a user with scripting disabled must get the complete text.
  const plain=await browser.newPage({javaScriptEnabled:false});
  await plain.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.origin!==origin||r.request().resourceType()!=='document')return r.abort();
    return r.fulfill({path:path.join(root,url.pathname.slice(1))});
  });
  for(const [key,id] of Object.entries({about:'health',terms:'fair',privacy:'google',contact:'request'})){
    await plain.goto(origin+'/'+key+'.html');
    assert.ok(await plain.locator('main #'+id).isVisible());
    assert.equal(await plain.locator('nav a[aria-current=page]').count(),2);
  }
  await plain.close();
  assert.deepEqual(errors,[]);
  console.log('PASS public pages, privacy, version, refusal, first login links, health');
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try{await test(browser);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
