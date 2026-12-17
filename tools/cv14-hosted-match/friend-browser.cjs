'use strict';
const SITE='https://cup-vision-staging.unkn0wn-games.workers.dev';
const FINISH='https://ogoisztrzwhmkqdzoczg.supabase.co/rest/v1/rpc/cv_friend_finish';
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function inspectFinish(response, expectedOpponent){
  try{
    if(!response||response.url()!==FINISH||!response.ok())return null;
    const req=response.request(); if(req.method()!=='POST')return null;
    // Inspect only non-secret RPC arguments. Never read Authorization headers, body or trace.
    const body=req.postDataJSON();
    if(!body||Object.keys(body).length!==2||body.p!==expectedOpponent||
      typeof body.g!=='string'||!ID.test(body.g))return null;
    return body.g;
  }catch{return null;}
}
async function playStagingFriends({pages,players,verifyPreflight}){
  if(!Array.isArray(pages)||pages.length!==2||pages[0].context()===pages[1].context()||
     !Array.isArray(players)||players.length!==2||players.some(p=>!p||!ID.test(p.uid)||
      !/^CV(?:12|14)[A-Z0-9]{2,18}$/.test(p.alias))||
     players[0].uid===players[1].uid||players[0].alias===players[1].alias||
     typeof verifyPreflight!=='function')throw Error('MATCH_CONFIG_REJECTED');
  // Private caller separately proves current attested deployment, two authorized staging-only
  // profiles and their exact RP baselines. The driver does not grant itself authority.
  const proof=await verifyPreflight();
  if(!proof||proof.origin!==SITE||proof.exactVersionVerified!==true||proof.dedicatedPairVerified!==true||
     !Array.isArray(proof.rp)||proof.rp.length!==2||proof.rp.some(x=>!Number.isSafeInteger(x)||x<0||x>2147483647))
    throw Error('MATCH_PREFLIGHT_NOT_PROVEN');
  const [a,b]=pages;
  const lobby='#openLiveLobbyBtn', phase='#floorPhaseBadge', deadline=3500;
  const click=(p,s)=>p.locator(s).first().click({timeout:deadline});
  const wait=(p,s,text,timeout=7000)=>p.waitForFunction(([selector,value])=>
     !!document.querySelector(selector)?.textContent.includes(value),[s,text],{timeout});
  const atStage=p=>{if(new URL(p.url()).origin!==SITE)throw Error('MATCH_WRONG_ORIGIN');};
  const from=new Date().toISOString();
  const finishes=pages.map((p,i)=>p.waitForResponse(r=>inspectFinish(r,players[1-i].uid)!==null,
    {timeout:145000}).catch(()=>null));
  try{
    for(const p of pages){atStage(p);await p.locator(lobby).waitFor({state:'visible',timeout:deadline});}
    await click(a,lobby);
    await click(a,'#createLiveRoomBtn');
    const code=(await a.locator('#liveRoomCodeDisplay').innerText({timeout:deadline})).trim();
    if(!/^[A-HJ-NP-Z2-9]{6}$/.test(code))throw Error('MATCH_ROOM_NOT_AVAILABLE');
    await click(b,lobby);
    await b.locator('#joinRoomCodeInput').fill(code,{timeout:deadline});
    await click(b,'#joinLiveRoomBtn');
    await Promise.all(pages.map((p,i)=>wait(p,'#arenaHeaderTitle','VS '+players[1-i].alias+'（')));
    let first=-1;
    for(let round=1;round<=4;round++){
      for(const p of pages)atStage(p);
      await Promise.all(pages.map(p=>wait(p,phase,'R'+round+'/4')));
      const texts=await Promise.all(pages.map(p=>p.locator(phase).textContent({timeout:deadline})));
      const sides=texts.map(txt=>txt.includes('15秒以内'));
      if(sides[0]===sides[1])throw Error('MATCH_TURN_NOT_PROVEN');
      const i=sides.findIndex(Boolean);
      if(round===1)first=i;
      if(i!==(round%2===1?first:1-first))throw Error('MATCH_TURN_NOT_ALTERNATING');
      const mixer=pages[i],viewer=pages[1-i];
      await click(mixer,'#floorStartMixBtn');
      // Let the game's real timer and transport drive the transition. No simulated RPC,
      // transport shim, browser session export, clock manipulation or direct DB write.
      await wait(viewer,phase,'タッチ',27000);
      await click(viewer,'#floorCupsLayer .pickable');
    }
    await Promise.all(pages.map((p,i)=>wait(p,'#mrOppName',players[1-i].alias)));
    await Promise.all(pages.map(p=>p.locator('#matchResultScreen:not(.hidden)').waitFor({state:'visible',timeout:8000})));
    const [fa,fb]=await Promise.all(finishes);
    const g1=inspectFinish(fa,players[1].uid),g2=inspectFinish(fb,players[0].uid);
    if(!g1||g1!==g2)throw Error('MATCH_FINISH_NOT_PROVEN');
    return {project:'ogoisztrzwhmkqdzoczg',game:g1,players:players.map(p=>p.uid),
      baseline:proof.rp,from,to:new Date().toISOString()};
  }catch{
    throw Error('HOSTED_FRIEND_MATCH_NOT_PROVEN');
  }
}
module.exports={inspectFinish,playStagingFriends};
