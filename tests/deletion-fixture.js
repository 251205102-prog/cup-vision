const {sql}=require('./ops-fixture.js');
// Synthetic sessions only. PostgREST normally supplies both claims.
async function install(db){
  await db.exec(`create or replace function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create role authenticator; create role service_role;
    alter table auth.users add column deleted_at timestamptz;
    create table auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade,not_after timestamptz);
    insert into auth.sessions(id,user_id) select md5(id::text)::uuid,id from auth.users;`);
  await db.exec(sql('deletion_check'));
  for(const name of ['deletion_requests','deletion_guard'])await db.exec(sql(name));
}
const claims=u=>`select set_config('request.jwt.claims',json_build_object('session_id',md5('${u}')::uuid)::text,true);`;
module.exports={install,claims};
