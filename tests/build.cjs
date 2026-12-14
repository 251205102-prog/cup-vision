const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');

test('Workers headers match actual scripts and a release after a test build is clean',t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'cv-build-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  for(const file of ['assets','vendor',...fs.readdirSync('.').filter(n=>/\.(js|css|html)$/.test(n))]){
    fs.cpSync(file,path.join(cwd,file),{recursive:true,filter:n=>!n.includes('node_modules')});
  }
  const build=(flag,sitekey='',publicSettings={})=>execFileSync(process.execPath,[path.resolve('build.cjs')],{
    cwd,env:{...process.env,CV_CONTACT_EMAIL:'',...publicSettings,CV_TEST_TOOLS:flag,CV_TURNSTILE_SITE_KEY:sitekey},stdio:'pipe'});
  const dist=path.join(cwd,'dist');
  const read=file=>fs.readFileSync(path.join(dist,file),'utf8');
  for (const flag of ['1','']) {
    build(flag);
    const html=read('index.html'), headers=read('_headers');
    assert.equal(html.includes('initTestTools'),!!flag);
    for(const asset of ['operations.js','operations.css','account.js']) assert.ok(read(asset).length);
    assert.equal(html.includes('enableTrace:'),!!flag);
    if(flag) assert.match(read('test-tools.js'),/cv_net_debug/);
    assert.equal(fs.existsSync(path.join(dist,'test-tools.js')),!!flag);
    assert.doesNotMatch(html,/<script[^>]*src="https?:/);
    assert.doesNotMatch(headers,/script-src[^;]*(unsafe-inline|unsafe-eval)/);
    assert.match(headers,/^\/\*\n  Content-Security-Policy:/);
    for(const [,body] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)){
      const digest=createHash('sha256').update(body).digest('base64');
      assert.ok(headers.includes("'sha256-"+digest+"'"));
    }
    for(const [,src] of html.matchAll(/<(?:script|link|img)\b[^>]*?(?:src|href)="([^"]+)"/gi)) read(src);
    assert.equal(fs.readdirSync(dist,{recursive:true}).some(n=>/\.(sql|json|env|pem|key|map)$/i.test(n)),false);
  }
  assert.doesNotMatch(read('_headers'),/challenges\.cloudflare/);
  for(const key of ['terms','privacy','about','contact']){
    const page=read(key+'.html');
    assert.match(page,/<html lang="ja">/);
    assert.doesNotMatch(page,/account.js|createClient|turnstile\.render|sb-cupvision/);
    for(const [,src] of page.matchAll(/(?:src|href)="\/([^"#?]+)/g))read(src);
  }
  assert.doesNotMatch(read('contact.html'),/mailto:/);
  assert.match(read('contact.html'),/窓口は準備中/);
  assert.match(read('terms.html'),/Ver. 1\.0/);
  // Stale private settings must never enter the published assets.
  build('','',{CV_CONTACT_EMAIL:'help@example.invalid',CV_OPERATOR_NAME:'private-marker-1',
    CV_OPERATOR_ADDRESS:'private-marker-2',CV_OPERATOR_REPRESENTATIVE:'private-marker-3'});
  for(const file of fs.readdirSync(dist,{recursive:true})){
    const asset=path.join(dist,file);
    if(fs.statSync(asset).isFile())assert.equal(fs.readFileSync(asset).includes('private-marker-'),false,file);
  }
  for(const file of ['contact.html','privacy.html']){
    const section=read(file).match(/<section id="operator">([\s\S]*?)<\/section>/)[1];
    for(const phrase of ['Unkn0wn Games','屋号','個人情報保護法第32条','ご本人からの求め','運営者個人の氏名と住所','遅滞なく','運営者情報の開示請求'])
      assert.ok(section.includes(phrase),file+' '+phrase);
    assert.match(section,/href="(?:\/contact\.html)?#desk"/);
  }
  assert.match(read('contact.html'),/href="mailto:help@example.invalid"/);
  assert.doesNotMatch(read('contact.html'),/窓口は準備中/);
  assert.throws(()=>build('','',{CV_CONTACT_EMAIL:'bad@example.invalid?bcc=other'}),/Invalid public/);
  const sitekey='1x00000000000000000000AA';
  build('1',sitekey);
  assert.ok(read('index.html').includes(sitekey));
  for(const kind of ['script','frame','connect'])
    assert.match(read('_headers'),new RegExp(kind+'-src[^;]*https://challenges\\.cloudflare\\.com'));
  assert.throws(()=>build('','not-a-site-key'),/public Turnstile/);
  const entry=path.join(cwd,'index.html');
  const source=fs.readFileSync(entry,'utf8');
  fs.writeFileSync(entry,source.replace(/supabaseAnonKey:.*$/m,"supabaseAnonKey: 'not-a-public-key'"));
  assert.throws(()=>build(''),/publishable or anon key/);
  fs.writeFileSync(entry,source);
  fs.appendFileSync(path.join(cwd,'vendor','peerjs-1.5.4.min.js'),' ');
  assert.throws(()=>build(''),/integrity mismatch/);
});
