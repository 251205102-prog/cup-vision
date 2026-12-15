'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {ref,connection}=require('../tools/staging-db.cjs');
const {createHash}=require('node:crypto');

test('staging fixes DB and build targets and refuses mixed settings before a connection',t=>{
 const env={CV_STAGING_REF:ref,CV_STAGING_POOLER:'aws-0-ap-northeast-1.pooler.supabase.com'};
 const config=connection(env);
 assert.equal(config.port,5432);
 assert.equal(config.user,'postgres.'+ref);
 assert.equal(config.ssl.rejectUnauthorized,true);
 for(const wrong of [{CV_STAGING_REF:'rpcktfgokbtqfgwiavlt'},{CV_STAGING_REF:''},
   {CV_STAGING_POOLER:'db.rpcktfgokbtqfgwiavlt.supabase.co'},
   {CV_STAGING_POOLER:env.CV_STAGING_POOLER+'.example.invalid'},{CV_STAGING_POOLER:'aws-0-us-west-1.pooler.supabase.com'},
   {CV_STAGING_DB_PASSWORD:'do-not-use'},{CV_STAGING_PUBLISHABLE_KEY:'other'},{PGHOST:'other'},{DATABASE_URL:'other'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'}])
   assert.throws(()=>connection({...env,...wrong}));
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'cv-stage-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 for(const file of ['assets','vendor',...fs.readdirSync('.').filter(n=>/\.(js|css|html)$/.test(n))])
   fs.cpSync(file,path.join(cwd,file),{recursive:true});
 // Exercise both builds using only fixture settings, even in the DB shell.
 const base=Object.fromEntries(Object.entries(process.env).filter(([name])=>/^(path|systemroot|temp|tmp)$/i.test(name)));
 const build=(args,settings)=>execFileSync(process.execPath,[path.resolve('build.cjs'),...args],
  {cwd,env:{...base,...settings},stdio:'pipe'});
 const read=(name,dir='dist-staging')=>fs.readFileSync(path.join(cwd,dir,name),'utf8');
 build([],{CV_TEST_TOOLS:'1'});
 const original=['index.html','_headers','test-tools.js','account.js'].map(n=>read(n,'dist'));
 const prod=original[0].match(/supabaseAnonKey: '([^']+)'/)[1];
 const key='sb_publishable_'+'a'.repeat(31);
 const opts={CV_STAGING_REF:ref,CV_STAGING_PUBLISHABLE_KEY:key,CV_STAGING_TURNSTILE_SITE_KEY:'1x00000000000000000000AA'};
 const stage=['--staging'];
 assert.throws(()=>build([],opts));
 for(const wrong of [{CV_STAGING_PUBLISHABLE_KEY:''},{CV_STAGING_PUBLISHABLE_KEY:'sb_secret_placeholder'},
   {CV_STAGING_PUBLISHABLE_KEY:prod},{CV_STAGING_REF:'other'},{CV_TEST_TOOLS:'1'},
   {CV_STAGING_DB_PASSWORD:'fixture'},{CV_STAGING_POOLER:env.CV_STAGING_POOLER},{CV_STAGING_TURNSTILE_SITE_KEY:'private'}]){
   assert.throws(()=>build(stage,{...opts,...wrong}));
 }
 build(stage,opts);
 const page=read('index.html'),headers=read('_headers');
 const web=['--staging-https'];
 assert.throws(()=>build(web,opts));
 assert.throws(()=>build(web,{...opts,CV_STAGING_TURNSTILE_SITE_KEY:''}));
 build(web,{...opts,CV_STAGING_TURNSTILE_SITE_KEY:'0x'+'a'.repeat(22)});
 const remote=f=>read(f,'dist-staging-https');
 assert.match(remote('account.js'),/https:\/\/cup-vision-staging\.unkn0wn-games\.workers\.dev/);
 assert.doesNotMatch(remote('account.js'),/localhost/);
 for(const f of ['index','terms','about','privacy','contact']){
   assert.match(remote(f+'.html'),/body::after,dialog\[open\]::after/);
   assert.match(remote(f+'.html'),/noindex/);
 }
 const rules=JSON.parse(remote('worker-headers.json'));
 assert.ok(rules['Content-Security-Policy'].includes(ref));
 assert.doesNotMatch(remote('index.html')+remote('_headers'),/rpcktfgokbtqfgwiavlt|cupvision-v4-room|cupvision-v6-mm-hub/);
 assert.equal(read('index.html'),page);
 assert.ok(page.includes(key)&&page.includes('https://'+ref+'.supabase.co'));
 assert.ok(page.includes('cv-stage-v4-room-')&&page.includes('cv-stage-v6-mm-hub'));
 assert.ok(read('account.js').includes('http://localhost:43120'));
 assert.doesNotMatch(page,/google-site-verification|cupvision-v4-room|cupvision-v6-mm-hub|sb-cupvision|test-tools/);
 for(const protocol of ['wss','https'])assert.ok(headers.includes(protocol+'://'+ref+'.supabase.co'));
 assert.ok(headers.includes('challenges.cloudflare.com'));
 for(const [,body] of page.matchAll(/<script>([\s\S]*?)<\/script>/g)){
   assert.ok(headers.includes("'sha256-"+createHash('sha256').update(body).digest('base64')+"'"));
 }
 assert.deepEqual(['index.html','_headers','test-tools.js','account.js'].map(n=>read(n,'dist')),original);
 for(const name of fs.readdirSync(path.join(cwd,'dist-staging'),{recursive:true})){
   assert.doesNotMatch(name,/\.(sql|cjs|env|key|pem)$/);
   if(fs.statSync(path.join(cwd,'dist-staging',name)).isFile()){
     const content=read(name);
     assert.doesNotMatch(content,/rpcktfgokbtqfgwiavlt|unkn0wn-games\.workers\.dev/);
     assert.ok(!content.includes(prod));
   }
 }
});

test('anonymous sign-in must be explicitly available and the CLI rejects unsafe arguments',()=>{
 const {anonymousEnabled}=require('../tools/staging-site.cjs');
 const valid={external:{anonymous_users:true},disable_signup:false};
 assert.equal(anonymousEnabled(valid),true);
 for(const invalid of [null,{}, {...valid,disable_signup:true},{...valid,external:{anonymous:true}},
    {...valid,external:{anonymous_users:false}}])assert.equal(anonymousEnabled(invalid),false);
 for(const args of [['install'],['install','rpcktfgokbtqfgwiavlt'],['plan','unexpected']]){
   const r=require('node:child_process').spawnSync(process.execPath,['tools/staging-db.cjs',...args],{encoding:'utf8'});
   assert.equal(r.status,1);
   assert.match(r.stderr,/Choose plan/);
   assert.equal(r.stdout,'');
 }
});

test('real staging CLI accepts only the exact argument count and stops before connecting',()=>{
 const run=(args,project=ref)=>require('node:child_process').spawnSync(process.execPath,
  ['tools/staging-db.cjs',...args],{encoding:'utf8',timeout:6000,env:{
    CV_STAGING_REF:project,CV_STAGING_POOLER:'aws-1-ap-northeast-1.pooler.supabase.com'}});
 for(const args of [['plan'],['check'],['install',ref]]){
   const r=run(args);
   assert.equal(r.status,1);
   assert.match(r.stderr,/Interactive terminal required/);
   assert.ok(r.stdout.includes(ref));
 }
 for(const args of [[],['install'],['install',ref,'extra'],['install','wrong'],['install','rpcktfgokbtqfgwiavlt'],
    ['check','extra'],['plan','extra'],['unknown']]){
   const r=run(args);
   assert.equal(r.status,1);
   assert.match(r.stderr,/Choose plan/);
   assert.equal(r.stdout,'');
 }
 for(const project of ['wrong','rpcktfgokbtqfgwiavlt','']){
   const r=run(['install',ref],project);
   assert.equal(r.status,1);
   assert.match(r.stderr,/CONFIG Check staging/);
   assert.equal(r.stdout,'');
 }
});

test('database diagnostics classify failures and suppress arbitrary text and codes',()=>{
 const {diagnostic}=require('../tools/staging-db.cjs');
 for(const [code,phase,expected] of [['ENOTFOUND','connect','DNS'],['ECONNREFUSED','connect','TCP'],
  ['SELF_SIGNED_CERT_IN_CHAIN','connect','TLS'],['ERR_TLS_CERT_ALTNAME_INVALID','connect','TLS'],
  ['28P01','connect','AUTH'],['42501','verify','DB_PERMISSION'],['42601','security','SQL'],
  ['marker','config','CONFIG'],['marker','verify','VERIFY']]){
   const output=diagnostic({message:'postgres://marker@example.invalid',code},phase);
   assert.ok(output.startsWith(expected+' '));
   assert.doesNotMatch(output,/marker|postgres:|example.invalid/);
 }
 assert.match(diagnostic({message:'Staging checks failed: rls, rpc_acl, marker'},'verify'),/rls, rpc_acl$/);
});
