const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture,sql,developer,admin}=require('./ops-fixture.js');
const {install,claims}=require('./deletion-fixture.js');
const {migrate,executor,enable,elevated,intent}=require('./erasure-fixture.js');

test('MFA policy, targeted reauthentication, expiry, revocation and least privilege',async t=>{
 const db=await fixture(); t.after(()=>db.close());
 await install(db);await migrate(db);await enable(db);
 await db.exec(sql('admin_mfa'));
 await db.exec(sql('admin_mfa_check'));
 const run=(uid,expr,high=true)=>db.transaction(async tx=>{
   await tx.exec(`set local test.uid='${uid}';${(high?elevated:claims)(uid)}set local role authenticated`);
   return (await tx.query('select '+expr+' as v')).rows[0].v;
 });
 const deny=p=>assert.rejects(p,{code:'42501'});
 const check="cv_ops_read('check','{}')";
 await deny(run(developer,'cv_ops_security()'));
 await deny(run(developer,check));
 await deny(run(admin,'(select count(*) from cv_ops.mfa_policy)'));
 await deny(run(executor,"cv_ops.step_up('enroll',auth.uid(),0)"));
 await assert.rejects(db.exec("set role anon;select public.cv_ops_security()"),{code:'42501'});
 await db.exec("reset role");
 assert.ok((await run(admin,check,false)).authorized); // still opt-in
 await db.exec(`update cv_ops.mfa_policy set enforced=true,recovery_checked=true where player='${executor}'`);
 await deny(run(executor,check));
 await deny(run(executor,'cv_ops_deletions(0,\'open\')',false));
 await deny(run(executor,"cv_ops_review('reports','x','clear','',1)",false));
 assert.equal((await run(executor,'cv_ops_security()',false)).allowed,false);
 const begin=()=>db.transaction(async tx=>{
   await tx.exec(`set local test.uid='${executor}';update auth.mfa_amr_claims set updated_at=clock_timestamp();
     ${elevated(executor)}`);
   await intent(tx,executor,'enroll',executor,0);
 });
 const change="cv_ops_mfa_change('enroll',auth.uid())";
 await begin();
 await deny(run(executor,change,false));
 await deny(run(executor,"cv_ops_mfa_change('remove',auth.uid())"));
 await db.exec("update cv_ops.mfa_intents set started=now()-interval '3 minutes'");
 await deny(run(executor,change));
 await begin();
 assert.equal(await run(executor,change),true);
 await deny(run(executor,change));
 await begin();
 await db.exec(`update cv_ops.mfa_policy set suspended=true where player='${executor}'`);
 await deny(run(executor,change));
 await deny(run(executor,check));
 assert.equal((await run(executor,'cv_ops_security()')).suspended,true);
 await db.exec(`delete from cv_ops.admins where player='${executor}'`);
 await deny(run(executor,'cv_ops_security()'));
 await db.exec(`delete from auth.sessions where user_id='${admin}'`);
 await deny(run(admin,check));
});
