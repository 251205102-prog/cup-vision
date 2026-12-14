// Optional Linux/Chromium integration. No production page, screenshots, traces or remote API.
'use strict';
const {chromium}=require('playwright');
const {randomUUID}=require('node:crypto');
const {stack}=require('../../tools/lab-stack.cjs');
const {current}=require('../../tools/lab-totp.cjs');
const assert=require('node:assert/strict');
async function run({db,auth,rest,admin,anon}){
 const login={email:randomUUID()+'@example.test',password:randomUUID()};
 const created=await fetch(auth+'/admin/users',{method:'POST',headers:{Authorization:'Bearer '+admin,'Content-Type':'application/json'},
   body:JSON.stringify({...login,email_confirm:true})});
 assert.ok(created.ok);
 const {id}=await created.json();
 await db.query('insert into cv_ops.admins(player) values($1)',[id]);
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 let factor;
 try{
   const p=await browser.newPage({serviceWorkers:'block',viewport:{width:390,height:844},hasTouch:true});
   p.setDefaultTimeout(9000);
   const origin='http://localhost:3481';
   await p.route('**/*',async route=>{
     const r=route.request(),url=new URL(r.url());
     if(url.origin!==origin)return route.abort();
     const path=url.pathname;
     if(path==='/')return route.fulfill({contentType:'text/html',body:'<button id="entry">Ops</button><script src="/account.js"></script><script src="/vendor/supabase-2.120.0.js"></script>'});
     if(['/operations.js','/operations.css','/account.js','/vendor/supabase-2.120.0.js'].includes(path))
       return route.fulfill({path:'dist'+path});
     const urlBase=path.startsWith('/auth/v1/')?auth:path.startsWith('/rest/v1/')?rest:null;
     if(!urlBase)return route.abort();
     const res=await fetch(urlBase+path.slice(8)+url.search,{method:r.method(),redirect:'error',
       headers:{authorization:r.headers().authorization,'content-type':'application/json'},body:r.postData()??undefined});
     const text=await res.text();
     if(path==='/auth/v1/factors'&&r.method()==='POST'&&res.ok)factor=JSON.parse(text);
     return route.fulfill({status:res.status,body:text,contentType:'application/json'});
   });
   await p.goto(origin);
   const open=async()=>{
     await p.evaluate(async({origin,anon,id,login})=>{
       const api=supabase.createClient(origin,anon,{auth:{storageKey:CVAccount.mainKey,
         storage:CVAccount.authStorage(localStorage,CVAccount.mainKey),autoRefreshToken:false,detectSessionInUrl:false}});
       const res=await api.auth.signInWithPassword(login);
       if(res.error)throw Error('signin');
       const {operations}=await import('./operations.js');
       operations(api,document.querySelector('#entry'),id)();
     },{origin,anon,id,login});
   };
   await open();
   await p.locator('[data-view="security"]').click();
   const enroll=p.getByText('認証アプリを登録',{exact:true});
   await enroll.click();
   await p.waitForFunction(()=>document.querySelector('.op-qr')?.naturalWidth>0);
   await p.getByText('中止',{exact:true}).click();
   await p.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='認証アプリを登録'&&!b.disabled));
   assert.equal((await db.query('select count(*) n from auth.mfa_factors')).rows[0].n,'0');
   await enroll.click();
   await p.waitForFunction(()=>document.querySelector('.op-qr')?.naturalWidth>0);
   const verify=async()=>{
     if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,3200));
     assert.ok(await p.getByLabel('認証アプリ',{exact:true}).inputValue()===factor.id);
     await p.getByLabel('6桁の認証コード').fill(current(factor.totp.secret));
     await p.getByText('コードを確認',{exact:true}).click();
   };
   await verify();
   await p.getByText('所有者確認待ち',{exact:true}).waitFor();
   const privateSession=()=>p.evaluate(()=>!localStorage.getItem(CVAccount.mainKey)&&!sessionStorage.getItem(CVAccount.mainKey)&&!document.querySelector('.op-qr'));
   assert.ok(await privateSession());
   console.log('PASS real SDK enrollment, QR image, cancel, RAM-only AAL2');
   await db.query('insert into cv_ops.mfa_policy(player,trusted,enforced,recovery_checked) values ($1,array[$2::uuid],true,true)',[id,factor.id]);
   await p.reload();
   await open();
   await p.getByText('管理操作を制限中',{exact:true}).waitFor();
   await p.getByText('認証アプリで確認',{exact:true}).click();
   await new Promise(r=>setTimeout(r,30700-Date.now()%30000));
   await verify();
   await p.getByText('AAL2 確認済み',{exact:true}).waitFor();
   assert.ok(await privateSession());
   await p.locator('[data-view="overview"]').click();
   await p.waitForSelector('.op-tile');
   console.log('PASS real SDK required second login and authenticated dashboard');
 }finally{await browser.close();}
}
stack(run).catch(e=>{
 console.error('FAIL SDK test',e.stack?.match(/mfa\.cjs:\d+/)?.[0]||'stack');
 process.exitCode=1;
});
