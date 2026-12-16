'use strict';
const {stack}=require('./lab-stack.cjs');
const {randomUUID,randomBytes}=require('node:crypto');
const {adminApi,runBound,attest}=require('./erasure.cjs');
const {scan}=require('./restore.cjs');
const assert=require('node:assert/strict');
const WebSocket=require('ws');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function watch(rt,session,anon,filtered=false){
 const ws=new WebSocket(rt.replace('http:','ws:')+'/socket/websocket?vsn=1.0.0&apikey='+anon,{headers:{Host:'realtime-dev.localhost'}});
 const events=[];
 let status='joining';
 ws.on('error',e=>{status='socket error '+(e.message.match(/[0-9]{3}/)?.[0]||'');});
 ws.on('message',raw=>{
   const m=JSON.parse(raw);
   if(m.event==='system')status=m.payload.status;
   if(m.event==='postgres_changes')events.push(m.payload.data.type);
   if(m.event==='phx_reply'&&m.payload.status==='error')status='join error';
 });
 ws.once('open',()=>ws.send(JSON.stringify({topic:'realtime:room',event:'phx_join',ref:'1',
   payload:{config:{broadcast:{self:false},presence:{key:''},private:false,
    postgres_changes:(filtered?['sender','recipient']:[null]).map(k=>({
      event:'*',schema:'public',table:'cv_chat_messages',...(k?{filter:k+'=eq.'+session.user.id}:{})
    }))},access_token:session.access_token}})));
 for(let i=0;i<100&&status==='joining';i++)await sleep(150);
 if(status!=='ok'){ws.terminate();throw Error('Realtime '+status);}
 return {ws,events};
}
async function run({db,connect,auth,other,rest,rt,admin,anon}){
 const q=(s,p)=>db.query(s,p).then(r=>r.rows);
 const request=async(url,token,body,deny=false)=>{
   const res=await fetch(url,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
     body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
   if(deny){assert.ok([400,401,403,422].includes(res.status));return;}
   if(!res.ok){const err=await res.json();throw Error('HTTP '+res.status+' '+new URL(url).pathname+' '+(err.code||''));}
   return res.status===204?null:res.json();
 };
 const signup=()=>request(auth+'/signup',anon,{});
 const rpc=(s,name,args={},deny=false)=>request(rest+'/rpc/'+name,s.access_token,args,deny);
 const user=await signup(),peer=await signup();
 const make=async meta=>{
   const email=randomUUID()+'@example.test',password=randomBytes(18).toString('hex');
   const created=await request(auth+'/admin/users',admin,{email,password,email_confirm:true,app_metadata:meta});
   return {id:created.id,login:()=>request(auth+'/token?grant_type=password',anon,{email,password})};
 };
 const reviewer=await (await make({})).login();
 const operator=await make({});
 const executor=await operator.login();
 const {enroll,verify}=require('./lab-totp.cjs').factors(auth,request);
 const mfa=new Map();
 const nextCode=async(s)=>{
   const f=mfa.get(s.user.id);
   if(Date.now()%30000>27500)await sleep(30500-Date.now()%30000);
   if(f.last===Math.floor(Date.now()/30000))await sleep(30500-Date.now()%30000);
   const prior=s.access_token;
   Object.assign(s,await verify(s,f));
   f.last=Math.floor(Date.now()/30000);
   return {access_token:prior};
 };
 async function trust(s,wrong=false){
   const f=await enroll(s);
   assert.ok(f.totp.qr_code);
   mfa.set(s.user.id,f);
   if(wrong)await verify(s,f,true);
   await nextCode(s);
   await q('insert into cv_ops.mfa_policy(player,trusted,enforced,recovery_checked) values ($1,array[$2::uuid],true,true)',[s.user.id,f.id]);
 }
 async function prove(s,p_action,p_request,p_revision){
   await rpc(s,'cv_ops_begin_step',{p_action,p_request,p_revision});
   await sleep(1100);
   return nextCode(s);
 }
 const marker=randomUUID(),probe=(await make({cv_erasure_probe:marker})).id;
 const project='z'.repeat(20),config={project,marker,probe};
 const api=adminApi(auth,admin);
 const target=user.user.id;
 console.log('PASS Auth signup and admin provisioning');
 for(const s of [user,peer,reviewer,executor])await rpc(s,'cv_ensure_profile',{p_name:null});
 await q('insert into cv_ops.admins(player) values($1),($2)',[reviewer.user.id,executor.user.id]);
 await q('insert into cv_ops.executors(player) values($1)',[executor.user.id]);
 const dash=s=>rpc(s,'cv_ops_read',{p_view:'check',p_options:{}});
 const denied=s=>rpc(s,'cv_ops_read',{p_view:'check',p_options:{}},true);
 await denied(peer);
 await q('insert into cv_test.developers(player) values($1)',[peer.user.id]);
 await denied(peer);
 await q('delete from cv_test.developers where player=$1',[peer.user.id]);
 assert.equal((await rpc(executor,'cv_ops_security')).registered,0);
 await rpc(executor,'cv_ops_begin_step',{p_action:'erase',p_request:randomUUID(),p_revision:1},true);
 const aal1={access_token:executor.access_token};
 await Promise.all([trust(executor,true),trust(reviewer)]);
 await denied(aal1);
 await denied(executor);
 console.log('PASS real TOTP enrollment, wrong code, AAL1 and untrusted session rejected');
 await Promise.all([nextCode(executor),nextCode(reviewer)]);
 assert.ok((await dash(executor)).authorized);
 assert.equal((await rpc(executor,'cv_ops_security')).verified,true);
 console.log('PASS refreshed AAL2 and enforced management RPC');
 // Synthetic flags in this disposable cluster alone. No Google traffic or project configuration.
 await q("update cv_ops.erasure_gate set project_ref=$1,google_verified=true,realtime_verified=true,guard_verified=true,recovery_verified=true,enabled_until=now()+interval '1 hour'",[project]);
 assert.equal((await q('select cv_ops.erasure_enabled() enabled'))[0].enabled,false);
 const publication=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../supabase_erasure_realtime.sql'),'utf8');
 await q("update cv_ops.erasure_gate set enabled_until='-infinity';alter publication supabase_realtime add table public.cv_chat_reports");
 await assert.rejects(db.query(publication),/review shared/);
 await db.query('rollback');
 await q('alter publication supabase_realtime drop table public.cv_chat_reports');
 await db.query(publication);
 await db.query(publication);
 await q("update cv_ops.erasure_gate set enabled_until=now()+interval '1 hour'");
 assert.equal((await q('select cv_ops.erasure_enabled() enabled'))[0].enabled,true);
 await attest(db,api,config);
 await assert.rejects(attest(db,api,{...config,project:'a'.repeat(20)}),/wrong database/);
 await assert.rejects(attest(db,async()=>api(executor.user.id),config),/wrong Auth/);
 // Another local GoTrue instance accepts the same synthetic admin credential, but has a separate DB.
 const otherApi=adminApi(other,admin);
 const foreign=await request(other+'/signup',anon,{});
 assert.equal((await otherApi(foreign.user.id)).id,foreign.user.id);
 await assert.rejects(runBound(db,otherApi,config,randomUUID(),{}),/admin request failed/);
 console.log('PASS rejected second Auth service backed by a different database');
 const request0=await rpc(user,'cv_deletion_request',{p_action:'submit'});
 await rpc(user,'cv_deletion_request',{p_action:'cancel',p_request:request0.id});
 await q("insert into storage.objects(metadata) values(jsonb_build_object('nested',jsonb_build_array($1::text)))",[target]);
 await q("insert into cv_ops.audit(action,result,target) values('probe','ok',$1)",['ref '+target.toUpperCase()]);
 const scanLog={matcher:()=>u=>u===target?['test']:[]};
 const inspected=await scan(db,scanLog);
 await q('alter table storage.buckets rename to missing_buckets');
 await assert.rejects(scan(db,scanLog),/incomplete restore/);
 await q('alter table storage.missing_buckets rename to buckets');
 for(const table of ['auth.users','auth.sessions','cv_ops.deletion_requests','storage.objects','public.cup_vision_profiles','cv_ops.audit'])
   assert.ok(inspected.hits.get('test')?.has(table));
 await q("delete from storage.objects;delete from cv_ops.audit where action='probe'");
 console.log('PASS DB and API probe, cancellation, restore scan including metadata and text');
 await q("insert into cup_vision_matches(player_a,player_b,match_secret,status,rating_a_before,rating_b_before,created_at,completed_at,score_a,score_b,winner_id) values($1,$2,'synthetic','completed',1000,1000,now()-interval '1 hour',now()-interval '50 minutes',520,300,$1)",[target,peer.user.id]);
 await q("insert into cv_chat_messages(sender,recipient,body) values($1,$2,'hello')",[peer.user.id,target]);
 const game=randomUUID();
 await q("insert into cv_friend_finishes(game,player,opponent,finished) values($1,$2,$3,now()-interval '40 minutes'),($1,$3,$2,now()-interval '39 minutes')",[game,peer.user.id,target]);
 const friends=async()=>Number((await q("select sum((d->>'friends')::int) n from jsonb_array_elements(cv_ops.analytics((now() at time zone 'Asia/Tokyo')::date)->'days') d"))[0].n);
 assert.equal(await friends(),1);
 const profile=()=>q("select rating,wins,losses,draws from cup_vision_profiles where user_id=$1",[peer.user.id]);
 const before=await profile();
 const {id}=await rpc(user,'cv_deletion_request',{p_action:'submit',p_request:request0.id});
 const review=(p_revision,p_state)=>rpc(reviewer,'cv_ops_deletion_review',{p_request:id,p_revision,p_state});
 await review(0,'checking');
 await rpc(user,'cv_erasure_consent',{p_request:id,p_revision:1});
 await rpc(reviewer,'cv_ops_deletion_review',{p_request:id,p_revision:2,p_state:'ready'},true);
 await prove(reviewer,'ready',id,2);
 assert.equal((await review(2,'ready')).result,'ok');
 const args={p_request:id,p_revision:3};
 const preview=await rpc(executor,'cv_ops_erase',args);
 const stale=await prove(executor,'erase',id,3);
 await denied(stale);
 console.log('PASS PostgREST request, consent and approval');
 const sub=await watch(rt,user,anon),control=await watch(rt,peer,anon,true);
 const filtered=await watch(rt,user,anon,true);
 const change=async()=>{
   const count=control.events.filter(t=>t==='UPDATE').length;
   await q('update cv_chat_messages set seen=not seen');
   for(let i=0;i<35&&control.events.filter(t=>t==='UPDATE').length===count;i++)await sleep(100);
   console.log('Realtime control events',control.events,'target',sub.events,control.ws.readyState,sub.ws.readyState);assert.equal(control.events.filter(t=>t==='UPDATE').length,count+1);
   await sleep(350);
 };
 await change();assert.equal(sub.events.filter(t=>t==='UPDATE').length,1);
 assert.deepEqual(filtered.events,['UPDATE']);
 const confirm={...args,p_nonce:preview.nonce,p_intent:true,p_scope:true,p_phrase:'消去 '+id};
 const results=await Promise.allSettled([rpc(executor,'cv_ops_erase',confirm),rpc(executor,'cv_ops_erase',confirm)]);
 assert.equal(results.filter(x=>x.value?.result==='queued').length,1);
 await rpc(user,'cv_ensure_profile',{},true);
 const refreshed=await request(auth+'/token?grant_type=refresh_token',anon,{refresh_token:user.refresh_token});
 await rpc(refreshed,'cv_ensure_profile',{},true);
 const renewed=await watch(rt,refreshed,anon,true);
 await change();assert.equal(sub.events.filter(t=>t==='UPDATE').length,1);
 assert.deepEqual(renewed.events,[]);
 console.log('PASS frozen access, refreshed JWT, Realtime delivery control');
 await rpc(peer,'cv_chat_send',{p:target,msg:'blocked'},true);
 const second=await connect(),ticket=randomUUID();
 const step=(conn,cmd,key)=>conn.query('select cv_ops.erasure_step($1,$2,$3)',[id,cmd,key]);
 await db.query('begin');
 await step(db,'claim',ticket);
 const race=assert.rejects(step(second,'claim',randomUUID()),/leased/);
 await sleep(50);await db.query('commit');
 await race;
 await step(db,'fail',ticket);
 console.log('PASS independent connection lease contention');
 // A publication changed after approval must stop the worker before app data is detached.
 await q("alter publication supabase_realtime set (publish='insert, update, delete')");
 await assert.rejects(step(db,'claim',randomUUID()),/not_authorized/);
 await q("alter publication supabase_realtime set (publish='insert, update')");
 const checkedApi=async(uid,method,signal)=>{
   if(method==='DELETE'){
     // The dispatch transaction must serialize revocation until the API returns.
     await second.query("set lock_timeout='300ms'");
     await assert.rejects(second.query('delete from cv_ops.executors where player=$1',[executor.user.id]),{code:'55P03'});
   }
   return api(uid,method,signal);
 };
 const journal={record(ref,u){assert.equal(u,target);assert.equal(ref,id);}};
 let calls=0;
 const lostReply=async(...params)=>{
   const response=await checkedApi(...params);
   if(params[1]==='DELETE'){calls++;throw Error('simulated lost reply');}
   return response;
 };
 await assert.rejects(runBound(db,lostReply,config,id,journal),/simulated lost reply/);
 assert.deepEqual((await q('select state,stage from cv_ops.erasure_jobs'))[0],{state:'failed',stage:'auth'});
 await runBound(db,lostReply,config,id,journal);
 assert.equal(calls,1);
 assert.ok((await scan(db,{matcher:()=>u=>u===id?['review']:[]})).hits.get('review').has('cv_ops.erasure_jobs'));
 console.log('PASS lost reply after real Auth deletion, one dispatch and verified resume');
 await rpc(refreshed,'cv_ensure_profile',{},true);
 await request(auth+'/token?grant_type=refresh_token',anon,{refresh_token:refreshed.refresh_token},true);
 assert.equal((await q('select count(*)::int n from auth.users where id=$1',[target]))[0].n,0);
 const [history]=await rpc(peer,'cv_my_history');
 assert.equal(history.opponent,'退会済み');
 assert.equal(history.my_score,300);
 assert.equal(history.their_score,520);
 assert.deepEqual(await profile(),before);
 assert.equal(await friends(),1);
 assert.equal((await q('select state from cv_ops.erasure_jobs'))[0].state,'complete');
 await q("insert into cup_vision_matches(player_a,player_b,match_secret,status,rating_a_before,rating_b_before,completed_at) values($1,$2,'post-test','completed',1000,1000,now())",[peer.user.id,reviewer.user.id]);
 const erased=await watch(rt,refreshed,anon);
 const recipient=await watch(rt,reviewer,anon,true);
 const inbox=()=>rpc(reviewer,'cv_inbox').then(rows=>rows.find(x=>x.peer===peer.user.id));
 assert.ok(!(await rpc(peer,'cv_inbox')).some(x=>x.peer===target));
 await rpc(peer,'cv_chat_send',{p:reviewer.user.id,msg:'after'});
 assert.equal((await inbox()).unread,1);
 const [message]=await rpc(reviewer,'cv_chat_read',{p:peer.user.id});
 assert.equal(message.body,'after');
 await rpc(reviewer,'cv_chat_seen',{p:peer.user.id,through_id:message.id});
 assert.equal((await inbox()).unread,0);
 assert.ok((await rpc(peer,'cv_chat_read',{p:reviewer.user.id}))[0].seen);
 for(let i=0;i<60&&(!recipient.events.includes('UPDATE')||!control.events.includes('INSERT'));i++)await sleep(100);
 await sleep(500);
 console.log('Realtime sender',control.events,'recipient',recipient.events,'frozen raw/filtered',sub.events,filtered.events);
 for(const channel of [sub,filtered,renewed,erased,control,recipient]){
   assert.equal(channel.ws.readyState,WebSocket.OPEN);
   channel.ws.terminate();
 }
 assert.deepEqual(renewed.events,[]);
 assert.deepEqual(erased.events,[]);
 assert.deepEqual(sub.events,['UPDATE']);
 assert.deepEqual(filtered.events,['UPDATE']);
 assert.deepEqual(control.events,['UPDATE','UPDATE','INSERT','UPDATE']);
 assert.deepEqual(recipient.events,['INSERT','UPDATE']);
 console.log('PASS no DELETE, refreshed and erased subscriptions silent, active sender and recipient chat, inbox unread 1 to 0 and read receipt');
 const secret=randomUUID();
 const match=await rpc(peer,'cv_rank_open',{p_opponent_id:reviewer.user.id,p_match_secret:secret,p_ticket:await rpc(reviewer,'cv_issue_ticket')});
 const ref={p_match_id:match.match_id};
 assert.ok(ref.p_match_id);
 const state=s=>rpc(s,'cv_connection_state',ref);
 await q("update cup_vision_matches set seen_b=now()-interval '5 seconds' where id=$1",[match.match_id]);
 assert.equal((await state(peer)).peerOffline,true);
 assert.equal((await state(reviewer)).mine,false);
 await q("update cup_vision_matches set seen_a=now()-interval '5 seconds' where id=$1",[match.match_id]);
 assert.equal((await state(reviewer)).peerOffline,true);
 assert.equal((await state(peer)).mine,false);
 await q("update cup_vision_matches set seen_b=now()-interval '6 seconds' where id=$1",[match.match_id]);
 assert.equal((await state(peer)).status,'forfeited');
 await state(peer);
 const settled=(await q('select delta_a,delta_b from cup_vision_matches where id=$1',[match.match_id]))[0];
 assert.deepEqual(settled,{delta_a:16,delta_b:-48});
 console.log('PASS independent reconnect budgets and disconnect settlement');
 console.log('PASS Admin API erasure, revoked session and retained opponent history');
 await q("update cv_ops.mfa_policy set solo=true where player=$1",[executor.user.id]);
 await nextCode(executor);
 assert.ok((await rpc(executor,'cv_ops_security')).solo);
 const applicant=await signup();
 await rpc(applicant,'cv_ensure_profile',{p_name:null});
 const ready=async previous=>{
   const {id:ref}=await rpc(applicant,'cv_deletion_request',{p_action:'submit',p_request:previous});
   const change=(p_revision,p_state)=>rpc(executor,'cv_ops_deletion_review',{p_request:ref,p_revision,p_state});
   await change(0,'checking');
   await rpc(applicant,'cv_erasure_consent',{p_request:ref,p_revision:1});
   await prove(executor,'ready',ref,2);
   assert.equal((await change(2,'ready')).result,'ok');
   const a={p_request:ref,p_revision:3};
   const impact=await rpc(executor,'cv_ops_erase',a);
   return {...a,p_nonce:impact.nonce,p_intent:true,p_scope:true,p_phrase:'消去 '+ref};
 };
 const cancelled=await ready(null);
 await rpc(applicant,'cv_deletion_request',{p_action:'cancel',p_request:cancelled.p_request});
 await rpc(executor,'cv_ops_erase',cancelled,true);
 const solo=await ready(cancelled.p_request);
 await rpc(executor,'cv_ops_erase',solo,true);
 const refId=solo.p_request;
 await prove(executor,'erase',refId,3);
 await rpc(executor,'cv_ops_erase',{...solo,p_revision:4},true);
 assert.equal((await rpc(executor,'cv_ops_erase',solo)).result,'queued');
 await rpc(executor,'cv_ops_erase',solo,true);
 await q("update cv_ops.erasure_jobs set proof_at=now()-interval '6 minutes' where id=$1",[refId]);
 await assert.rejects(runBound(db,api,config,refId,{record(){assert.fail();}}),/approval_expired/);
 await prove(executor,'renew',refId,0);
 const renewal={p_request:refId,p_revision:0,p_phrase:'renew '+refId};
 assert.equal(await rpc(executor,'cv_ops_renew',renewal),true);
 await rpc(executor,'cv_ops_renew',renewal,true);
 console.log('PASS expired worker proof stopped, bound renewal consumed once');
 await runBound(db,api,config,refId,{record(r,u){assert.equal(u,applicant.user.id);}});
 assert.equal((await q('select state from cv_ops.erasure_jobs where id=$1',[refId]))[0].state,'complete');
 console.log('PASS isolated solo approval, cancellation, replay rejection and erasure');
 await q('update cv_ops.mfa_policy set suspended=true,solo=false where player=$1',[executor.user.id]);
 await denied(executor);
 const missing=mfa.get(executor.user.id);
 const remove=await fetch(auth+'/admin/users/'+executor.user.id+'/factors/'+missing.id,{method:'DELETE',headers:{Authorization:'Bearer '+admin}});
 assert.ok(remove.ok);
 const recovery=await operator.login();
 await denied(recovery);
 const replacement=await enroll(recovery);
 mfa.set(recovery.user.id,replacement);
 await nextCode(recovery);
 await denied(recovery);
 await q('update cv_ops.mfa_policy set suspended=false,trusted=array[$2::uuid] where player=$1',[operator.id,replacement.id]);
 await nextCode(recovery);
 assert.ok((await dash(recovery)).authorized);
 await denied(executor);
 await q('delete from cv_ops.admins where player=$1',[operator.id]);
 await denied(recovery);
 console.log('PASS owner suspension, lost factor removal, re-enrollment, recovery and revocation');
}
stack(run).catch(e=>{
 // No raw headers, provider bodies, stack traces or SQL parameters.
 console.error('FAIL',/^(HTTP |Realtime |service timeout)/.test(e.message)?e.message.replace(/[0-9a-f-]{32,}/gi,'[id]'):e.code||'lab',e.stack?.match(/lab(?:-stack|-totp)?\.cjs:\d+/)?.[0]||'');
 process.exitCode=1;
});
