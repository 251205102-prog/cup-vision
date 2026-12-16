const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readiness,permitted,atStageRoot}=require('../tools/cv14-hosted-ui.cjs');
const stage='https://cup-vision-staging.unkn0wn-games.workers.dev/';
const labels=['CV123A','CV123B'];
const body='fake-html';
const hash=createHash('sha256').update(body).digest('hex');
function fake({address=stage,actual=body,failHandoff=false}={}) {
  const opened=[], closed=[], viewed=[];
  const browser={newContext:async cfg=>{
    const id=opened.push(cfg);
    const reply={ok:()=>true,url:()=>address,body:async()=>Buffer.from(actual)};
    return {
      route:async()=>{},routeWebSocket:async()=>{},
      newPage:async()=>({goto:async url=>assert.equal(url,stage),url:()=>address,reload:async()=>reply,
        locator:selector=>({count:async()=>1,waitFor:async()=>assert.equal(selector,'#accountOpen:not([disabled]) #playerName'),textContent:async()=>{viewed.push(labels[id-1]);return labels[id-1];}})}),
      close:async()=>closed.push(id)
    };
  }};
  const handoff=async()=>{if(failHandoff)throw Error('private');};
  return {browser,opened,closed,viewed,plan:{handoff,expectedHtmlSha256:hash,expectedIdentityLabels:labels}};
}
test('reject nonstage, misleading and non-HTTPS origins',()=>{
  for(const v of ['https://evil.com/',stage.replace('-staging',''),stage.replace('https','http'),
                   stage.replace('://','://user@'),stage.replace('workers.dev','workers.dev.evil.com')])
    assert.equal(permitted(v),false);
  assert.equal(atStageRoot(stage),true);
  assert.equal(atStageRoot(stage+'?code=secret'),false);
});
test('synthetic test verifies separate contexts, exact labels, and closure',async()=>{
  const f=fake();const r=await readiness(f.browser,f.plan);
  assert.equal(r.status,'OBSERVED');
  assert.equal(r.dbVerified,false);assert.equal(r.gameplayVerified,false);
  assert.deepEqual(f.viewed,labels);
  assert.deepEqual(f.closed,[1,2]);
  assert.equal(f.opened[1].hasTouch,true);
});
test('wrong destination, digest mismatch and failed handoff never pass',async()=>{
 for (const f of [fake({address:'https://accounts.google.com/'}),fake({actual:'wrong'}),fake({failHandoff:true})]) {
  const r=await readiness(f.browser,f.plan);
  assert.equal(r.status,'BLOCKED');assert.equal(JSON.stringify(r).includes('private'),false);
  assert.deepEqual(f.closed,[1]);
 }
});
test('duplicate labels or invalid digest fail before any browser access',async()=>{
 const f=fake();
 for(const p of [{expectedIdentityLabels:[labels[0],labels[0]]},{expectedHtmlSha256:'unknown'}]){
  assert.equal((await readiness(f.browser,{...f.plan,...p})).reason,'INVALID_PLAN');
  assert.equal(f.opened.length,0);
 }
});
