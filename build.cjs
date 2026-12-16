// Publish only the game. Fail the build on a missing local resource.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const hash = (algorithm, data) => algorithm+'-'+createHash(algorithm).update(data).digest('base64');
let html = fs.readFileSync('index.html','utf8').replace(/\r\n?/g,'\n');
// Catch accidental use of a privileged key without printing any credential.
const key=html.match(/\bsupabaseAnonKey:\s*['"]([^'"]*)['"]/);
function publicKey(value) {
  if (!value || value.startsWith('sb_publishable_')) return true;
  try {
    return JSON.parse(Buffer.from(value.split('.')[1],'base64url')).role==='anon';
  } catch { return false; }
}
if (!key || !publicKey(key[1])) throw Error('Use only a Supabase publishable or anon key');
const web=process.argv[2]==='--staging-https';
const stage=(web||process.argv[2]==='--staging') ? require('./tools/staging-site.cjs').config(process.env,key[1],web) : null;
if(!stage && (process.argv[2]||Object.keys(process.env).some(k=>k.startsWith('CV_STAGING_'))))
  throw Error('Use node build.cjs --staging in a separate staging shell');
const output=web?'dist-staging-https':stage?'dist-staging':'dist';
const host=stage?.host||'rpcktfgokbtqfgwiavlt.supabase.co';
if(stage)html=stage.index(html);
const sitekey=(stage?.sitekey??process.env.CV_TURNSTILE_SITE_KEY??'').trim();
if (sitekey && !/^(?:0x[\w-]{20,24}|[123]x0{20}A[AB])$/.test(sitekey))
  throw Error('Expected a public Turnstile site key. Check the widget Site Key, never the Secret Key.');
html=html.replace('/* TURNSTILE_SITE_KEY */ ""',JSON.stringify(sitekey));
const challenge=sitekey ? ' https://challenges.cloudflare.com' : '';
if (process.env.CV_TEST_TOOLS === '1') {
  html = html.replace('<!-- TEST_TOOLS_SCRIPT -->','<script src="test-tools.js"></script>')
    .replace('// TEST_TOOLS_INIT',`rankReady.then(() => {
        if (RankedService.backend !== 'supabase') return;
        return initTestTools({
          uid:RankedService.profile.userId, rpc:chatRpc, openPanel, byId, solo, updateBestBadges,
          enableTrace:fn=>{tracePacket=fn;},
          primary:!IS_AUTOSEARCH_TAB, rankStorage, keys:{
            cpu:[cpuRecordKey], vision:[HS_NORMAL_KEY,HS_HAZARD_KEY,LEGACY_HS_KEY],
            ranked:[RANK_PROFILE_KEY,RANK_SETTLED_KEY,RANK_ACTIVE_KEY]
          }
        });
      }).catch(()=>console.warn('テスト機能を初期化できませんでした。'));`);
}
const pages = require('./public-pages.cjs')(html);
const files = new Set(['index.html',...pages.keys(),'public.css','public.js','operations.js','operations.css','vendor/peerjs.LICENSE','vendor/supabase.LICENSE']);
const allowed = new Set(['account.js','integrity.js','cpu.js','ranks.js','tower.js','tunnel.js','skins.js','motion.js','vision.css',
  'vendor/peerjs-1.5.4.min.js','vendor/supabase-2.120.0.js']);
if (process.env.CV_TEST_TOOLS === '1') allowed.add('test-tools.js');
for (const [tag,src] of html.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)="([^"]+)"[^>]*>/gi)) {
  if (!allowed.has(src) && !/^assets\/[\w-]+\.webp$/.test(src))
    throw Error('Unexpected static resource: '+src);
  if (src.startsWith('vendor/') && !tag.includes('integrity="'+hash('sha384',fs.readFileSync(src))+'"'))
    throw Error('Vendor integrity mismatch: '+src);
  files.add(src);
}
const inline = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g),m=>"'"+hash('sha256',m[1])+"'");
const csp = [
  "default-src 'self'", "script-src 'self' "+inline.join(' ')+challenge,
  sitekey ? 'frame-src'+challenge : "frame-src 'none'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  `connect-src 'self' https://${host} wss://${host} https://0.peerjs.com wss://0.peerjs.com`+challenge,
  "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"
].join('; ');
const headers = `/*
  Content-Security-Policy: ${csp}
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=()
`;
// Fail closed if a stale asset, SQL file, secret or symlink would be published.
function checkTree(dir='') {
  for (const entry of fs.readdirSync(path.join(output,dir),{withFileTypes:true})) {
    const name=dir+entry.name;
    if (entry.isDirectory()) checkTree(name+'/');
    else if (!entry.isFile() || !(files.has(name) || name==='_headers' || (web && name==='worker-headers.json') || name==='test-tools.js'))
      throw Error('Unexpected file in dist: '+name);
  }
}
fs.mkdirSync(output,{recursive:true});
if (fs.lstatSync(output).isSymbolicLink()) throw Error('Invalid dist');
checkTree();
if (!files.has('test-tools.js')) fs.rmSync(path.join(output,'test-tools.js'),{force:true});
for (const file of files) {
  const dest = path.join(output,file);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  if (file==='index.html') fs.writeFileSync(dest,html);
  else if(stage && file==='account.js') fs.writeFileSync(dest,stage.account(fs.readFileSync(file,'utf8')));
  else if(pages.has(file)) fs.writeFileSync(dest,stage?stage.mark(pages.get(file)):pages.get(file));
  else fs.copyFileSync(file,dest);
}
fs.writeFileSync(path.join(output,'_headers'),headers);
if(web){
  const policy=Object.fromEntries(headers.trim().split('\n').slice(1).map(line=>{
    const i=line.indexOf(':');
    return [line.slice(0,i).trim(),line.slice(i+1).trim()];
  }));
  fs.writeFileSync(path.join(output,'worker-headers.json'),JSON.stringify(policy));
}
if(stage){
  for(const file of [...files,'_headers']){
    const data=fs.readFileSync(path.join(output,file));
    if(['rpcktfgokbtqfgwiavlt',key[1],'cup-vision.unkn0wn-games.workers.dev'].some(value=>data.includes(value)))
      throw Error('Production reference in staging output');
  }
}
console.log('Built',output,...files,'_headers');
