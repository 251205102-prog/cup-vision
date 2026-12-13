const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const moduleFor=navigator=>runInNewContext(readFileSync('integrity.js','utf8')+'\nCVIntegrity',{navigator});
const api=moduleFor({});
test('live traffic requires bound game, sequence, bounded values and valid handshake',()=>{
  const live={v2:true,connected:true,matchId:'current',roundIndex:2,isHost:true};
  const link={probe:8,sent:4,received:2};
  const accept=m=>api.packet(m,live,link);
  const guess={game:'current',round:2,t:'GUESS',seq:3,pickedId:0,reactionMs:450,isTimeout:false};
  assert.ok(accept(guess));
  for(const bad of [{round:1},{extra:Array(5000)},{game:'old'},{game:undefined},{pickedId:9},{isTimeout:true},
    {seq:undefined},{seq:2},{reactionMs:Infinity},{reactionMs:1.5},{extra:'x'.repeat(70000)},
    {extra:new Uint8Array(10)},{t:'REGISTRATION_FAILED'},{t:'PEER_LEFT',game:undefined}])
    assert.ok(!accept({...guess,...bad}));
  const frame={game:'current',round:2,t:'FRAME',hand:[1,2,0],cups:Array(3).fill([60,170,0,1])};
  assert.ok(accept(frame));
  for(const bad of [{cups:[]},{round:1},{cups:Array(3).fill([NaN,170,1,0])},{hand:[4,-2,1]}])
    assert.ok(!accept({...frame,...bad}));
  const ping={game:'current',t:'LINK',probe:1,echo:8,ack:4,paused:false,offline:false};
  assert.ok(accept(ping));
  assert.ok(!accept({...ping,ack:5}));
  assert.ok(!accept({...ping,echo:9}));
});

test('retries preserve order across reload and only remove acknowledged reports',async()=>{
  const data=new Map();
  const store={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const offline=api.journal(store,async()=>({error:'offline'}));
  await Promise.all([offline.push('match',{r:1}),offline.push('match',{r:2})]);
  const sent=[];
  const restored=api.journal(store,async row=>{sent.push(row.r);return {data:{accepted:true}};});
  await Promise.all([restored.flush('match'),restored.flush('match')]);
  assert.deepEqual(sent,[1,2]);
  assert.equal(data.size,0);
});

test('concurrent tabs share signup and an existing session skips CAPTCHA',async()=>{
  let previous=Promise.resolve(),session=null,calls=0;
  const api=moduleFor({locks:{request:(_,task)=>previous=previous.then(task)}});
  const auth={getSession:async()=>({data:{session}}),signInAnonymously:async()=>{
    calls++; session={user:{id:'a'}};return {data:{session}};
  }};
  await Promise.all([api.authenticate(auth,'main',''),api.authenticate(auth,'main','')]);
  assert.equal((await api.authenticate(auth,'main','enabled')).session.user.id,'a');
  assert.equal(calls,1);
  auth.getSession=async()=>({error:'offline'});
  assert.equal((await api.authenticate(auth,'main','')).sessionError,'offline');
  assert.equal(calls,1);
});
