const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {fixture,sql,admin,developer,other,id}=require('./ops-fixture.js');
const {install,claims}=require('./deletion-fixture.js');
const {migrate,executor,enable,trust,elevated,intent}=require('./erasure-fixture.js');
const {ledger,processJob}=require('../tools/erasure.cjs');
const {scan}=require('../tools/restore.cjs');

test('erasure approval, isolation, history and resumable worker',async t=>{
 const db=await fixture();
 t.after(()=>db.close());
 const rows=async(q,args=[])=>(await db.query(q,args)).rows;
 const exec=q=>db.exec(q);
 const call=(uid,expr,args=[])=>db.transaction(async tx=>{
   await tx.exec(`set local test.uid='${uid}';${elevated(uid)}`);
   const a=expr.startsWith('cv_ops_recover')?args[2]:expr.startsWith('cv_ops_renew')?'renew':expr.startsWith('cv_ops_erase')&&args.length>=3?'erase':
     expr.startsWith('cv_ops_deletion_review')&&args[2]==='ready'?'ready':null;
   if(a && (await tx.query('select 1 from cv_ops.admins where player=$1',[uid])).rows.length){
     await intent(tx,uid,a,args[0],a==='erase'?3:args[1]);
   }
   await tx.exec(`${elevated(uid)}set local role authenticated;select public.cv_data_guard()`);
   return (await tx.query('select '+expr+' as result',args)).rows[0]?.result;
 });
 const denied=p=>assert.rejects(p,{code:'42501'});
 const review=(ref,v,state)=>call(admin,'cv_ops_deletion_review($1,$2,$3)',[ref,v,state]);
 const consent=(user,ref)=>call(user,'cv_erasure_consent($1,1)',[ref]);
 const preview=(ref,user=executor)=>call(user,'cv_ops_erase($1,3)',[ref]);
 const queue=(ref,nonce,confirm=true)=>call(executor,'cv_ops_erase($1,3,$2,$3,true,$4)',[ref,nonce,'消去 '+ref,confirm]);
 const step=async(ref,cmd,ticket)=>(await rows('select cv_ops.erasure_step($1,$2,$3) job',[ref,cmd,ticket]))[0].job;
 const start=async user=>{
   const {id:ref}=await call(user,"cv_deletion_request('submit')");
   assert.equal((await review(ref,0,'checking')).result,'ok');
   return ref;
 };
 const ready=async user=>{
   const ref=await start(user);
   await consent(user,ref);
   assert.equal((await review(ref,2,'ready')).result,'ok');
   return ref;
 };
 const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'cv-test-')),'ledger');
 const anchor=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'cv-head-')),'known');
 const log=ledger(file,'1'.repeat(64),'fake',anchor,true);
 // Emulate the cascade performed by Auth Admin on this isolated fixture ONLY.
 const auth=uid=>db.query('delete from auth.users where id=$1',[uid]);
 await install(db);
 await migrate(db);
 await exec("create table storage.buckets(id text primary key)");
 await exec(`insert into cv_friend_finishes(game,player,opponent) values
   ('${id(100)}','${developer}','${other}'),('${id(100)}','${other}','${developer}');
   insert into cv_chat_blocks values('${other}','${developer}');`);
 const before=await rows('select * from cup_vision_profiles where user_id=$1',[developer]);
 const google=id(5);
 await exec(`insert into auth.identities values('${google}','google');
 update auth.users set is_anonymous=false where id='${google}';
 insert into cv_tower(player) values('${other}');
 insert into cup_vision_matches(player_a,player_b,match_secret,status,rating_a_before,rating_b_before,
 rating_a_after,rating_b_after,delta_a,delta_b,created_at,completed_at,score_a,score_b,winner_id,recovery_a,round_plans)
 select '${other}','${developer}','fixture-test','completed',1000,1000,1016,984,16,-16,
 now()-interval '1 day',now()-interval '20 minutes',520,300,'${other}','{"secret":1}','{}' from generate_series(1,2);
 insert into cv_ops.reviews select 'reports',ref,'checking','private',1,'${admin}',now() from cv_ops.reports;`);
 await exec(sql('erasure'));
 const friendCount=async()=>Number((await rows("select sum((v->>'friends')::int) n from jsonb_array_elements(cv_ops.analytics((now() at time zone 'Asia/Tokyo')::date)->'days') v"))[0].n);
 assert.equal(await friendCount(),1);
 const backup=await db.dumpDataDir('none');
 const ref=await start(other);
 await assert.rejects(consent(other,ref),/stale_request/);
 await denied(preview(ref));
 await enable(db);
 assert.equal((await rows('select cv_ops.stop_reason($1) reason',[developer]))[0].reason,'protected');
 assert.equal((await rows('select cv_ops.stop_reason($1) reason',[admin]))[0].reason,'protected');
 await exec("update cv_ops.erasure_gate set realtime_verified=false");
 await assert.rejects(consent(other,ref),/stale_request/);
 await exec("update cv_ops.erasure_gate set realtime_verified=true");
 await denied(preview(ref,google));
 await denied(call(admin,'cv_ops.erasure_step($1,\'claim\',gen_random_uuid())',[ref]));
 await denied(preview(ref,developer));
 await denied(preview(ref,admin));
 await assert.rejects(consent(google,ref),/stale_request/);
 assert.equal((await review(ref,1,'ready')).result,'conflict');
 await consent(other,ref);
 assert.equal((await review(ref,2,'ready')).result,'ok');
 await exec("update auth.sessions set aal='aal1' where user_id='"+executor+"'");
 await denied(preview(ref));
 await exec("update auth.sessions set aal='aal2' where user_id='"+executor+"'");
 const {nonce}=await preview(ref);
 await assert.rejects(call(executor,"cv_ops_erase($1,3,$2,'wrong',true,true)",[ref,nonce]),/confirmation_required/);
 await assert.rejects(queue(ref,nonce,false),/confirmation_required/);
 await call(other,"cv_deletion_request('cancel',$1)",[ref]);
 await assert.rejects(queue(ref,nonce),/stale_request/);
 const ref2=(await call(other,"cv_deletion_request('submit',$1)",[ref])).id;
 await review(ref2,0,'checking');
 await consent(other,ref2);
 await exec(`update cup_vision_matches set status='active' where player_a='${other}'`);
 assert.equal((await review(ref2,2,'ready')).result,'conflict');
 await exec(`update cup_vision_matches set status='completed',completed_at=now() where player_a='${other}'`);
 assert.equal((await review(ref2,2,'ready')).result,'conflict');
 await exec("update cup_vision_matches set completed_at=now()-interval '20 minutes'");
 await exec(`insert into cv_ops.preservation values('${other}','dispute',now()+interval '2 days')`);
 assert.equal((await review(ref2,2,'ready')).result,'conflict');
 await exec(`delete from cv_ops.preservation;insert into storage.objects(owner_id) values('${other}')`);
 assert.equal((await review(ref2,2,'ready')).result,'conflict');
 await exec("delete from storage.objects");
 await review(ref2,2,'ready');
 const p=await preview(ref2);
 assert.equal(p.messages,2);
 await exec(`delete from cv_ops.admins where player='${executor}'`);
 await denied(queue(ref2,p.nonce));
 await exec(`insert into cv_ops.admins(player) values('${executor}');insert into cv_ops.executors values('${executor}')`);
 await trust(db);
 const fresh=await preview(ref2);
 await assert.rejects(queue(ref2,p.nonce),/confirmation_required/);
 assert.equal((await queue(ref2,fresh.nonce)).result,'queued');
 await assert.rejects(queue(ref2,fresh.nonce),/stale_request/);
 await denied(call(other,'cv_ensure_profile(null)'));
 await assert.rejects(exec(sql('deletion_guard_rollback')),/Keep the global guard/);
 await exec('rollback');
 const ticket=randomUUID();
 await exec("update cv_ops.erasure_jobs set consent_until=now()-interval '1 second'");
 await assert.rejects(step(ref2,'claim',ticket),/consent_required/);
 await exec("update cv_ops.erasure_jobs set consent_until=(select consent_at+interval '24 hours' from cv_ops.deletion_requests where id='"+ref2+"')");
 await assert.rejects(call(developer,"cv_friend_finish(gen_random_uuid(),$1)",[other]),/peer_unavailable/);
 await assert.rejects(call(developer,"cv_chat_send($1,'frozen')",[other]),/peer_unavailable|invalid_message/);
 await step(ref2,'claim',ticket);
 await assert.rejects(step(ref2,'claim',randomUUID()),/leased/);
 await assert.rejects(step(ref2,'verify',ticket),/out_of_order/);
 await exec("update cv_ops.erasure_jobs set lease_until=now()+interval '10 seconds'");
 await assert.rejects(step(ref2,'purge',ticket),/renew_required/);
 await exec("update cv_ops.erasure_jobs set lease_until=now()-interval '1 minute'");
 await assert.rejects(processJob(ref2,step,log,async()=>{throw Error('offline')}),/offline/);
 assert.equal((await rows('select state from cv_ops.erasure_jobs'))[0].state,'failed');
 const recovery=(actor,ref,v,act)=>call(actor,'cv_ops_recover($1,$2,$3,$4)',[ref,v,act,act+' '+ref]);
 const revision=async ref=>(await rows('select revision from cv_ops.erasure_jobs where id=$1',[ref]))[0].revision;
 const alternate=id(10);
 await exec(`insert into cv_ops.admins(player) values('${alternate}');
   insert into cv_ops.executors(player) values('${alternate}');
   update auth.users set is_anonymous=false where id='${alternate}';`);
 await trust(db);
 await assert.rejects(recovery(executor,ref2,await revision(ref2),'withdraw'),/unsafe_recovery/);
 await exec("delete from cv_ops.admins where player='"+admin+"'");
 await assert.rejects(step(ref2,'claim',randomUUID()),/not_authorized/);
 assert.equal((await recovery(alternate,ref2,await revision(ref2),'reassign')).result,'proposed');
 await assert.rejects(step(ref2,'claim',randomUUID()),/recovery_pending/);
 await assert.rejects(recovery(alternate,ref2,await revision(ref2),'reassign'),/second_approval_required/);
 assert.equal((await recovery(executor,ref2,await revision(ref2),'reassign')).result,'reapproved');
 await exec("insert into cv_ops.admins(player) values('"+admin+"')");
 await trust(db);
 await assert.rejects(processJob(ref2,step,log,async()=>{}),/not_erased/);
 await assert.rejects(processJob(ref2,step,log,async u=>{await auth(u);throw Error('lost reply')}),/lost reply/);
 // Only this disposable database simulates time passing and a normally
 // authorized later window. No gate or proof check is bypassed by production code.
 await db.query(`update cv_ops.erasure_jobs set proof_at=now()-interval '5 minutes' where id=$1`,[ref2]);
 await assert.rejects(processJob(ref2,step,log,assert.fail),/approval_expired/);
 await exec("update cv_ops.erasure_gate set enabled_until=now()-interval '1 second'");
 await assert.rejects(processJob(ref2,step,log,assert.fail),/not_authorized/);
 await exec("update cv_ops.erasure_gate set enabled_until=now()+interval '10 minutes'");
 await exec("update cv_guard.budgets set minute=minute-1 where bucket='ops_write'");
 const renew=(actor,v)=>call(actor,'cv_ops_renew($1,$2,$3)',[ref2,v,'renew '+ref2]);
 await assert.rejects(renew(alternate,await revision(ref2)),/unsafe_renewal/);
 assert.equal(await renew(executor,await revision(ref2)),true);
 // Reconciliation on the original, authorized path needs no second Auth delete.
 await processJob(ref2,step,log,assert.fail);
 await processJob(ref2,step,log,assert.fail);
 await denied(call(other,'cv_ensure_profile(null)'));
 await assert.rejects(call(developer,"cv_friend_finish(gen_random_uuid(),$1)",[other]),/peer_unavailable/);
 assert.deepEqual(await rows('select * from cup_vision_profiles where user_id=$1',[developer]),before);
 assert.deepEqual(await rows("select state,player from cv_ops.erasure_jobs"),[{state:'complete',player:null}]);
 assert.equal((await rows('select distinct player_a from cup_vision_matches where account_a is null and recovery_a is null')).length,2);
 const history=await call(developer,"(select jsonb_agg(h) from cv_history_filtered(0,'LOSE') h)");
 assert.equal(history.length,2);
 assert.equal(history[0].opponent,'退会済み');
 assert.equal(history[0].my_score,300);
 assert.equal(history[0].their_score,520);
 assert.equal(history[0].delta,-16);
 assert.equal(await call(developer,'(select count(*)::int from cv_my_history())'),2);
 assert.equal(await call(developer,"(select count(*)::int from cv_leaderboard('rating') where display_name='ミナト')"),0);
 for(const tab of ['cv_chat_reports','cv_chat_messages','cv_ops.reviews','cv_tower'])
   assert.equal((await rows('select * from '+tab)).length,0);
 assert.equal((await rows('select * from cv_friend_finishes where player=$1 and opponent<>$2',[developer,other])).length,1);
 assert.equal(await friendCount(),1);
 // Separate test batches simulate distinct minutes, keeping live write limits unchanged.
 await exec("update cv_guard.budgets set minute=minute-1 where bucket='ops_write'");
 const g=await ready(google);
 await assert.rejects(queue(g,fresh.nonce),/confirmation_required/);
 const proof=await preview(g);
 await queue(g,proof.nonce);
 await processJob(g,step,log,async(u,dispatch)=>{await dispatch();await auth(u);});
 assert.equal((await rows('select * from auth.identities')).length,0);
 assert.deepEqual(log.check([developer]),[]);
 assert.equal(fs.readFileSync(file,'utf8').includes(other),false);
 const held=await ready(id(9));
 await queue(held,(await preview(held)).nonce);
 await recovery(alternate,held,0,'withdraw');
 await recovery(executor,held,1,'withdraw');
 assert.equal((await call(id(9),"cv_deletion_request('status')")).state,'withdrawn');
 await assert.rejects(step(held,'claim',randomUUID()),/unknown_job/);
 await exec(sql('erasure_check'));
 await exec("delete from cv_test.developers where player='"+developer+"'");
 const finalPeer=await ready(developer);
 await queue(finalPeer,(await preview(finalPeer)).nonce);
 await processJob(finalPeer,step,log,auth);
 assert.equal((await rows("select count(*)::int n from cup_vision_matches"))[0].n,0);
 assert.equal(await friendCount(),0);
 const {PGlite}=require('@electric-sql/pglite');
 // Full synthetic data-directory recovery to a separate, in-process
 // PostgreSQL instance. The deletion ledger is outside either backup.
 const scanLocal=(instance,checkpoint=log)=>scan({
   query:(query,args)=>query.startsWith('set local')?instance.exec(query):instance.query(query,args)
 },checkpoint);
 const restored=new PGlite({loadDataDir:backup});
 try{
   const users=(await restored.query('select id from auth.users')).rows;
   assert.deepEqual(log.check(users.map(r=>r.id)).sort(),[ref2,g,finalPeer].sort());
   assert.equal((await restored.query('select cv_ops.erasure_enabled() as active')).rows[0].active,false);
   const {hits}=await scanLocal(restored);
   assert.deepEqual([...hits.keys()].sort(),[ref2,g,finalPeer].sort());
   for(const ref of [ref2,g,finalPeer])assert.ok(hits.get(ref).has('auth.users'));
   // A restored copy with prior subjects is quarantined; the scanner never
   // mutates a restored account. There is no expose/serve step in this test.
   assert.equal((await restored.query('select count(*)::int n from auth.users')).rows[0].n,users.length);
 }finally{await restored.close();}
 const postErase=new PGlite({loadDataDir:await db.dumpDataDir('none')});
 try {
   const {hits}=await scanLocal(postErase);
   // Production scanner also flags retained request IDs for manual review.
   // Never exempt a table or an audit entry from that policy.
   assert.deepEqual([...hits.keys()].sort(),[ref2,g,finalPeer].sort());
   assert.deepEqual([...new Set([...hits.values()].flatMap(tables=>[...tables]))].sort(),
     ['cv_ops.audit','cv_ops.erasure_jobs']);
   const fixtureIds=new Map([[other,ref2],[google,g],[developer,finalPeer]]);
   const subjectOnly={matcher:()=>id=>fixtureIds.has(id)?[fixtureIds.get(id)]:[]};
   assert.equal((await scanLocal(postErase,subjectOnly)).hits.size,0,
     'fully restored post-erasure fixture must have no known subject ID');
 } finally { await postErase.close(); }
});
