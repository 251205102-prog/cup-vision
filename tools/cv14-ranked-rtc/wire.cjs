'use strict';
const assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const ORIGIN='http://localhost:3437';
let generation=0;
async function connect(pages){
 assert.equal(pages.length,2);
 assert.notEqual(pages[0].context(),pages[1].context());
 for(const p of pages) assert.equal(new URL(p.url()).origin,ORIGIN);
 const epoch=++generation;
 await Promise.all(pages.map(p=>p.evaluate(epoch=>{
  const previous=window.fixtureRtc;
  if(previous){previous.pc.onicecandidate=null;previous.dc.onmessage=null;previous.pc.close()}
  const pc=new RTCPeerConnection({iceServers:[]});
  const dc=pc.createDataChannel('cv14-isolated-ranked',{negotiated:true,id:0});
  const own={epoch,pc,dc,tx:0,rx:0,candidates:[],rejected:0};
  window.fixtureRtc=own;
  pc.onicecandidate=({candidate})=>{
   if(!candidate||window.fixtureRtc!==own)return;
   if(candidate.type!=='host'){own.rejected++;return}
   own.candidates.push(candidate.toJSON());
  };
  dc.onmessage=({data})=>{
   if(window.fixtureRtc!==own)return;
   const item=JSON.parse(data);
   if(item.epoch!==epoch||typeof item.channel!=='string'||item.channel.length>128)return;
   if(item.kind==='probe'){dc.send(JSON.stringify({epoch,kind:'ack',channel:item.channel}));return}
   if(item.kind==='ack'){own.ack=item.channel;return}
   if(item.kind!=='app')return;
   own.rx++;
   window.receiveSyntheticBroadcast?.(item.channel,item.payload);
  };
  window.fixtureRtcSend=(channel,payload)=>{
   if(window.fixtureRtc!==own||dc.readyState!=='open')return;
   dc.send(JSON.stringify({epoch,kind:'app',channel,payload}));own.tx++;
  };
 },epoch)));
 const local=async(p,k)=>p.evaluate(async({epoch,k})=>{
  const x=window.fixtureRtc;
  if(x.epoch!==epoch)throw Error('WIRE_EPOCH_CHANGED');
  const d=k==='offer'?await x.pc.createOffer():await x.pc.createAnswer();
  await x.pc.setLocalDescription(d);
  // Send the original SDP; only separately validated host candidates are sent.
  return {type:d.type,sdp:d.sdp.replace(/^a=(?:candidate:.*|end-of-candidates)\r?\n/gm,'')};
 },{epoch,k});
 const remote=(p,d)=>p.evaluate(({epoch,d})=>{
  const x=window.fixtureRtc;
  if(x.epoch!==epoch)throw Error('WIRE_EPOCH_CHANGED');
  return x.pc.setRemoteDescription(d);
 },{epoch,d});
 await remote(pages[1],await local(pages[0],'offer'));
 await remote(pages[0],await local(pages[1],'answer'));
 const deadline=Date.now()+8500;
 let candidateTotal=0, connected=false;
 while(Date.now()<deadline){
  const collected=await Promise.all(pages.map(p=>p.evaluate(epoch=>{
   const x=window.fixtureRtc;
   if(x.epoch!==epoch)throw Error('WIRE_EPOCH_CHANGED');
   return {list:x.candidates.splice(0),open:x.dc.readyState==='open',rejected:x.rejected};
  },epoch)));
  if(collected.some(x=>x.rejected>0))throw Error('WIRE_NONHOST_ICE');
  for(let i=0;i<2;i++){
   const list=collected[i].list;
   candidateTotal+=list.length;
   if(list.length)await pages[1-i].evaluate(async ({list,epoch})=>{
    const x=window.fixtureRtc;
    if(x.epoch!==epoch||!x.pc.remoteDescription)throw Error('WIRE_REMOTE_NOT_READY');
    for(const init of list){
     const c=new RTCIceCandidate(init);
     if(c.type!=='host')throw Error('WIRE_NONHOST_ICE');
     await x.pc.addIceCandidate(c);
    }
   },{list,epoch});
  }
  if(collected.every(x=>x.open)){connected=true;break}
  await sleep(100);
 }
 if(!connected)throw Error(candidateTotal?'WIRE_HOST_ICE_NOT_CONNECTED':'WIRE_NO_HOST_ICE');
 await Promise.all(pages.map((p,i)=>p.evaluate(({epoch,i})=>{
  window.fixtureRtc.dc.send(JSON.stringify({epoch,kind:'probe',channel:'w'+i}));
 },{epoch,i})));
 await Promise.all(pages.map((p,i)=>p.waitForFunction(i=>window.fixtureRtc.ack==='w'+i,i,{timeout:4000})));
}
async function totals(pages){
 return await Promise.all(pages.map(p=>p.evaluate(async()=>{
  const {pc,dc,epoch,tx,rx}=window.fixtureRtc;
  const stats=await pc.getStats();
  const ok=[...stats.values()].some(x=>x.type==='candidate-pair'&&x.nominated&&x.state==='succeeded'&&
   stats.get(x.localCandidateId)?.candidateType==='host'&&stats.get(x.remoteCandidateId)?.candidateType==='host');
  return {open:dc.readyState==='open',epoch,tx,rx,selected:ok};
 })));
}
async function disconnect(pages){
 await Promise.all(pages.map(p=>p.evaluate(()=>{
  const {pc,dc}=window.fixtureRtc;pc.onicecandidate=null;dc.onmessage=null;pc.close();
 })));
 await Promise.all(pages.map(p=>p.waitForFunction(()=>window.fixtureRtc.dc.readyState!=='open',null,{timeout:2500})));
}
module.exports={connect,totals,disconnect};
