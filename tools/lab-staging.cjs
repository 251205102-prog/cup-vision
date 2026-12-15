'use strict';
// Only local Docker. Cron and Storage are minimal fixtures as in lab.cjs.
const assert=require('node:assert/strict');
const {stack}=require('./lab-stack.cjs');
const {install,check}=require('./staging-db.cjs');
async function initialize(db){
  await db.query('revoke usage on schema public from public,anon,authenticated; grant usage on schema public to supabase_auth_admin');
  await db.query('alter default privileges in schema public grant execute on functions to service_role');
  await install(db,{dry:true,lab:true});
  assert.equal((await db.query("select to_regnamespace('cv_ops') ns")).rows[0].ns,null);
  await install(db,{lab:true});
  await assert.rejects(install(db,{lab:true}),/empty staging/);
  for(const sql of ['alter table public.cv_tower disable row level security',
    'grant select on cv_chat_messages to anon','grant update(body) on cv_chat_messages to authenticated',
    'grant execute on function public.cv_test_status() to authenticated',
    'revoke execute on function public.cv_ensure_profile(text) from authenticated',
    'alter publication supabase_realtime set (publish=\'insert,update,delete\')']){
    await db.query('begin');
    await db.query(sql);
    await assert.rejects(check(db),/Staging checks failed/);
    await db.query('rollback');
  }
  await check(db);
  console.log('PASS staging rollback, install, reinstallation refusal, RLS and ACL drift checks');
}
async function run({db,auth,rest,anon}){
  const settings=await fetch(auth+'/settings',{headers:{Authorization:'Bearer '+anon}});
  assert.equal(require('./staging-site.cjs').anonymousEnabled(await settings.json()),true);
  const request=(path,token,body)=>fetch(rest+'/'+path,{redirect:'error',headers:{
    Authorization:'Bearer '+token,'Content-Type':'application/json'},method:body?'POST':'GET',
    body:body?JSON.stringify(body):undefined});
  const deny=async promise=>assert.ok([401,403,404].includes((await promise).status));
  assert.equal((await request('rpc/cv_leaderboard',anon,{p_sort:'rating'})).status,200);
  await deny(request('cv_chat_messages',anon));
  await deny(request('rpc/cv_ensure_profile',anon,{p_name:null}));
  const reg=await fetch(auth+'/signup',{method:'POST',headers:{Authorization:'Bearer '+anon,
    'Content-Type':'application/json'},body:'{}'});
  const token=(await reg.json()).access_token;
  assert.ok(token);
  assert.equal((await request('rpc/cv_ensure_profile',token,{p_name:null})).status,200);
  await deny(request('cup_vision_profiles',token));
  await deny(request('rpc/cv_ops_security',token,{}));
  await deny(request('rpc/cv_test_status',token,{}));
  assert.equal((await request('cv_chat_messages',token)).status,200);
  const own=await request('rpc/cv_deletion_request',token,{p_action:'submit'});
  assert.equal(own.status,200);
  const requestId=(await own.json()).id;
  assert.ok(requestId);
  assert.equal((await request('rpc/cv_deletion_request',token,{p_action:'cancel',p_request:requestId})).status,200);
  await check(db);
  console.log('PASS local Auth settings, PostgREST public, guest and protected routes, request and cancel');
}
stack(run,initialize).catch(e=>{console.error('FAIL',e.code||'',e.message.slice(0,180),e.position||'');process.exitCode=1;});
