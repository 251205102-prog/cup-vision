-- Read-only before/after. Run as the migration owner. Never publish output.
begin read only;
select enforce,(select count(*) from auth.users) accounts,
  (select count(*) from public.cup_vision_profiles) profiles,
  (select count(*) from public.cup_vision_matches) matches,
  (select sum(rating) from public.cup_vision_profiles) rp,
  (select count(*) from public.cv_chat_reports) reports,
  (select count(*) from public.cv_chat_messages) messages,
  (select count(*) from cv_guard.signals) signals,
  (select sum(cardinality(unlocked)) from public.cv_tower) skins
from cv_guard.integrity_mode;
select r.rolname,c.relname,c.relkind,c.relrowsecurity,
  has_schema_privilege(r.oid,n.oid,'usage') as schema_access,
  has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate') as table_access
from pg_class c join pg_namespace n on c.relnamespace=n.oid cross join pg_roles r
where n.nspname='cv_ops' and c.relkind in ('r','v') and r.rolname in ('anon','authenticated');
select p.oid::regprocedure,p.prosecdef,p.proconfig,
  has_function_privilege('anon',p.oid,'execute') as guest,
  has_function_privilege('authenticated',p.oid,'execute') as signed_in
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='cv_ops'
  or (n.nspname='public' and p.proname in ('cv_ops_read','cv_ops_review','cv_activity'));
select * from pg_publication_tables where schemaname='cv_ops';
select jobname,active,schedule from cron.job where jobname in
  ('cv-expire-connections','cv-cleanup-connection-logs','cv-cleanup-integrity','cv-cleanup-operations');
commit;
