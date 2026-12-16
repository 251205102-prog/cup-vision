-- Read-only. No tokens, code, secret, session or factor IDs.
begin read only;
select count(*) admins,count(*) filter(where p.enforced) enforced,
 count(*) filter(where p.suspended) suspended,count(*) filter(where p.solo) solo,
 count(*) filter(where p.enforced and not p.suspended and not exists(
  select from auth.mfa_factors f where f.user_id=a.player and f.factor_type='totp'
    and f.status='verified' and f.id=any(p.trusted))) missing_trusted
 from cv_ops.admins a left join cv_ops.mfa_policy p using(player);
select cv_ops.erasure_enabled() erasure_enabled,
 (select count(*) from cv_ops.mfa_intents where started>now()-interval '2 minutes') pending,
 (select count(*) from cv_ops.erasure_jobs where player is not null and
  (proof_at is null or proof_at<=now()-interval '4 minutes 30 seconds')) review;
select c.relname,c.relrowsecurity,r.rolname,has_schema_privilege(r.oid,'cv_ops','usage,create') schema_access,
 has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,trigger') direct_access,
 has_any_column_privilege(r.oid,c.oid,'select,insert,update,references') column_access
 from pg_class c cross join pg_roles r where c.relnamespace='cv_ops'::regnamespace
 and c.relname in ('mfa_policy','mfa_intents') and r.rolname in ('anon','authenticated','service_role');
select p.oid::regprocedure,p.prosecdef,p.proconfig,
 has_function_privilege('anon',p.oid,'execute') guest,
 has_function_privilege('authenticated',p.oid,'execute') signed_in
 from pg_proc p where p.pronamespace='cv_ops'::regnamespace
 or (p.pronamespace='public'::regnamespace and p.proname like 'cv_ops_%');
select count(*) private_publications from pg_publication_tables where schemaname='cv_ops';
select action,result,count(*) events from cv_ops.audit where action like 'mfa_%' or action='renew_worker' group by 1,2;
commit;
