'use strict';
// Offline contract tests. These do not emulate Cloudflare or a real Auth session.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const read=file=>readFileSync(file,'utf8');
const html=read('index.html');
const startup=html.slice(html.indexOf('    (() => {'),html.indexOf('      const LOGICAL_W = 600;'));
const main=html.slice(html.indexOf('      opsEntry.onclick=async()=>'),html.indexOf('      // TEST_TOOLS_INIT'));
const operations=read('operations.js').replace(/^export /gm,'');
function fixture(){
  let notice;
  const storage={getItem:()=>null,setItem:()=>{}};
  const context={
    localStorage:storage,sessionStorage:storage,location:{hash:'',search:''},URLSearchParams,
    document:{createElement:()=>({setAttribute(){}}),getElementById:key=>key==='termsGate'?{}:null,
      body:{replaceChildren:n=>{notice=n.textContent;}}}
  };
  return {context,notice:()=>notice};
}
test('incompatible account assets stop both primary and secondary startup before client creation',()=>{
  for(const secondary of [false,true]){
    const {context,notice}=fixture();
    runInNewContext(read('account.js'),context);
    assert.throws(()=>runInNewContext("CVAccount.deviceKey('test',"+secondary+")",context),/incompatible account assets/);
    assert.match(notice(),/再読み込み/);
  }
  for(const account of [undefined,{}, {authStorage(){}}]){
    const {context,notice}=fixture();
    context.CVAccount=account;
    runInNewContext(startup+"throw Error('unexpected boot');})();",context);
    assert.match(notice(),/再読み込み/);
  }
});
test('a stale shell or a stale management module cannot initialize management',async()=>{
  const context={CVAccount:{}};
  runInNewContext(operations,context);
  assert.throws(()=>runInNewContext('operations()',context),/incompatible account assets/);
  let invoked=0,alerts=0;
  const stale={operations:()=>{invoked++;}};
  const ctx={opsEntry:{},loadModule:async()=>stale,alert:()=>alerts++,
    RankedService:{sb:{},profile:{userId:'test'}},el:{startScreen:{classList:{contains:()=>true}}}};
  runInNewContext("let operations;"+main.replace("import('./operations.js')","loadModule()"),ctx);
  await ctx.opsEntry.onclick();
  assert.equal(invoked,0);
  assert.equal(alerts,1);
  assert.equal(ctx.opsEntry.disabled,false);
  stale.accountStorageVersion=runInNewContext('accountStorageVersion',context);
  await ctx.opsEntry.onclick();
  assert.equal(invoked,1);
  assert.equal(alerts,1);
});
