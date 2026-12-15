-- Applied only within tools/staging-db.cjs on a fresh dedicated staging DB.
begin;
set local search_path=pg_catalog,pg_temp;
do $$
declare t record;
begin
 if not exists(select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg'
   and enabled_until='-infinity' and not google_verified and not realtime_verified
   and not guard_verified and not recovery_verified) then raise exception 'wrong staging gate';end if;
 -- Re-assert RLS on every game table even with both dashboard automation switches off.
 for t in select c.oid::regclass rel,c.relkind from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where c.relkind in ('r','p','v','S') and (n.nspname in ('cv_ops','cv_guard','cv_test')
   or (n.nspname='public' and (left(relname,3)='cv_' or left(relname,11)='cup_vision_')))
 loop
   if t.relkind in ('r','p') then execute format('alter table %s enable row level security',t.rel);end if;
   if t.relkind='S' then execute format('revoke all on sequence %s from public,anon,authenticated,service_role',t.rel);
   else execute format('revoke all on table %s from public,anon,authenticated,service_role',t.rel);end if;
 end loop;
 -- Supabase can grant new public functions directly to service_role.
 for t in select oid::regprocedure fn from pg_proc where pronamespace='public'::regnamespace
    and left(proname,3)='cv_' and prokind='f'
 loop
   execute format('revoke all on function %s from service_role',t.fn);
 end loop;
end $$;
revoke all on schema cv_ops,cv_test,cv_guard from public,anon,authenticated,service_role;
revoke all on all functions in schema cv_ops,cv_test,cv_guard from public,anon,authenticated,service_role;
revoke create on schema public from public,anon,authenticated;
grant usage on schema public to anon,authenticated;
grant execute on function public.cv_data_guard() to service_role;
-- Existing migrations explicitly grant each callable RPC. Test data boundaries
-- are needed by erasure, but the test reset and status endpoints are not.
revoke all on function public.cv_test_status(),public.cv_test_reset(text,text,text,uuid,uuid,text)
 from public,anon,authenticated,service_role;
grant select on public.cv_chat_messages to authenticated;
grant execute on function public.cv_leaderboard(text),public.cv_data_guard() to anon,authenticated;
notify pgrst,'reload schema';
commit;
