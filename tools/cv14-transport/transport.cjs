'use strict';
const {chromium}=require('playwright');
const http=require('node:http');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const stageVendor=require('node:path').join(__dirname,'peerjs-1.5.4.min.js');
const STUN=['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302','stun:stun2.l.google.com:19302'];
const option=process.argv[2]||'local';
const wait=(ms,work)=>Promise.race([work,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('TIMEOUT')),ms);timer.unref();})]);
const srv=http.createServer((req,res)=>{
 const page=req.url==='/';
 if(!page&&req.url!=='/peer.js'){res.writeHead(404).end();return;}
 res.writeHead(200,{'Content-Type':page?'text/html; charset=utf-8':'application/javascript','Cache-Control':'no-store',
  'Content-Security-Policy':"default-src 'self'; connect-src 'self' https://0.peerjs.com wss://0.peerjs.com; script-src 'self'"});
 res.end(page?'<!doctype html><title>CV14 isolated local transport fixture</title><script src="/peer.js"></script>':fs.readFileSync(stageVendor));
});
async function main(){
 await new Promise((ok)=>srv.listen(0,'127.0.0.1',ok));
 const origin='http://127.0.0.1:'+srv.address().port;
 // New account-free Playwright process, never attaches to the user's logged-in browser session.
 const browser=await chromium.launch({channel:'chrome',headless:true,timeout:12000});
 try{
  const ctx=await Promise.all([browser.newContext({serviceWorkers:'block'}),browser.newContext({serviceWorkers:'block'})]);
  await Promise.all(ctx.map(c=>c.route('**/*',r=>{
   const u=new URL(r.request().url());
   return u.origin===origin || (option==='peer' && u.origin==='https://0.peerjs.com')?r.continue():r.abort();
  })));
  await Promise.all(ctx.map(c=>c.routeWebSocket(/.*/, ws=>{
   const u=new URL(ws.url());
   if(option==='peer' && u.origin==='wss://0.peerjs.com' && u.pathname==='/peerjs') ws.connectToServer();
   else ws.close({code:1008,reason:'not part of probe'});
  })));
  const pages=await Promise.all(ctx.map(c=>c.newPage()));
  await Promise.all(pages.map(p=>p.goto(origin,{timeout:8000})));
  const [a,b]=pages;
  assert.notEqual(a.context(),b.context());
  await a.evaluate(()=>localStorage.setItem('probe-only-a','present'));
  assert.equal(await b.evaluate(()=>localStorage.getItem('probe-only-a')),null);
  console.log(JSON.stringify({browser:browser.version(),contexts:2,isolatedLocalStorage:true}));
  if(option==='local'){
   // Node transfers synthetic SDP privately, separating ICE/data channel from all remote signaling.
   await Promise.all(pages.map(p=>p.evaluate(()=>{
    globalThis.pc=new RTCPeerConnection({iceServers:[]});
    globalThis.gather=()=>new Promise(ok=>{
     if(pc.iceGatheringState==='complete')return ok();
     pc.addEventListener('icegatheringstatechange',function handler(){
      if(pc.iceGatheringState==='complete'){pc.removeEventListener('icegatheringstatechange',handler);ok();}
     });
    });
   })));
   await b.evaluate(()=>{pc.ondatachannel=({channel})=>{channel.onmessage=({data})=>channel.send(data==='cv14-ping'?'cv14-pong':'bad');};});
   const offer=await wait(8000,a.evaluate(async()=>{globalThis.dc=pc.createDataChannel('synthetic');await pc.setLocalDescription(await pc.createOffer());await gather();return pc.localDescription.toJSON();}));
   const answer=await wait(8000,b.evaluate(async d=>{await pc.setRemoteDescription(d);await pc.setLocalDescription(await pc.createAnswer());await gather();return pc.localDescription.toJSON();},offer));
   const echo=await wait(8000,a.evaluate(async d=>{
    await pc.setRemoteDescription(d);
    return new Promise(ok=>{dc.onmessage=e=>ok(e.data==='cv14-pong');const send=()=>dc.send('cv14-ping');
       if(dc.readyState==='open')send();else dc.onopen=send;});
   },answer));
   const states=await Promise.all(pages.map(p=>p.evaluate(()=>pc.iceConnectionState)));
   assert.equal(echo,true);
   console.log(JSON.stringify({probe:'same-host-no-stun-no-signaling',contexts:2,states,echo}));
  }else if(option==='stun'){
   const results=await Promise.all(pages.map(p=>p.evaluate(urls=>new Promise(async ok=>{
    const pc=new RTCPeerConnection({iceServers:[{urls}]}), types=new Set();
    const end=()=>{const v={types:[...types].sort(),gathering:pc.iceGatheringState};pc.close();ok(v);};
    const timer=setTimeout(end,7500);
    pc.onicecandidate=({candidate})=>{if(candidate?.type)types.add(candidate.type);else if(!candidate){clearTimeout(timer);end();}};
    pc.createDataChannel('gather-only');await pc.setLocalDescription(await pc.createOffer());
   }),STUN)));
   console.log(JSON.stringify({probe:'stun-gathering-only',contexts:2,results}));
  }else if(option==='peer'){
   // One ephemeral anonymous registration per context, communicating only with each other.
   // No game namespace, authentication material, or current user session.
   const states=await Promise.all(pages.map(p=>p.evaluate(()=>new Promise(ok=>{
      globalThis.syntheticPeer=new Peer({config:{iceServers:[]}});
      const safe=new Set(['network','socket-error','socket-closed','server-error','disconnected','browser-incompatible','ssl-unavailable']);
      const t=setTimeout(()=>ok({signal:'timeout'}),9000);
      syntheticPeer.on('open',id=>{clearTimeout(t);ok({signal:'open',id});});
      syntheticPeer.on('error',e=>{clearTimeout(t);ok({signal:safe.has(e.type)?e.type:'other-error'});});
   }))));
   if(states.some(s=>s.signal!=='open')){
     console.log(JSON.stringify({probe:'peerjs-cloud-signaling',signals:states.map(s=>s.signal),dataChannel:'not attempted'}));
     return;
   }
   await b.evaluate(()=>syntheticPeer.on('connection',c=>c.on('data',v=>{if(v==='cv14-ping')c.send('cv14-pong');})));
   const ping=await a.evaluate(peerId=>new Promise(ok=>{
     const c=syntheticPeer.connect(peerId,{reliable:true});
     const t=setTimeout(()=>ok(c.open?'no-echo':'no-data-open'),9000);
     c.on('open',()=>c.send('cv14-ping'));c.on('error',()=>{clearTimeout(t);ok('data-error');});
     c.on('data',v=>{if(v==='cv14-pong'){clearTimeout(t);ok('echo');}});
   }),states[1].id);
   console.log(JSON.stringify({probe:'peerjs-cloud-signaling',signals:states.map(s=>s.signal),dataChannel:ping}));
  }else throw Error('UNKNOWN_PROBE');
 } finally {await browser.close();}
}
main().catch(e=>{console.error('PROBE_STOPPED '+(e.message.includes('Executable')?'BROWSER_MISSING':e.message.includes('TIMEOUT')?'TIMEOUT':'LAUNCH_OR_RUNTIME'));process.exitCode=1;}).finally(()=>srv.close());
