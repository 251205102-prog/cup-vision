-- Separate rollout for a dedicated CUP VISION project, AFTER deletion_requests.
-- Global PostgREST setting. Never replace another guard. Inspect custom roles first.
begin;
set local search_path=pg_catalog,pg_temp;
set local lock_timeout='5s';
select pg_advisory_xact_lock(hashtextextended('cv_ops.install',0));
do $$
begin
  if to_regprocedure('cv_ops.live_player()') is null or
    not exists(select from pg_namespace where nspname='cv_ops' and nspowner=current_user::regrole)
    then raise exception 'Check deletion_requests installation'; end if;
  if exists(select from pg_db_role_setting s cross join lateral unnest(s.setconfig) c
    where s.setrole in (0,'authenticator'::regrole) and split_part(c,'=',1)='pgrst.db_pre_request'
      and not (s.setdatabase=0 and s.setrole='authenticator'::regrole and c='pgrst.db_pre_request=public.cv_data_guard'))
    then raise exception 'Existing pre-request hook. Integrate manually.'; end if;
end;
$$;

create or replace function public.cv_session_valid() returns boolean
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
  return cv_ops.live_player() is not null;
exception when insufficient_privilege then return false;
end;
$$;
revoke all on function public.cv_session_valid() from public,anon,authenticated;
grant execute on function public.cv_session_valid() to authenticated;

-- Run in the caller's role. Allow existing guest leaderboard reads without a session.
create or replace function public.cv_data_guard() returns void
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
  if current_user='authenticated' then
    if not public.cv_session_valid() then raise exception 'session_required' using errcode='42501'; end if;
  end if;
end;
$$;
revoke all on function public.cv_data_guard() from public,anon,authenticated;
grant execute on function public.cv_data_guard() to anon,authenticated,service_role;

-- Postgres Changes does not go through PostgREST. Keep all existing chat restrictions.
drop policy if exists cv_chat_live_session on public.cv_chat_messages;
create policy cv_chat_live_session on public.cv_chat_messages as restrictive for select
  to authenticated using ((select public.cv_session_valid()));

alter role authenticator set pgrst.db_pre_request='public.cv_data_guard';
notify pgrst,'reload schema';
notify pgrst,'reload config';
commit;
