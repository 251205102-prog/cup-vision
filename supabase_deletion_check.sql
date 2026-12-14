-- Read only, before / after as SQL Editor owner. Keep results private.
begin read only;
select count(*) accounts,(select count(*) from public.cup_vision_profiles) profiles,
 (select sum(rating) from public.cup_vision_profiles) rp,
 (select count(*) from public.cup_vision_matches) matches,
 (select count(*) from public.cv_chat_messages) messages,
 (select count(*) from public.cv_chat_reports) reports,
 (select count(*) from public.cv_daily_players) daily,
 (select sum(cardinality(unlocked)) from public.cv_tower) skins,
 (select count(*) from cv_ops.admins) admins,
 (select enforce from cv_guard.integrity_mode) enforced
 from auth.users;
select setdatabase,setrole::regrole,c from pg_db_role_setting s cross join lateral unnest(s.setconfig) c
 where split_part(c,'=',1)='pgrst.db_pre_request';
select table_name,column_name from information_schema.columns where table_schema='auth' and
 ((table_name='sessions' and column_name in ('id','user_id','not_after')) or
 (table_name='users' and column_name in ('id','deleted_at')));
select conrelid::regclass as child,confrelid::regclass as parent,pg_get_constraintdef(oid)
 from pg_constraint where contype='f' and (connamespace::regnamespace::text in ('public','cv_ops','cv_guard','cv_test')
 or confrelid='auth.users'::regclass) order by 1,2;
select tgrelid::regclass,tgname,tgenabled,tgfoid::regprocedure from pg_trigger t
 join pg_class c on c.oid=t.tgrelid where not tgisinternal
 and relnamespace::regnamespace::text in ('public','cv_ops','cv_guard','cv_test','auth') order by 1,2;
select n.nspname,c.relname,c.relrowsecurity,r.rolname,
 has_schema_privilege(r.oid,n.oid,'usage') schema_access,
 has_any_column_privilege(r.oid,c.oid,'select,insert,update,references') column_access,
 has_table_privilege(r.oid,c.oid,'delete,truncate,trigger') other_access
 from pg_class c join pg_namespace n on n.oid=c.relnamespace cross join pg_roles r
 where n.nspname in ('public','cv_ops','cv_guard','cv_test') and c.relkind in ('r','v','p')
 and r.rolname in ('anon','authenticated') order by 1,2,4;
select schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check from pg_policies
 where schemaname in ('public','cv_ops','cv_guard','cv_test') order by 1,2,3;
select n.nspname,p.oid::regprocedure,p.prosecdef,
 array(select cfg from unnest(p.proconfig) cfg where cfg like 'search_path=%') path,
 has_function_privilege('anon',p.oid,'execute') guest,
 has_function_privilege('authenticated',p.oid,'execute') signed_in
 from pg_proc p join pg_namespace n on p.pronamespace=n.oid
 where n.nspname in ('cv_ops','cv_guard','cv_test') or (n.nspname='public' and left(proname,3)='cv_')
 order by 1,2;
select pubname,schemaname,tablename from pg_publication_tables
 where schemaname in ('cv_ops','cv_guard','cv_test','public');
commit;
