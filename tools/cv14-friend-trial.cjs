'use strict';

// Normal UI only. The trusted caller must independently bind each live context
// to its allowlisted test UUID and enforce egress. No queue entry, session reads,
// third-party accounts, screenshots, active network probing or fake transports.
const {atStageRoot}=require('./cv14-hosted-ui.cjs');
const label=/^CV[A-Z0-9_-]{3,10}$/;
const room=/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const budget=150_000;
const denied=reason=>({status:'BLOCKED',reason});

async function playFriend(pages, trusted, now=Date.now){
  if (trusted?.scope!=='reviewed-stage-friend' || trusted.isolatedEgress!==true ||
      trusted.accountsBound!==true || !Array.isArray(pages) || pages.length!==2 ||
      !Array.isArray(trusted.labels) || trusted.labels.length!==2 ||
      !trusted.labels.every(v=>typeof v==='string' && label.test(v)) ||
      trusted.labels[0]===trusted.labels[1]) return denied('PLAN');
  const [host,guest]=pages;
  const names=[...trusted.labels];
  const start=now();
  if(!Number.isSafeInteger(start))return denied('CLOCK');
  const remaining=()=>{
    const n=now();
    if(!Number.isSafeInteger(n)||n<start||n-start>=budget)throw Error('time');
    return Math.min(12000,budget-(n-start));
  };
  const loc=(p,s)=>p.locator(s);
  const text=async(p,s)=>(await loc(p,s).textContent({timeout:remaining()}))?.trim();
  const click=(p,s)=>loc(p,s).click({timeout:remaining()});
  const wait=(p,s)=>loc(p,s).waitFor({state:'visible',timeout:remaining()});
  const contains=(p,selector,phrase)=>p.waitForFunction(([s,q])=>document.querySelector(s)?.textContent?.includes(q),
    [selector,phrase],{timeout:remaining()});
  const phase=(p,label)=>contains(p,'#floorPhaseBadge',label);
  try{
    if(!host||!guest||host===guest||host.context()===guest.context()||
        !atStageRoot(host.url())||!atStageRoot(guest.url()))return denied('CONTEXT');
    if(await text(host,'#accountOpen:not([disabled]) #playerName')!==names[0]||
       await text(guest,'#accountOpen:not([disabled]) #playerName')!==names[1])return denied('ACCOUNT');
    await click(host,'#openLiveLobbyBtn');
    await click(host,'#createLiveRoomBtn');
    const code=await text(host,'#liveRoomCodeDisplay');
    if(!room.test(code))return denied('ROOM');
    await click(guest,'#openLiveLobbyBtn');
    await loc(guest,'#joinRoomCodeInput').fill(code,{timeout:remaining()});
    await click(guest,'#joinLiveRoomBtn');
    await Promise.all([
      contains(host,'#arenaHeaderTitle','🔑 フレンド戦 VS '+names[1]+'（WebRTC）'),
      contains(guest,'#arenaHeaderTitle','🔑 フレンド戦 VS '+names[0]+'（WebRTC）')
    ]);
    let first;
    for(let n=1;n<=4;n++){
      await Promise.all([phase(host,'R'+n+'/4'),phase(guest,'R'+n+'/4')]);
      const h=(await text(host,'#floorPhaseBadge'))?.includes('15秒以内');
      const g=(await text(guest,'#floorPhaseBadge'))?.includes('15秒以内');
      if(typeof h!=='boolean'||typeof g!=='boolean'||h===g)return denied('ROUND_ROLES');
      const [mixer,viewer]=h?[host,guest]:[guest,host];
      first ||= mixer;
      if((mixer===first)!==(n%2===1))return denied('ROUND_ORDER');
      await click(mixer,'#floorStartMixBtn');
      await phase(mixer,'自由に混ぜよう');
      await phase(viewer,'混ぜています');
      await click(mixer,'#floorFinishMixBtn');
      await phase(viewer,'タッチ');
      await click(viewer,'#floorCupsLayer .pickable:first-child');
    }
    for (const [i,p] of [host,guest].entries()){
      if(!atStageRoot(p.url()))return denied('RESULT_PAGE');
      await wait(p,'#matchResultScreen:not(.hidden)');
      if(await text(p,'#mrMyName')!==names[i] || await text(p,'#mrOppName')!==names[1-i])return denied('RESULT_PAIR');
    }
    return {status:'OBSERVED',scope:'FRIEND_UI',rounds:4,dbVerified:false,releaseApproved:false};
  }catch{return denied('UI_INCOMPLETE');}
}
module.exports={playFriend};
