-- After erasure migration. Also compare supabase_deletion_check.sql before and after.
begin read only;
select cv_ops.erasure_enabled() enabled,google_verified,realtime_verified,guard_verified,
 recovery_verified,enabled_until,(project_ref is not null) project_bound,
 (select count(*) from cv_ops.executors) executors from cv_ops.erasure_gate;
select state,stage,result,count(*) jobs,min(changed_at) oldest_update from cv_ops.erasure_jobs group by 1,2,3;
select count(*) matches,count(*) filter(where retired_a or retired_b) detached,
 count(*) filter(where (not retired_a and account_a is distinct from player_a)
   or (not retired_b and account_b is distinct from player_b)
   or ((retired_a or retired_b) and (status='active' or recovery_a is not null or recovery_b is not null
     or round_plans is not null))) invalid
from public.cup_vision_matches;
select c.relname,c.relrowsecurity,r.rolname,has_schema_privilege(r.oid,'cv_ops','usage,create') schema_access,
 has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,trigger') direct_access,
 has_any_column_privilege(r.oid,c.oid,'select,insert,update,references') column_access
 from pg_class c cross join pg_roles r where c.relnamespace='cv_ops'::regnamespace and c.relkind='r'
 and c.relname in ('erasure_gate','erasure_jobs','executors','preservation')
 and r.rolname in ('anon','authenticated','service_role');
select p.oid::regprocedure,prosecdef,proconfig,has_function_privilege('anon',p.oid,'execute') guest,
 has_function_privilege('authenticated',p.oid,'execute') signed_in
 from pg_proc p where p.pronamespace in ('public'::regnamespace,'cv_ops'::regnamespace)
 and proname in ('cv_ops_recover','protect_change','cv_ops_erase','cv_erasure_consent','live_player','stop_reason','can_execute',
 'erasure_step','check_peer','erasure_enabled','cv_ops_deletions','cv_ops_deletion_review','cv_deletion_request');
select p.pubname,p.puballtables,p.pubinsert,p.pubupdate,p.pubdelete,p.pubtruncate,t.schemaname,t.tablename
 from pg_publication p left join pg_publication_tables t using(pubname)
 where p.pubname='supabase_realtime' or (t.schemaname='public' and t.tablename='cv_chat_messages')
 order by 1,7,8;
select stage,proposal,count(*) jobs,min(frozen_at) oldest_freeze,
 count(*) filter(where consent_until is null or consent_until<=now()) consent_check,
 count(*) filter(where lease_until>now()) leased
 from cv_ops.erasure_jobs where state<>'complete' group by stage,proposal;
select count(*) private_publications from pg_publication_tables where schemaname='cv_ops';
select count(*) storage_objects from storage.objects;
commit;
