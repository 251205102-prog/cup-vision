'use strict';
// Offline-only, no deploy/API/login. Run from a git checkout with both pinned commits.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const versions={
  previous:['c3201e1e1274887790fe215048aeccf30a2e1913','7b3fd41cf3b173234b05833f5d9c9c5beaa02f08'],
  current:['feb075568ed9b31c27618d12ebe0670fa9e83d3f','1329cc5b854562ee7dee6576dc63c5de3cdb6626']
};
const worker='cup-vision-staging', origin='https://cup-vision-staging.unkn0wn-games.workers.dev';
const ref='ogoisztrzwhmkqdzoczg', dist='dist-staging-https';
const read=f=>fs.readFileSync(f), write=(f,b)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,b,{flag:'wx',mode:0o600});};
const hash=b=>createHash('sha256').update(b).digest('hex');
const inputEnv={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:os.devNull};
const git=(args,input)=>execFileSync('git',args,{env:inputEnv,stdio:['pipe','pipe','pipe'],input,maxBuffer:64*1024*1024});
function extract(root,[sha,tree],fixture){
  if(!fixture)assert.equal(git(['rev-parse','--verify',sha+'^{tree}']).toString().trim(),tree);
  const entries=git(['ls-tree','-r','-z',tree]).toString().split('\0').filter(Boolean).map(line=>{
    const m=/^100644 blob ([a-f0-9]{40})\t([a-zA-Z0-9_./-]+)$/.exec(line);
    assert(m&&m[2].split('/').every(p=>p && p!=='.' && p!=='..' && p!=='.git'));
    return [m[1],m[2]];
  });
  const batch=git(['cat-file','--batch'],entries.map(e=>e[0]+'\n').join(''));
  let at=0;
  for(const [id,file] of entries){
    const end=batch.indexOf(10,at);assert(end>at);
    const [got,type,num]=batch.subarray(at,end).toString().split(' ');
    assert.equal(got,id);assert.equal(type,'blob');
    const content=batch.subarray(end+1,end+1+Number(num));
    assert.equal(createHash('sha1').update('blob '+content.length+'\0').update(content).digest('hex'),id);
    write(path.join(root,file),content);
    at=end+content.length+2;
  }
  assert.equal(batch.length,at);
}
function walk(root,dir=''){
  const result={};
  for(const e of fs.readdirSync(path.join(root,dir),{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    const rel=dir+e.name;
    if(e.isDirectory())Object.assign(result,walk(root,rel+'/'));
    else{assert(e.isFile());result[rel]=read(path.join(root,rel));}
  }
  return result;
}
const digest=obj=>Object.fromEntries(Object.keys(obj).sort().map(k=>[k,hash(obj[k])]));
const val=(s,from,to)=>{assert.equal(s.split(from).length,2);return s.replace(from,()=>to);};
const cspHashes=html=>Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g),m=>"'sha256-"+createHash('sha256').update(m[1]).digest('base64')+"'");
function create(root,revision,fixture,env){
  extract(root,revision,fixture);
  execFileSync(process.execPath,['build.cjs','--staging-https'],{cwd:root,env,stdio:'pipe'});
  const files=walk(path.join(root,dist));
  for(const [k,b] of Object.entries(files)){
    assert(!/test-tools|\.sql$|\.env/.test(k));assert(!b.includes('rpcktfgokbtqfgwiavlt')&&!b.includes('cup-vision.unkn0wn-games.workers.dev'));
  }
  assert(files['index.html'].includes(ref+'.supabase.co')&&files['account.js'].includes(origin));
  assert(files['index.html'].includes('cv-stage-v6-mm-hub')&&files['index.html'].includes('cv-stage-v4-room-'));
  const w=walk(path.join(root,'staging-worker'));
  delete w['gate.test.mjs'];
  const cfg=JSON.parse(w['wrangler.jsonc']);assert.equal(cfg.name,worker);
  assert.equal(cfg.preview_urls,false);assert.equal(cfg.workers_dev,true);
  assert.deepEqual(cfg.assets,{directory:'../'+dist,binding:'ASSETS',run_worker_first:true,html_handling:'none',not_found_handling:'none'});
  assert(w['gate.mjs'].includes(origin));return {files,w};
}
function packages(old,cur){
  const a=old.files,b=cur.files;
  assert.deepEqual(digest(old.w),digest(cur.w));
  assert.deepEqual(Object.keys(a).sort(),Object.keys(b).sort());
  assert.deepEqual(Object.keys(a).filter(k=>!a[k].equals(b[k])).sort(),
    ['_headers','account.js','index.html','operations.js','worker-headers.json']);
  const bridge={...a},candidate={...b};
  let html=b['index.html'].toString();
  const refs={};
  for(const key of ['account','operations']){
    const p=key+'.js', name=key+'.'+hash(b[p])+'.js';
    refs[p]=name;bridge[name]=candidate[name]=b[p];candidate[p]=a[p];
    html=key==='account'?val(html,'src="account.js"','src="'+name+'"'):val(html,"import('./operations.js')","import('./"+name+"')");
  }
  const before=cspHashes(b['index.html'].toString()),after=cspHashes(html);
  assert(before.length>0&&after.length===before.length);
  candidate['index.html']=Buffer.from(html);
  for(const k of ['_headers','worker-headers.json']){
    let s=b[k].toString();
    for(let i=0;i<before.length;i++)s=val(s,before[i],after[i]);
    candidate[k]=Buffer.from(s);
  }
  for(const item of [bridge,candidate]){
    const policy=JSON.parse(item['worker-headers.json'])['Content-Security-Policy'];
    assert(item['_headers'].includes(policy));
    for(const h of cspHashes(item['index.html'].toString()))assert(policy.includes(h));
    for(const [key,hashed] of Object.entries(refs)){
      assert(item[key].equals(a[key])&&item[hashed].equals(b[key]));
    }
  }
  return {bridge,candidate,refs};
}
function run(){
  const [mode,folder]=process.argv.slice(2);
  assert(process.argv.length===4&&['--fixture','--prepare','--verify','--verify-fixture'].includes(mode));
  const fixture=mode.endsWith('fixture'),verify=mode.startsWith('--verify');
  const out=path.resolve(folder);
  if(verify)assert(fs.lstatSync(out).isDirectory());else assert(!fs.existsSync(out));
  const env={CV_STAGING_REF:ref,CV_STAGING_PUBLISHABLE_KEY:fixture?'sb_publishable_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa':process.env.CV_STAGING_PUBLISHABLE_KEY,
    CV_STAGING_TURNSTILE_SITE_KEY:fixture?'0xaaaaaaaaaaaaaaaaaaaaaa':process.env.CV_STAGING_TURNSTILE_SITE_KEY};
  if(!fixture){
    assert.equal(process.env.CV_STAGING_REF,ref);
    assert(env.CV_STAGING_PUBLISHABLE_KEY&&env.CV_STAGING_TURNSTILE_SITE_KEY);
    assert(!/^sb_publishable_a+$/.test(env.CV_STAGING_PUBLISHABLE_KEY)&&!/^0xa+$/.test(env.CV_STAGING_TURNSTILE_SITE_KEY));
  }
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cv14-'));
  try{
    const old=create(path.join(tmp,'old'),versions.previous,fixture,env),cur=create(path.join(tmp,'new'),versions.current,fixture,env);
    const {bridge,candidate,refs}=packages(old,cur);
    const generated={};
    for(const [phase,files] of Object.entries({bridge,candidate})){
      for(const [p,b] of Object.entries(files))generated[phase+'/'+dist+'/'+p]=b;
      for(const [p,b] of Object.entries(cur.w))generated[phase+'/staging-worker/'+p]=b;
    }
    const manifest={schema:1,classification:fixture?'SYNTHETIC':'OFFLINE_BUILD_ONLY',deployed:false,releaseApproved:false,worker,origin,ref,versions,
      tool:hash(read(__filename)),oldBaseline:digest(old.files),rawBuild:digest(cur.files),refs,packages:digest(generated)};
    const bytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
    generated['evidence.json']=bytes;
    if(verify)assert.deepEqual(digest(walk(out)),digest(generated));
    else{fs.mkdirSync(out,{mode:0o700});for(const [p,b] of Object.entries(generated))write(path.join(out,p),b);}
    console.log(JSON.stringify({mode,classification:manifest.classification,worker,count:Object.keys(bridge).length,sha256:hash(bytes),deployed:false,releaseApproved:false}));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
try{run();}catch{console.error('STOP: unverified inputs, source, staging build or output. No deployment.');process.exitCode=1;}
