const {sql,id}=require('./ops-fixture.js');
const executor=id(4);
async function migrate(db){
  await db.exec(`alter table auth.users add column is_anonymous boolean not null default true;
    alter table auth.sessions add column created_at timestamptz default now();
    create table auth.identities(user_id uuid references auth.users on delete cascade,provider text);
    create schema storage; create table storage.objects(owner uuid,owner_id text);
    update auth.users set is_anonymous=false where id='${executor}';
    insert into cv_ops.admins(player) values('${executor}');`);
  await db.exec(sql('erasure'));
  await db.exec(`alter table auth.sessions add column aal text,add column factor_id uuid;
    create table auth.mfa_factors(id uuid primary key,user_id uuid references auth.users on delete cascade,factor_type text,status text);
    create table auth.mfa_amr_claims(session_id uuid references auth.sessions on delete cascade,authentication_method text,updated_at timestamptz);`);
  await db.exec(sql('admin_mfa'));
  await trust(db);
}
async function trust(db){
  await db.exec(`update auth.users set is_anonymous=false where id in(select player from cv_ops.admins);
    insert into auth.mfa_factors select md5('factor'||player::text)::uuid,player,'totp','verified' from cv_ops.admins on conflict do nothing;
    update auth.sessions s set aal='aal2',factor_id=f.id from auth.mfa_factors f where s.user_id=f.user_id;
    insert into cv_ops.mfa_policy(player,trusted) select user_id,array[id] from auth.mfa_factors
      where user_id in(select player from cv_ops.admins) on conflict do nothing;
    delete from auth.mfa_amr_claims m using auth.sessions s,cv_ops.mfa_policy p where
     s.id=m.session_id and p.player=s.user_id and p.changed>m.updated_at;
    insert into auth.mfa_amr_claims select id,'totp',clock_timestamp() from auth.sessions where aal='aal2' and not exists(select from auth.mfa_amr_claims m where m.session_id=sessions.id)`);
}
const elevated=u=>`select set_config('request.jwt.claims',json_build_object('session_id',md5('${u}')::uuid,
  'aal','aal2','amr',json_build_array(json_build_object('method','totp','timestamp',floor(extract(epoch from
  (select updated_at from auth.mfa_amr_claims where session_id=md5('${u}')::uuid))))))::text,true);`;
async function intent(tx,u,act,ref,v){
  // Simulate the wait and fresh AMR after preparing a single test intent.
  await tx.query("select cv_ops_begin_step($1,$2,$3)",[act,ref,v]);
  await tx.exec(`update cv_ops.mfa_intents set started=now()-interval '5 seconds' where actor='${u}';
    update auth.mfa_amr_claims set updated_at=clock_timestamp() where session_id=md5('${u}')::uuid;`);
}
const enable=db=>db.exec(`alter publication supabase_realtime set (publish='insert, update');
  insert into cv_ops.executors values('${executor}');
  update cv_ops.erasure_gate set project_ref=repeat('x',20),google_verified=true,realtime_verified=true,guard_verified=true,
    recovery_verified=true,enabled_until=now()+interval '1 hour'`);
module.exports={migrate,executor,enable,trust,elevated,intent};
