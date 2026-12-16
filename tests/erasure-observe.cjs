'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {fixture,id}=require('./ops-fixture.js');
const {install}=require('./deletion-fixture.js');
const {migrate}=require('./erasure-fixture.js');

const source=readFileSync(join(__dirname,'../tools/erasure-observe.sql'),'utf8');
const project='x'.repeat(20), request=id(501), subject=id(502);
const script=(p=project,r=request)=>source.replace('NULL::text',`'${p}'::text`).replace('NULL::uuid',`'${r}'::uuid`);

test('lab snapshot diagnoses a lost response without restarting or marking complete',async t=>{
 const db=await fixture();
 t.after(()=>db.close());
 await install(db); await migrate(db);
 await db.query("update cv_ops.erasure_gate set project_ref=$1,enabled_until=now()-interval '1 second'",[project]);
 await db.query(`insert into cv_ops.erasure_jobs(id,player,requested_at,state,stage,lease,lease_until,
   approved_at,approval_session,proof_at)
   values($1,$2,now(),'processing','auth',gen_random_uuid(),now()-interval '1 second',
     now()-interval '10 minutes',gen_random_uuid(),now()-interval '10 minutes')`,[request,subject]);
 const read=async q=>(await db.query(q,[request])).rows;
 const observe=async(p,r)=>{
   const results=await db.exec(script(p,r));
   return results.flatMap(result=>result.rows);
 };
 const blocked=[{observation:'blocked'}], absent=[{observation:'absence_observed'}];
 const original=await read('select * from cv_ops.erasure_jobs where id=$1');
 const audits=(await db.query('select count(*) from cv_ops.audit')).rows;
 await assert.rejects(db.query("select cv_ops.erasure_step($1,'claim',gen_random_uuid())",[request]),/not_authorized/);
 assert.deepEqual(await observe(),absent); // both gate and recorded proof expired
 assert.deepEqual(await observe(),absent); // duplicate observations change nothing
 assert.deepEqual(await read('select * from cv_ops.erasure_jobs where id=$1'),original);
 assert.deepEqual((await db.query('select count(*) from cv_ops.audit')).rows,audits);
 assert.deepEqual(await observe(project,id(503)),blocked);
 assert.deepEqual(await observe('z'.repeat(20)),blocked);
 await db.query('update cv_ops.erasure_jobs set lease_until=now()+interval \'3 minutes\' where id=$1',[request]);
 assert.deepEqual(await observe(),blocked); // worker not yet expired
 await db.query("update cv_ops.erasure_jobs set lease=null,lease_until=null,state='failed' where id=$1",[request]);
 assert.deepEqual(await observe(),absent); // worker exited and marked failed
 await db.query('insert into auth.users(id) values ($1)',[subject]);
 assert.deepEqual(await observe(),blocked); // still present or restored
 await db.query('delete from auth.users where id=$1',[subject]);
 await db.query('insert into storage.objects(owner) values ($1)',[subject]);
 assert.deepEqual(await observe(),blocked); // residual data, never exposed in output
 await db.query('delete from storage.objects where owner=$1',[subject]);
 await db.query("update cv_ops.erasure_jobs set proposal='reassign' where id=$1",[request]);
 assert.deepEqual(await observe(),blocked);
 await db.query('update cv_ops.erasure_jobs set proposal=null where id=$1',[request]);
 await db.exec('set role authenticated');
 await assert.rejects(observe(),{code:'42501'});
 await db.exec('rollback; reset role');
 assert.deepEqual(await observe(),absent);
});

test('observation covers every table in worker verify without using the write path',()=>{
 const migration=readFileSync(join(__dirname,'../supabase_erasure.sql'),'utf8');
 const existing=migration.split("elsif cmd='verify' and j.stage='auth' then")[1].split("then raise exception 'not_erased'")[0];
 const tables=new Set([...existing.matchAll(/exists\(select from ([a-z_]+\.[a-z_]+)/g)].map(m=>m[1]));
 assert.ok(tables.size>=14);
 for(const table of tables) assert.ok(source.includes('FROM '+table),table);
 assert.doesNotMatch(source,/\b(?:UPDATE|DELETE|INSERT|GRANT|SECURITY DEFINER|COMMIT|CREATE)\b/i);
});
