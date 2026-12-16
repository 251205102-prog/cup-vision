'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {playFriend}=require('../tools/cv14-friend-trial.cjs');
const trusted={scope:'reviewed-stage-friend',isolatedEgress:true,accountsBound:true,labels:['CV1216A','CV1216B']};
const origin='https://cup-vision-staging.unkn0wn-games.workers.dev/';
function fixtures({opponentFail=false,wrongContext=false}={}){
  let round=0;
  const events=[];
  const ids=[{},{}];
  const pages=ids.map((id,i)=>({
    context:()=>wrongContext?ids[0]:id,url:()=>origin,
    async waitForFunction(_fn,[sel,val]){
      if(sel==='#arenaHeaderTitle'&&opponentFail)throw Error('fixture log must not escape');
      if(sel==='#floorPhaseBadge'&&i===0&&/^R\d\/4$/.test(val))round=Number(val[1]);
      events.push([i,sel,val]);
    },
    locator:s=>({async click(){events.push([i,s]);},async fill(v){assert.equal(v,'ABCDE2');events.push([i,s]);},
      async waitFor(){},
      async textContent(){
        if(s.includes('accountOpen')||s==='#mrMyName')return trusted.labels[i];
        if(s==='#mrOppName')return trusted.labels[1-i];
        if(s==='#liveRoomCodeDisplay')return 'ABCDE2';
        if(s==='#floorPhaseBadge')return i===(round%2?0:1)?'15秒以内':'対戦相手';
      }})
  }));
  return {pages,events};
}
test('synthetic Playwright contract: normal room UI completes four alternating rounds',async()=>{
  const f=fixtures();const r=await playFriend(f.pages,trusted,()=>1);
  assert.deepEqual(r,{status:'OBSERVED',scope:'FRIEND_UI',rounds:4,dbVerified:false,releaseApproved:false});
  assert.deepEqual(f.events.filter(x=>x[1]==='#floorStartMixBtn').map(x=>x[0]),[0,1,0,1]);
  assert.equal(f.events.some(x=>x[1]==='#startRandomSearchBtn'),false);
});
test('shared browser context and an untrusted runner are both rejected before UI clicks',async()=>{
  const f=fixtures({wrongContext:true});
  assert.equal((await playFriend(f.pages,trusted,()=>1)).reason,'CONTEXT');
  assert.equal((await playFriend(f.pages,{...trusted,isolatedEgress:false},()=>1)).reason,'PLAN');
  assert.equal(f.events.length,0);
});
test('opponent mismatch stops before play and leaves no freeform diagnostic',async()=>{
  const f=fixtures({opponentFail:true});
  const r=await playFriend(f.pages,trusted,()=>1);
  assert.deepEqual(r,{status:'BLOCKED',reason:'UI_INCOMPLETE'});
  assert.equal(f.events.some(x=>x[1]==='#floorStartMixBtn'),false);
});
