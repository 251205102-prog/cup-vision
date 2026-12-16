-- Emergency rollback ONLY for an installation with no previous pre-request hook.
-- Keep all applications, audit rows, session checks on new RPCs and existing chat policies.
begin;
set local search_path=pg_catalog,pg_temp;
set local lock_timeout='5s';
select pg_advisory_xact_lock(hashtextextended('cv_ops.install',0));
do $$
begin
  if to_regclass('cv_ops.erasure_jobs') is not null then
    lock table cv_ops.erasure_jobs in access exclusive mode;
    if exists(select from cv_ops.erasure_jobs) or exists(select from cv_ops.erasure_gate where enabled_until>now())
      then raise exception 'Erasure history or window present. Keep the global guard.'; end if;
  end if;
  if not exists(select from pg_db_role_setting s where s.setrole='authenticator'::regrole
     and s.setdatabase=0 and 'pgrst.db_pre_request=public.cv_data_guard'=any(s.setconfig))
    then raise exception 'Not the CUP VISION guard. Check hook settings first.'; end if;
end;
$$;
alter role authenticator reset pgrst.db_pre_request;
drop policy if exists cv_chat_live_session on public.cv_chat_messages;
-- Leave helper functions in place for requests in flight during the config reload.
notify pgrst,'reload config';
commit;
