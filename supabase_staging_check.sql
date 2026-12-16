-- Read only. Every column must be true. For this staging project only.
with allowed(sig) as (values
 ('public.cv_ensure_profile(text)'),
 ('public.cv_issue_ticket()'),
 ('public.cv_start_ranked_match(uuid,text,uuid)'),
 ('public.cv_submit_ranked_result(uuid,text,integer,integer,boolean)'),
 ('public.cv_forfeit_active_match(uuid,text)'),
 ('public.cv_match_pulse(uuid)'),
 ('public.cv_connection_state(uuid)'),
 ('public.cv_recovery_exchange(uuid,text,jsonb)'),
 ('public.cv_my_match_state(uuid,text)'),
 ('public.cv_round_score(uuid,integer,integer,integer)'),
 ('public.cv_friend_connection(uuid,uuid)'),
 ('public.cv_friend_finish(uuid,uuid)'),
 ('public.cv_history_filtered(integer,text)'),
 ('public.cv_my_history(integer)'),
 ('public.cv_chat_allowed(uuid)'),
 ('public.cv_chat_send(uuid,text)'),
 ('public.cv_chat_read(uuid,bigint)'),
 ('public.cv_chat_seen(uuid,bigint)'),
 ('public.cv_chat_block(uuid,boolean)'),
 ('public.cv_chat_report(bigint)'),
 ('public.cv_inbox()'),
 ('public.cv_daily_start(uuid,date)'),
 ('public.cv_daily_step(uuid,integer,text,integer)'),
 ('public.cv_daily_board(date)'),
 ('public.cv_collection(text)'),
 ('public.cv_tower_play(uuid,bigint,text,integer)'),
 ('public.cv_tower_v5_board()'),
 ('public.cv_leaderboard(text)'),
 ('public.cv_chat_floor()'),
 ('public.cv_data_guard()'),
 ('public.cv_session_valid()'),
 ('public.cv_rank_open(uuid,text,uuid)'),
 ('public.cv_rank_identity(uuid,text,uuid,boolean,boolean)'),
 ('public.cv_rank_round(uuid,text,uuid,integer,boolean,jsonb,jsonb)'),
 ('public.cv_challenge(text,uuid,bigint,text,integer,uuid,date)'),
 ('public.cv_activity(text,boolean)'),
 ('public.cv_ops_read(text,jsonb)'),
 ('public.cv_ops_review(text,text,text,text,integer)'),
 ('public.cv_deletion_request(text,uuid)'),
 ('public.cv_ops_deletions(integer,text)'),
 ('public.cv_ops_deletion_review(uuid,integer,text)'),
 ('public.cv_ops_recover(uuid,integer,text,text)'),
 ('public.cv_erasure_consent(uuid,integer)'),
 ('public.cv_ops_erase(uuid,integer,uuid,text,boolean,boolean)'),
 ('public.cv_ops_renew(uuid,integer,text)'),
 ('public.cv_ops_security()'),
 ('public.cv_ops_begin_step(text,uuid,integer)'),
 ('public.cv_ops_mfa_change(text,uuid)')
), roles as (select oid,rolname,rolbypassrls from pg_roles where rolname in ('anon','authenticated')),
objects as (
 select c.oid,c.relkind,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('cv_guard','cv_test','cv_ops') or
  (n.nspname='public' and (left(c.relname,3)='cv_' or left(c.relname,11)='cup_vision_'))
), endpoints as (
 select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname in ('cv_guard','cv_test','cv_ops') or (n.nspname='public' and left(p.proname,3)='cv_')
)
select
 (select count(*)=2 and bool_and(not rolbypassrls and has_schema_privilege(oid,'public','usage')
   and not has_schema_privilege(oid,'public','create')) from roles)
 and not exists(select from roles r cross join pg_namespace n where n.nspname in ('cv_guard','cv_test','cv_ops')
    and has_schema_privilege(r.oid,n.oid,'usage,create')) as schemas,
 (select count(*)=33 and bool_and(relrowsecurity) from objects where relkind in ('r','p')) as rls,
 not exists(select from objects o cross join roles r where o.relkind in ('r','p','v','m','f') and
   (has_any_column_privilege(r.oid,o.oid,'insert,update,references')
    or has_table_privilege(r.oid,o.oid,'delete,truncate,trigger')
    or has_any_column_privilege(r.oid,o.oid,'select') <>
       (r.rolname='authenticated' and o.oid='public.cv_chat_messages'::regclass)))
 and has_table_privilege('authenticated','public.cv_chat_messages','select')
 and not exists(select from objects o cross join roles r where o.relkind='S'
   and has_sequence_privilege(r.oid,o.oid,'usage,select,update')) as table_acl,
 not exists(select from endpoints p where has_function_privilege('service_role',p.oid,'execute')
    <> (p.oid='public.cv_data_guard()'::regprocedure))
 and not exists(select from objects o where o.relkind in ('r','p','v','m','f') and
    (has_any_column_privilege('service_role',o.oid,'select,insert,update,references')
      or has_table_privilege('service_role',o.oid,'delete,truncate,trigger'))) as service_acl,
 not exists(select from allowed where to_regprocedure(sig) is null)
 and not exists(select from endpoints p cross join roles r where
   has_function_privilege(r.oid,p.oid,'execute') <> case when r.rolname='anon'
     then p.oid in ('public.cv_leaderboard(text)'::regprocedure,'public.cv_data_guard()'::regprocedure)
     else exists(select from allowed where to_regprocedure(sig)=p.oid) end) as rpc_acl,
 (select count(*)=4 and bool_and(cmd='SELECT' and roles=array['authenticated']::name[] and
   case policyname when 'cv_chat_participant' then permissive='PERMISSIVE' and qual like '%auth.uid()%'
    when 'cv_chat_after_reset' then permissive='RESTRICTIVE' and qual like '%cv_chat_floor%'
    when 'cv_guard_chat' then permissive='RESTRICTIVE' and qual like '%cv_chat_allowed%'
    when 'cv_chat_live_session' then permissive='RESTRICTIVE' and qual like '%cv_session_valid%'
    else false end) from pg_policies where schemaname='public' and tablename='cv_chat_messages') as chat,
 (select count(*)=1 and bool_and(t.schemaname='public' and t.tablename='cv_chat_messages'
    and p.pubinsert and p.pubupdate and not p.pubdelete and not p.pubtruncate)
    from pg_publication p join pg_publication_tables t using(pubname) where pubname='supabase_realtime')
 and not exists(select from pg_publication_tables t join pg_publication p using(pubname)
   where t.schemaname in ('cv_ops','cv_guard','cv_test') or
     (t.schemaname='public' and t.tablename='cv_chat_messages' and p.pubdelete)) as realtime,
 exists(select from pg_db_role_setting where setrole='authenticator'::regrole and setdatabase=0
   and 'pgrst.db_pre_request=public.cv_data_guard'=any(setconfig))
 and not exists(select from pg_db_role_setting r cross join lateral unnest(r.setconfig) entry
   where r.setrole in (0,'authenticator'::regrole) and split_part(entry,'=',1)='pgrst.db_pre_request'
   and entry<>'pgrst.db_pre_request=public.cv_data_guard')
 and exists(select from cv_guard.integrity_mode where enforce) as guard,
 (select count(*)=4 and count(distinct jobname)=4 and bool_and(active)
   from cron.job where username=current_user and database=current_database() and jobname in
   ('cv-expire-connections','cv-cleanup-connection-logs','cv-cleanup-integrity','cv-cleanup-operations')) as jobs,
 exists(select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg'
   and enabled_until<=clock_timestamp()) and not cv_ops.erasure_enabled()
   and not exists(select from cv_ops.mfa_policy where enforced or solo) as safe_default;
