'use strict';
const test=require('node:test'), a=require('node:assert/strict');
const {inspectFinish,playStagingFriends}=require('./friend-browser.cjs');
const url='https://ogoisztrzwhmkqdzoczg.supabase.co/rest/v1/rpc/cv_friend_finish';
const game='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const opp='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const reply=({u=url,ok=true,m='POST',b={g:game,p:opp}}={})=>({
 url:()=>u,ok:()=>ok,request:()=>({method:()=>m,postDataJSON:()=>b,headers:()=>{throw Error('no access');}})});
test('only exact successful staging RPC and expected opponent are accepted',()=>{
 a.equal(inspectFinish(reply(),opp),game);
 for(const x of [{u:'https://outside.invalid/'},{ok:false},{m:'GET'},{b:{g:game,p:'unknown'}},
    {b:{g:game,p:opp,extra:true}},{b:{g:'not-a-uuid',p:opp}}])a.equal(inspectFinish(reply(x),opp),null);
});
test('rejects shared browser context without a preflight call',async()=>{
 const context={};
 await a.rejects(playStagingFriends({pages:[{context:()=>context},{context:()=>context}],verifyPreflight:()=>a.fail()}),/MATCH_CONFIG_REJECTED/);
});
test('site preflight failures cannot touch the two pages',async()=>{
 const pages=[{},{}].map(ctx=>({context:()=>ctx,url:()=>a.fail()}));
 const players=[{uid:opp,alias:'CV14TESTA'},{uid:game,alias:'CV14TESTB'}];
 await a.rejects(playStagingFriends({pages,players,verifyPreflight:async()=>({origin:'https://outside.invalid'})}),/MATCH_PREFLIGHT_NOT_PROVEN/);
});
