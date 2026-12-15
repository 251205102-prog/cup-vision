'use strict';
const {ref}=require('./staging-db.cjs');
const fs=require('node:fs');
const path=require('node:path');
const {createServer}=require('node:http');
const {execFileSync}=require('node:child_process');
const localOrigin='http://localhost:43120';
const httpsOrigin='https://cup-vision-staging.unkn0wn-games.workers.dev';
function mark(page){
  return page.replace('</head>',`<style>
  body::after,dialog[open]::after{content:"STAGING";position:fixed;right:4px;
    bottom:max(3px,env(safe-area-inset-bottom));z-index:2147483647;pointer-events:none;
    font:700 10px/1.4 system-ui;letter-spacing:.08em;background:#231708;color:#ffb35a;
    padding:1px 6px;border-radius:4px;box-shadow:0 0 0 1px #ff912c}
  </style></head>`).replace('<title>','<meta name="robots" content="noindex,nofollow"><title>[STAGING] ');
}
const host=ref+'.supabase.co';
const root=path.join(__dirname,'..');

function config(env,prodKey,https=false){
  const origin=https?httpsOrigin:localOrigin;
  if(https && !/^0x[\w-]{20,24}$/.test(env.CV_STAGING_TURNSTILE_SITE_KEY||''))
    throw Error('HTTPS staging requires a dedicated Turnstile Site Key. Never enter a Secret Key.');
  const key=env.CV_STAGING_PUBLISHABLE_KEY;
  if(env.CV_STAGING_REF!==ref || !/^sb_publishable_[a-zA-Z0-9_-]{24,80}$/.test(key) || key===prodKey
    || env.CV_TEST_TOOLS || env.CV_TURNSTILE_SITE_KEY || env.CV_CONTACT_EMAIL
    || env.CV_STAGING_DB_PASSWORD || env.CV_STAGING_POOLER || env.NODE_TLS_REJECT_UNAUTHORIZED==='0'
    || Object.keys(env).some(k=>/^(PG[A-Z_]|DATABASE_URL$|CV_ADMIN_KEY$|CV_ISOLATED_REF$|SUPABASE_)/i.test(k)&&env[k]))
    throw Error('Check CV_STAGING_REF and staging public key. Use a separate shell for staging.');
  return {host,mark,sitekey:env.CV_STAGING_TURNSTILE_SITE_KEY||'',
    index(html){
      const result=mark(html).replace('https://rpcktfgokbtqfgwiavlt.supabase.co','https://'+host)
        .replace(prodKey,key).replace(/ *<meta name="google-site-verification".*\n/,'')
        .replace('<span id="homeSyncBadge"', '<strong class="pill">STAGING ・ 架空データ専用</strong><span id="homeSyncBadge"')
        .replaceAll('sb-cupvision-tab2-auth','sb-cv-stage-tab2')
        .replace('cupvision-v4-room-','cv-stage-v4-room-')
        .replace('cupvision-v6-mm-hub-global','cv-stage-v6-mm-hub');
      if(!result.includes("supabaseUrl: 'https://"+host+"'")||!result.includes("supabaseAnonKey: '"+key+"'")
         ||!result.includes('cv-stage-v4-room-')||!result.includes('cv-stage-v6-mm-hub')||result.includes(prodKey))
        throw Error('Check staging replacements');
      return result;
    },
    account(js){
      const result=js.replace('https://cup-vision.unkn0wn-games.workers.dev',origin)
        .replace('sb-cupvision-main-auth','sb-cv-stage-main');
      if(!result.includes("const origin='"+origin+"'"))throw Error('Check OAuth origin');
      return result;
    }
  };
}
function serve(){
  const dir=path.join(root,'dist-staging');
  const headers=Object.fromEntries(fs.readFileSync(path.join(dir,'_headers'),'utf8').trim().split('\n').slice(1)
    .map(line=>{const i=line.indexOf(':');return [line.slice(0,i).trim(),line.slice(i+1).trim()];}));
  const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.webp':'image/webp'};
  const files=new Map();
  for(const name of fs.readdirSync(dir,{recursive:true})){
    const type=types[path.extname(name)];
    if(type)files.set('/'+name.split(path.sep).join('/'),{type,data:fs.readFileSync(path.join(dir,name))});
  }
  const server=createServer((req,res)=>{
    const pathname=req.url.split('?')[0];
    const asset=files.get(pathname==='/'?'/index.html':pathname);
    if(!asset || 'http://'+req.headers.host!==localOrigin || !['GET','HEAD'].includes(req.method))
      return res.writeHead(404).end();
    res.writeHead(200,{...headers,'Content-Type':asset.type,'Cache-Control':'no-store','X-Robots-Tag':'noindex'});
    res.end(asset.data);
  });
  server.on('error',()=>{console.error('Check local port 43120');process.exitCode=1;});
  return server.listen(43120,'127.0.0.1',()=>console.log('CUP-VISION-Staging only',localOrigin+'/'));
}
function anonymousEnabled(settings){
  return settings?.external?.anonymous_users===true && settings.disable_signup===false;
}
async function start(){
  const web=process.argv[2]==='--https';
  if(process.argv.length!==(web?3:2))throw Error();
  execFileSync(process.execPath,['build.cjs',web?'--staging-https':'--staging'],{cwd:root,stdio:'inherit'});
  // Opaque publishable keys carry no project claim. Check against only the
  // pinned staging Auth endpoint before opening the local listener.
  const r=await fetch('https://'+host+'/auth/v1/settings',{headers:{apikey:process.env.CV_STAGING_PUBLISHABLE_KEY},
    redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!r.ok || !anonymousEnabled(await r.json()))throw Error();
  if(web)console.log('HTTPS staging build ready. Not deployed.',httpsOrigin);
  else serve();
}
if(require.main===module)start().catch(()=>{
  console.error('STOP. Check staging build, publishable key, anonymous sign-ins and network.');
  process.exitCode=1;
});
module.exports={config,serve,anonymousEnabled,httpsOrigin};
