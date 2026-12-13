-- Apply LAST after Tower v5 and (only in test installations) test tools.
-- Run as the owner of the game functions. No changes to player data.
begin;
set local search_path = pg_catalog, pg_temp;
set local lock_timeout = '5s';
-- No browser role needs to publish new RPCs/overloads.
revoke create on schema public from public,anon,authenticated;
create schema if not exists cv_guard;
do $$
begin
  if not exists(select from pg_namespace where nspname='cv_guard' and nspowner=current_user::regrole)
    then raise exception 'Check cv_guard owner'; end if;
end;
$$;
revoke all on schema cv_guard from public, anon, authenticated;

-- One counter per player and operation, never per request. Ephemeral on DB crash.
create unlogged table if not exists cv_guard.budgets (
  player uuid not null, bucket text not null, minute bigint not null, hits integer not null,
  primary key (player,bucket)
);
alter table cv_guard.budgets enable row level security;
revoke all on all tables in schema cv_guard from public, anon, authenticated;

create or replace function cv_guard.take(kind text, cap integer)
returns void language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare
  u uuid := auth.uid();
  stamp bigint := floor(extract(epoch from clock_timestamp())/60);
begin
  if u is null then
    if kind <> 'board' then raise exception 'authentication_required'; end if;
    u := '00000000-0000-0000-0000-000000000000';
    kind := 'guest_board';
    cap := 600;
  end if;
  insert into cv_guard.budgets as b values (u,kind,stamp,1)
  on conflict (player,bucket) do update set
    minute=excluded.minute, hits=case when b.minute<excluded.minute then 1 else b.hits+1 end
    where b.minute<excluded.minute or b.hits<cap;
  if not found then raise sqlstate 'PT429' using message='cv_rate_limit'; end if;
end;
$$;

-- Keep the reviewed implementations intact and inaccessible over PostgREST.
-- Wrappers below have the same argument names, defaults and return types.
do $$
declare sig text; impl regprocedure;
begin
  foreach sig in array array[
    'cv_leaderboard(text)','cv_tower_v5_board()','cv_daily_board(date)',
    'cv_issue_ticket()','cv_start_ranked_match(uuid,text,uuid)','cv_ensure_profile(text)',
    'cv_chat_send(uuid,text)','cv_chat_report(bigint)','cv_friend_finish(uuid,uuid)',
    'cv_friend_connection(uuid,uuid)','cv_collection(text)','cv_daily_start(uuid,date)','cv_tower_play(uuid,bigint,text,integer)'
  ] loop
    impl := ('public.'||sig)::regprocedure;
    if not exists(select from pg_proc where oid=impl and proowner=current_user::regrole and prosecdef)
      then raise exception 'Check RPC owner and security mode: %',sig; end if;
    if to_regprocedure('cv_guard.'||sig) is null then
      execute format('alter function %s set schema cv_guard',impl);
    elsif not exists(select from pg_proc where oid=impl and prosrc like '%cv_guard.take(%') then
      raise exception 'Review newer game function before replacing guard: %',sig;
    end if;
  end loop;
end;
$$;

create or replace function public.cv_leaderboard(p_sort text)
returns table ("position" bigint, display_name text, rating integer, wins integer, losses integer,
  draws integer, current_streak integer, best_streak integer, is_me boolean)
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('board',60);
  return query select * from cv_guard.cv_leaderboard(p_sort);
end;
$$;

create or replace function public.cv_tower_v5_board()
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('board',60);
  return cv_guard.cv_tower_v5_board();
end;
$$;

create or replace function public.cv_daily_board(p_day date default null)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('board',60);
  return cv_guard.cv_daily_board(p_day);
end;
$$;

create or replace function public.cv_issue_ticket()
returns uuid
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('ticket',30);
  return cv_guard.cv_issue_ticket();
end;
$$;

create or replace function public.cv_start_ranked_match(p_opponent_id uuid,p_match_secret text,p_ticket uuid)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('match',30);
  return cv_guard.cv_start_ranked_match(p_opponent_id,p_match_secret,p_ticket);
end;
$$;

create or replace function public.cv_ensure_profile(p_name text default null)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('profile',60);
  return cv_guard.cv_ensure_profile(p_name);
end;
$$;

create or replace function public.cv_chat_send(p uuid,msg text)
returns void
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('send',15);
  perform cv_guard.cv_chat_send(p,msg);
end;
$$;

create or replace function public.cv_chat_report(mid bigint)
returns void
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('report',15);
  perform cv_guard.cv_chat_report(mid);
end;
$$;

create or replace function public.cv_friend_finish(g uuid,p uuid)
returns void
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('friend',30);
  perform cv_guard.cv_friend_finish(g,p);
end;
$$;

create or replace function public.cv_collection(p_equip text default null)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('collection',90);
  return cv_guard.cv_collection(p_equip);
end;
$$;

create or replace function public.cv_daily_start(p_run uuid,p_day date)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('daily',30);
  return cv_guard.cv_daily_start(p_run,p_day);
end;
$$;

create or replace function public.cv_tower_play(p_run uuid,p_question bigint,p_action text,p_pick integer default null)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  if p_action in ('start','start_iris','start_tunnel','start_v5') then perform cv_guard.take('tower',30); end if;
  return cv_guard.cv_tower_play(p_run,p_question,p_action,p_pick);
end;
$$;
-- Charge new friend rooms, not the heartbeats/reconnects of an existing room.
create or replace function public.cv_friend_connection(p_match_id uuid,p_peer uuid)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
begin
  if not exists(select from public.cv_friend_presence where game=p_match_id and player=auth.uid()) then
    perform cv_guard.take('room',30);
  end if;
  return cv_guard.cv_friend_connection(p_match_id,p_peer);
end;
$$;

-- Support both sides of history and mutual recent-opponent checks.
create index if not exists cv_match_history_a on public.cup_vision_matches(player_a,completed_at desc)
  where status in ('completed','forfeited');
create index if not exists cv_match_history_b on public.cup_vision_matches(player_b,completed_at desc)
  where status in ('completed','forfeited');
create index if not exists cv_recent_friends on public.cv_friend_finishes(player,finished desc);

-- Revoke table and column grants, including Supabase defaults on newer tables.
do $$
declare t regclass; cols text; seq regclass;
begin
  foreach t in array array[
    'public.cup_vision_profiles','public.cup_vision_matches','public.cv_rank_tickets',
    'public.cv_round_receipts','public.cv_friend_finishes','public.cv_friend_presence',
    'public.cv_chat_messages','public.cv_chat_blocks','public.cv_chat_reports',
    'public.cv_daily_patterns','public.cv_daily_players','public.cv_tower'
  ]::regclass[] loop
    execute format('alter table %s enable row level security',t);
    execute format('revoke all on table %s from public,anon,authenticated',t);
    select string_agg(quote_ident(attname),',') into cols from pg_attribute
      where attrelid=t and attnum>0 and not attisdropped;
    execute format('revoke all (%s) on %s from public,anon,authenticated',cols,t);
    if exists(select from pg_roles where rolname in ('anon','authenticated') and
        (rolbypassrls or has_any_column_privilege(oid,t,'select,insert,update,references')
          or has_table_privilege(oid,t,'delete,truncate,trigger'))) then
      raise exception 'Review inherited client privileges: %',t;
    end if;
  end loop;
  seq := pg_get_serial_sequence('public.cv_chat_messages','id');
  if seq is not null then execute format('revoke all on sequence %s from public,anon,authenticated',seq); end if;
  if to_regnamespace('cv_test') is not null then
    revoke all on schema cv_test from public,anon,authenticated;
    revoke all on all tables in schema cv_test from public,anon,authenticated;
    revoke all on all sequences in schema cv_test from public,anon,authenticated;
    revoke all on all functions in schema cv_test from public,anon,authenticated;
  end if;
end;
$$;

drop policy if exists cup_vision_profiles_select_all on public.cup_vision_profiles;
drop policy if exists cup_vision_matches_select_own on public.cup_vision_matches;
-- Even an additional permissive SELECT policy cannot widen Realtime access.
drop policy if exists cv_chat_participant on public.cv_chat_messages;
create policy cv_chat_participant on public.cv_chat_messages for select to authenticated
  using (sender=auth.uid() or recipient=auth.uid());
drop policy if exists cv_guard_chat on public.cv_chat_messages;
create policy cv_guard_chat on public.cv_chat_messages as restrictive for select to authenticated using
  ((sender=auth.uid() and public.cv_chat_allowed(recipient)) or
   (recipient=auth.uid() and public.cv_chat_allowed(sender)));
grant select on public.cv_chat_messages to authenticated;

-- All cv_ routines, including legacy overloads and internal settlement helpers,
-- are private unless their exact signature appears below.
do $$
declare f record; sig text;
begin
  if exists(select from pg_roles where rolname in ('anon','authenticated') and (
      has_schema_privilege(oid,'public','create') or has_schema_privilege(oid,'cv_guard','usage')
      or has_schema_privilege(oid,to_regnamespace('cv_test'),'usage'))) then
    raise exception 'Review inherited schema permissions';
  end if;
  for f in select oid::regprocedure as fn,prosecdef from pg_proc
    where pronamespace in ('public'::regnamespace,'cv_guard'::regnamespace)
    and prokind='f' and (left(proname,3)='cv_' or pronamespace='cv_guard'::regnamespace)
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f.fn);
    if has_function_privilege('anon',f.fn,'execute') or has_function_privilege('authenticated',f.fn,'execute')
      then raise exception 'Review inherited RPC privileges: %',f.fn; end if;
    if f.prosecdef then
      execute format('alter function %s set search_path=pg_catalog,pg_temp',f.fn);
    end if;
  end loop;
  foreach sig in array array[
    'cv_ensure_profile(text)','cv_issue_ticket()','cv_start_ranked_match(uuid,text,uuid)',
    'cv_submit_ranked_result(uuid,text,integer,integer,boolean)','cv_forfeit_active_match(uuid,text)',
    'cv_match_pulse(uuid)','cv_connection_state(uuid)','cv_recovery_exchange(uuid,text,jsonb)',
    'cv_my_match_state(uuid,text)','cv_round_score(uuid,integer,integer,integer)',
    'cv_friend_connection(uuid,uuid)','cv_friend_finish(uuid,uuid)',
    'cv_history_filtered(integer,text)','cv_my_history(integer)',
    'cv_chat_allowed(uuid)','cv_chat_send(uuid,text)','cv_chat_read(uuid,bigint)',
    'cv_chat_seen(uuid,bigint)','cv_chat_block(uuid,boolean)','cv_chat_report(bigint)','cv_inbox()',
    'cv_daily_start(uuid,date)','cv_daily_step(uuid,integer,text,integer)','cv_daily_board(date)',
    'cv_collection(text)','cv_tower_play(uuid,bigint,text,integer)','cv_tower_v5_board()'
  ] loop
    execute format('grant execute on function %s to authenticated',('public.'||sig)::regprocedure);
  end loop;
  foreach sig in array array['cv_chat_floor()','cv_test_reset(text,text,text,uuid,uuid,text)','cv_test_status()'] loop
    if to_regprocedure('public.'||sig) is not null then
      execute format('grant execute on function %s to authenticated',('public.'||sig)::regprocedure);
    end if;
  end loop;
end;
$$;
grant execute on function public.cv_leaderboard(text) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
