-- Before and after. Run as SQL Editor owner. Inspect each result separately.
begin read only;
-- Effective privileges (including inherited and PUBLIC). Column grants included.
select n.nspname,c.relname,pg_get_userbyid(c.relowner) as owner,c.relrowsecurity as rls,c.relforcerowsecurity as forced,
  r.rolname,r.rolbypassrls,has_schema_privilege(r.oid,n.oid,'USAGE') as schema_usage,
  has_any_column_privilege(r.oid,c.oid,'select') as can_read,
  has_any_column_privilege(r.oid,c.oid,'insert,update,references') or
  has_table_privilege(r.oid,c.oid,'delete,truncate,trigger') as can_modify,
  c.relacl
from pg_class c join pg_namespace n on n.oid=c.relnamespace
cross join pg_roles r where r.rolname in ('anon','authenticated') and c.relkind in ('r','p','v','m')
and (n.nspname in ('cv_guard','cv_test') or
  (n.nspname='public' and (left(c.relname,3)='cv_' or left(c.relname,11)='cup_vision_')))
order by 1,2,6;

select schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check
from pg_policies where schemaname in ('cv_guard','cv_test') or
  (schemaname='public' and (left(tablename,3)='cv_' or left(tablename,11)='cup_vision_'))
order by 1,2,3;

select n.nspname,p.oid::regprocedure as rpc,pg_get_userbyid(p.proowner) as owner,
  p.prosecdef, array(select cfg from unnest(p.proconfig) cfg where cfg like 'search_path=%') as path,
  has_function_privilege('anon',p.oid,'execute') as guest,
  has_function_privilege('authenticated',p.oid,'execute') as signed_in,
  exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where a.grantee=0 and a.privilege_type='EXECUTE') as public_execute
from pg_proc p join pg_namespace n on p.pronamespace=n.oid
where n.nspname in ('cv_guard','cv_test') or (n.nspname='public' and left(p.proname,3)='cv_')
order by 1,2;
select nspname,has_schema_privilege('anon',oid,'create') as guest_create,
  has_schema_privilege('authenticated',oid,'create') as player_create
from pg_namespace where nspname in ('public','cv_guard','cv_test');
select pubname,schemaname,tablename from pg_publication_tables
  where pubname='supabase_realtime' and schemaname in ('public','cv_guard','cv_test');
select pg_get_userbyid(a.defaclrole) as owner,coalesce(n.nspname,'global') as scope,
  a.defaclobjtype,a.defaclacl from pg_default_acl a left join pg_namespace n on n.oid=a.defaclnamespace
  where n.nspname in ('public','cv_guard','cv_test') or a.defaclnamespace=0;
select n.nspname,c.relname,r.rolname,has_sequence_privilege(r.oid,c.oid,'usage,select,update') as sequence_access
from pg_class c join pg_namespace n on n.oid=c.relnamespace cross join pg_roles r
where c.relkind='S' and r.rolname in ('anon','authenticated') and
  (n.nspname in ('cv_test','cv_guard') or (n.nspname='public' and left(c.relname,3)='cv_'));
select count(*) as management_endpoints from pg_proc where pronamespace='public'::regnamespace
  and proname in ('cv_test_reset','cv_test_status');
-- Aggregates only. Compare during a quiet period.
select count(*) as profiles,sum(rating) as rp,sum(wins) as wins,sum(losses) as losses,
  (select count(*) from auth.users) as accounts,
  (select count(*) from public.cup_vision_matches) as matches,
  (select count(*) from public.cv_chat_messages) as messages,
  (select count(*) from public.cv_chat_messages where not seen) as unread,
  (select count(*) from public.cv_daily_players) as daily,
  (select sum(cardinality(unlocked)) from public.cv_tower) as skins,
  (select max(best_stage) from public.cv_tower) as tower_best
from public.cup_vision_profiles;
commit;
