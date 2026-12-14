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
}
const enable=db=>db.exec(`alter publication supabase_realtime set (publish='insert, update');
  insert into cv_ops.executors values('${executor}');
  update cv_ops.erasure_gate set project_ref=repeat('x',20),google_verified=true,realtime_verified=true,guard_verified=true,
    recovery_verified=true,enabled_until=now()+interval '1 hour'`);
module.exports={migrate,executor,enable};
