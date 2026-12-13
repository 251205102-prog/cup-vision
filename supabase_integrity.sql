-- Delta for PR #12. Run once before deploying the client, as the same owner.
-- Reapplying preserves enforcement mode, in-flight transactions and all records.
begin;
set local lock_timeout='5s';
set local search_path=pg_catalog,pg_temp;
select pg_advisory_xact_lock(hashtextextended('cv_guard.integrity',0));
do $$
begin
  if to_regprocedure('cv_guard.take(text,integer)') is null or
     to_regprocedure('cv_guard.cv_start_ranked_match(uuid,text,uuid)') is null or
     to_regprocedure('cv_guard.cv_tower_play(uuid,bigint,text,integer)') is null or
     not exists(select from pg_namespace where nspname='cv_guard' and nspowner=current_user::regrole)
  then raise exception 'Check PR 12 installation and owner'; end if;
end;
$$;
revoke all on schema cv_guard from public,anon,authenticated;

create table if not exists cv_guard.integrity_mode (
  singleton boolean primary key default true check(singleton),
  enforce boolean not null default false
);
insert into cv_guard.integrity_mode default values on conflict do nothing;
create table if not exists cv_guard.signals (
  actor uuid not null, reason text not null, hour_utc timestamp not null,
  latest_id uuid, outcome text not null, first_seen timestamptz not null default clock_timestamp(),
  last_seen timestamptz not null default clock_timestamp(), occurrences bigint not null default 1,
  primary key(actor,reason,hour_utc)
);
create index if not exists cv_signal_age on cv_guard.signals(last_seen);
create table if not exists cv_guard.attempts (
  player uuid not null references auth.users on delete cascade, mode text not null,
  request uuid not null, created_at timestamptz not null default clock_timestamp(),
  primary key(player,mode,request)
);
create index if not exists cv_attempt_age on cv_guard.attempts(created_at);
alter table cv_guard.integrity_mode enable row level security;
alter table cv_guard.signals enable row level security;
alter table cv_guard.attempts enable row level security;
revoke all on all tables in schema cv_guard from public,anon,authenticated;

-- Only fixed reason codes supplied by server code. Return rejection as data:
-- throwing after inserting the log would roll the insertion back.
create or replace function cv_guard.signal(u uuid, ref uuid, kind text, result text default 'rejected')
returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
  insert into cv_guard.signals as s(actor,reason,hour_utc,latest_id,outcome)
  values(u,kind,date_trunc('hour',clock_timestamp() at time zone 'UTC'),ref,result)
  on conflict(actor,reason,hour_utc) do update set occurrences=s.occurrences+1,
    latest_id=excluded.latest_id,outcome=excluded.outcome,last_seen=clock_timestamp();
  return jsonb_build_object('settled',false,'rejected',true,'reason',kind);
end;
$$;

-- Observe only final status transitions. Never change an award or ban a player.
create or replace function cv_guard.observe_settlement() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid; recent integer; gain bigint;
begin
  if new.status='forfeited' and new.forfeit_loser_id is not null then
    select count(*) into recent from public.cup_vision_matches
      where (player_a=new.forfeit_loser_id or player_b=new.forfeit_loser_id)
        and status='forfeited' and forfeit_loser_id=new.forfeit_loser_id
        and completed_at>=now()-interval '30 minutes';
    if recent>=3 then perform cv_guard.signal(new.forfeit_loser_id,new.id,'repeated_exit','review'); end if;
  end if;
  select count(*) into recent from public.cup_vision_matches
    where status in ('completed','forfeited') and completed_at>=now()-interval '1 hour'
      and (player_a,player_b) in ((new.player_a,new.player_b),(new.player_b,new.player_a));
  foreach u in array array[new.player_a,new.player_b] loop
    if recent>=6 then perform cv_guard.signal(u,new.id,'frequent_pair','review'); end if;
    if u=new.winner_id then
      select sum(case when player_a=u then delta_a else delta_b end) into gain
        from public.cup_vision_matches where (player_a=u or player_b=u)
        and status in ('completed','forfeited') and completed_at>=now()-interval '10 minutes';
      if gain>=120 then perform cv_guard.signal(u,new.id,'rapid_rp','review'); end if;
    end if;
  end loop;
  return new;
end;
$$;
drop trigger if exists cv_integrity_settled on public.cup_vision_matches;
create trigger cv_integrity_settled after update of status on public.cup_vision_matches
  for each row when (old.status='active' and new.status in ('forfeited','completed'))
  execute function cv_guard.observe_settlement();

-- Keep the existing Elo/penalty and daily grading functions byte-for-byte.
do $$
declare sig text;
begin
  foreach sig in array array['cv_submit_ranked_result(uuid,text,integer,integer,boolean)',
    'cv_recovery_exchange(uuid,text,jsonb)',
    'cv_round_score(uuid,integer,integer,integer)','cv_daily_step(uuid,integer,text,integer)']
  loop
    if to_regprocedure('cv_guard.'||sig) is null then
      execute format('alter function %s set schema cv_guard',('public.'||sig)::regprocedure);
    end if;
  end loop;
end;
$$;
alter table public.cup_vision_matches
  add column if not exists first_mix_a boolean,
  add column if not exists round_plans jsonb;
alter table public.cv_round_receipts add column if not exists evidence jsonb;

create or replace function cv_guard.register_match(peer uuid,secret text,ticket uuid,modern boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare res jsonb; first_a boolean;
begin
  perform cv_guard.take('match',30);
  if not modern and (select enforce from cv_guard.integrity_mode) then
    return jsonb_build_object('rated',false,'reason','update_required');
  end if;
  res:=cv_guard.cv_start_ranked_match(peer,secret,ticket);
  if res->>'reason'='pair_cooldown' then
    perform cv_guard.signal(auth.uid(),null,'pair_cooldown');
  elsif modern and res->>'rated'='true' then
    first_a:=random()<0.5;
    update public.cup_vision_matches set first_mix_a=first_a,round_plans='{}'
      where id=(res->>'match_id')::uuid and player_a=auth.uid();
    res:=res||jsonb_build_object('first_a',first_a);
  end if;
  return res;
end;
$$;
create or replace function public.cv_start_ranked_match(p_opponent_id uuid,p_match_secret text,p_ticket uuid)
returns jsonb language sql security definer set search_path=pg_catalog,pg_temp as $$
  select cv_guard.register_match(p_opponent_id,p_match_secret,p_ticket,false)
$$;
create or replace function public.cv_rank_open(p_opponent_id uuid,p_match_secret text,p_ticket uuid)
returns jsonb language sql security definer set search_path=pg_catalog,pg_temp as $$
  select cv_guard.register_match(p_opponent_id,p_match_secret,p_ticket,true)
$$;
create or replace function public.cv_rank_identity(p_match uuid,p_secret text,p_peer uuid,p_host boolean,p_first boolean)
returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select exists(select from public.cup_vision_matches where id=p_match and status='active'
    and match_secret=p_secret and first_mix_a=p_first and
    ((p_host and player_a=auth.uid() and player_b=p_peer) or
     (not p_host and player_b=auth.uid() and player_a=p_peer)))
$$;

-- Require an exact JSON schema and integer ranges. No client-specified points.
create or replace function cv_guard.round_points(plan jsonb, outcome jsonb)
returns integer language plpgsql immutable security invoker set search_path=pg_catalog,pg_temp as $$
declare
  cups int; timer int; mix int; answer int; dark int; flash boolean; images boolean;
  dark_used int; flashed boolean; pics int; pick int; ms int; deadline int;
begin
  cups:=(plan->>'cups')::int; timer:=(plan->>'timer')::int; mix:=(plan->>'mix')::int;
  answer:=(plan->>'answer')::int; dark:=(plan->>'dark')::int;
  flash:=(plan->>'flash')::boolean; images:=(plan->>'images')::boolean;
  if (cups between 3 and 5 and timer between 0 and 2 and mix between 5 and 15
    and answer between 0 and cups-1 and dark between 0 and 2 and flash is not null and images is not null
    and plan=jsonb_build_object('cups',cups,'timer',timer,'mix',mix,'answer',answer,'dark',dark,
      'flash',flash,'images',images)) is not true then return null; end if;
  if outcome is null then return 0; end if;
  dark_used:=(outcome->>'dark')::int; flashed:=(outcome->>'flash')::boolean;
  pics:=(outcome->>'images')::int; pick:=(outcome->>'pick')::int; ms:=(outcome->>'ms')::int;
  deadline:=(array[3000,2000,1300])[timer+1];
  if (dark_used in (0,dark) and flashed is not null and (flash or not flashed)
    and pics between 0 and (case when images then 2 else 0 end)
    and pick between -1 and cups-1 and ms between 0 and deadline and (pick<>-1 or ms=deadline)
    and outcome=jsonb_build_object('dark',dark_used,'flash',flashed,'images',pics,'pick',pick,'ms',ms))
    is not true then return null; end if;
  if pick<>answer then return -100; end if;
  return 100+50*(cups-3)+50*timer+10*(mix-5)+50*pics+
    case when dark_used>0 then 200 else 0 end+case when flashed then 100 else 0 end;
exception when invalid_text_representation or numeric_value_out_of_range then return null;
end;
$$;

-- A shuffler commits the setup at reveal. Both sides submit the same outcome
-- independently. Process in sender order so a slow peer need not block play.
create or replace function public.cv_rank_round(p_match uuid,p_secret text,p_peer uuid,p_round integer,
  p_mixing boolean,p_plan jsonb,p_outcome jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  u uuid:=auth.uid(); m public.cup_vision_matches; a boolean; mix_a boolean; pts int;
  prior public.cv_round_receipts; other public.cv_round_receipts; ev jsonb; k text;
  pa int:=0; pb int:=0;
begin
  select * into m from public.cup_vision_matches where id=p_match for update;
  if not found or u is null or u not in (m.player_a,m.player_b) or m.match_secret is distinct from p_secret
    then raise exception 'unauthorized'; end if;
  if m.status<>'active' or m.first_mix_a is null or m.created_at<=now()-interval '12 minutes'
    then return jsonb_build_object('closed',true); end if;
  perform cv_guard.take('round_evidence',120);
  a:=u=m.player_a; mix_a:=m.first_mix_a=(p_round%2=1); k:=p_round::text;
  if p_peer is distinct from (case when a then m.player_b else m.player_a end)
    or p_round is null or p_round not between 1 and 4 or p_mixing is distinct from (a=mix_a)
    or pg_column_size(p_plan)>1024 or pg_column_size(p_outcome)>1024 then
    return cv_guard.signal(u,p_match,'round_context'); end if;
  -- A second, independent observation of the public reveal. Never echo the
  -- index or answer an equality probe. Absence (lost packet) is not a loss.
  if not p_mixing and p_outcome is null then
    if jsonb_typeof(p_plan->'positions') is distinct from 'array' or
       jsonb_typeof(p_plan->'origin') is distinct from 'array' then
      return cv_guard.signal(u,p_match,'invalid_reveal'); end if;
    if jsonb_array_length(p_plan->'positions') not between 3 and 5 or
       jsonb_array_length(p_plan->'origin')<>2 then return cv_guard.signal(u,p_match,'invalid_reveal'); end if;
    select min(idx-1) into pts from jsonb_array_elements(p_plan->'positions')
      with ordinality as observed(pos,idx) where pos=p_plan->'origin';
    if pts is null then return cv_guard.signal(u,p_match,'invalid_reveal'); end if;
    if p_round=m.confirmed_round+1 and not (m.round_plans ? ('observed'||k)) then
      update public.cup_vision_matches set round_plans=round_plans||jsonb_build_object('observed'||k,pts)
        where id=p_match;
    end if;
    return jsonb_build_object('accepted',true);
  end if;
  pts:=cv_guard.round_points(p_plan,p_outcome);
  if pts is null then return cv_guard.signal(u,p_match,'invalid_round'); end if;
  if p_round>1 then
    select * into prior from public.cv_round_receipts
      where match_id=p_match and round_no=p_round-1 and side_a=a;
    if not found then return jsonb_build_object('retry',true); end if;
    pa:=prior.points_a; pb:=prior.points_b;
  end if;
  if p_outcome is null then
    if not p_mixing or (m.round_plans ? k and m.round_plans->k<>p_plan) then
      return cv_guard.signal(u,p_match,'plan_changed'); end if;
    if not (m.round_plans ? k) then
      update public.cup_vision_matches set round_plans=round_plans||jsonb_build_object(k,p_plan)
        where id=p_match;
    end if;
    return jsonb_build_object('accepted',true);
  end if;
  if p_mixing and m.round_plans->k is distinct from p_plan then
    return cv_guard.signal(u,p_match,'plan_changed'); end if;
  ev:=jsonb_build_object('plan',p_plan,'outcome',p_outcome);
  select * into prior from public.cv_round_receipts where match_id=p_match and round_no=p_round and side_a=a;
  if found then
    if prior.evidence<>ev then return cv_guard.signal(u,p_match,'round_changed'); end if;
    return jsonb_build_object('accepted',true);
  end if;
  -- Only a conservative lower bound from match creation. Network stalls never shorten it.
  if clock_timestamp()-m.created_at < (2*p_round-1)*interval '1 second' then
    return cv_guard.signal(u,p_match,'round_too_early')||'{"retry":true}'::jsonb;
  end if;
  if mix_a=(pts<0) then pa:=pa+abs(pts); else pb:=pb+abs(pts); end if;
  insert into public.cv_round_receipts(match_id,round_no,side_a,points_a,points_b,evidence)
    values(p_match,p_round,a,pa,pb,ev);
  select * into other from public.cv_round_receipts where match_id=p_match and round_no=p_round and side_a<>a;
  if found then
    if other.evidence is distinct from ev or (other.points_a,other.points_b)<>(pa,pb)
      or (m.round_plans ? ('observed'||k) and m.round_plans->('observed'||k)<>p_plan->'answer') then
      -- Cannot attribute a conflicting pair of authenticated observations to either player.
      update public.cup_vision_matches set status='expired',completed_at=now(),recovery_a=null,recovery_b=null
        where id=p_match;
      update public.cup_vision_profiles set active_match_id=null where active_match_id=p_match;
      perform cv_guard.signal(m.player_a,p_match,'round_disputed','void');
      return cv_guard.signal(m.player_b,p_match,'round_disputed','void');
    end if;
    update public.cup_vision_matches set score_a=pa,score_b=pb,confirmed_round=p_round
      where id=p_match and confirmed_round=p_round-1;
  end if;
  return jsonb_build_object('accepted',true);
end;
$$;

create or replace function public.cv_round_score(p_match uuid,p_round integer,p_mine integer,p_theirs integer)
returns void language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if exists(select from public.cup_vision_matches where id=p_match and first_mix_a is null) then
    perform cv_guard.cv_round_score(p_match,p_round,p_mine,p_theirs);
  else raise exception 'round_evidence_required'; end if;
end;
$$;

create or replace function public.cv_submit_ranked_result(p_match_id uuid,p_match_secret text,p_my_score integer,
  p_opp_score integer,p_opponent_disconnected boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare m public.cup_vision_matches; mine int; theirs int;
begin
  select * into m from public.cup_vision_matches where id=p_match_id for update;
  if not found or auth.uid() is null or auth.uid() not in (m.player_a,m.player_b)
    or m.match_secret is distinct from p_match_secret then raise exception 'unauthorized'; end if;
  if m.first_mix_a is not null and m.status='active' and not p_opponent_disconnected then
    if m.confirmed_round<>4 then return jsonb_build_object('settled',false,'reason','waiting'); end if;
    mine:=case when auth.uid()=m.player_a then m.score_a else m.score_b end;
    theirs:=m.score_a+m.score_b-mine;
    if p_my_score is distinct from mine or p_opp_score is distinct from theirs then
      return cv_guard.signal(auth.uid(),m.id,'score_mismatch');
    end if;
    return cv_guard.cv_submit_ranked_result(m.id,p_match_secret,mine,theirs,false);
  end if;
  return cv_guard.cv_submit_ranked_result(m.id,p_match_secret,p_my_score,p_opp_score,p_opponent_disconnected);
end;
$$;

-- Validate the relay envelope before the original authenticated exchange
-- touches presence or reply deadlines. Older clients already use this shape.
create or replace function public.cv_recovery_exchange(p_match_id uuid,p_match_secret text,p_packet jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare action jsonb;
begin
  if octet_length(p_packet::text)>65536 or
    (jsonb_typeof(p_packet)='object' and jsonb_typeof(p_packet->'request')='boolean'
     and p_packet#>>'{ping,t}'='LINK' and p_packet#>>'{ping,game}'=p_match_id::text
     and jsonb_typeof(p_packet->'actions')='array') is not true
    then raise exception 'invalid_recovery_packet'; end if;
  if jsonb_array_length(p_packet->'actions')>32 then raise exception 'invalid_recovery_packet'; end if;
  for action in select value from jsonb_array_elements(p_packet->'actions')
    union all select p_packet->'frame' where jsonb_typeof(p_packet->'frame')='object'
  loop
    if (action->>'game'=p_match_id::text and action->>'round' in ('1','2','3','4')
      and action->>'t' in ('FRAME','SETUP_SYNC','ROUND_START','HAZARD','MIX_END','GUESS','ANSWER_RESULT','NEXT_ROUND')
      and octet_length(action::text)<=4096) is not true then raise exception 'invalid_recovery_action'; end if;
  end loop;
  return cv_guard.cv_recovery_exchange(p_match_id,p_match_secret,p_packet);
end;
$$;

-- All starts and plays (including the transition endpoints) serialize per
-- player/mode. The original PR12 implementations remain the only graders.
alter table cv_guard.attempts
  add column if not exists question bigint not null default 0,
  add column if not exists nonce uuid,
  add column if not exists tail boolean not null default false,
  add column if not exists last_pick integer,
  add column if not exists fast integer not null default 0;

create or replace function cv_guard.lock_game(mode text)
returns void language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('cv:'||mode||auth.uid()::text,0));
end;
$$;
create or replace function cv_guard.legacy_game(kind text,id uuid,starting boolean)
returns void language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.lock_game(kind);
  if (starting and (select enforce from cv_guard.integrity_mode)) or
    exists(select from cv_guard.attempts where player=auth.uid() and mode=kind and request=id)
    then raise exception 'update_required'; end if;
end;
$$;

create or replace function public.cv_daily_start(p_run uuid,p_day date)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.take('daily',30);
  perform cv_guard.legacy_game('daily',p_run,true);
  return cv_guard.cv_daily_start(p_run,p_day);
end;
$$;
create or replace function public.cv_daily_step(p_run uuid,p_question integer,p_action text,p_pick integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform cv_guard.legacy_game('daily',p_run,false);
  return cv_guard.cv_daily_step(p_run,p_question,p_action,p_pick);
end;
$$;
create or replace function public.cv_tower_play(p_run uuid,p_question bigint,p_action text,p_pick integer default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare starting boolean:=p_action in ('start','start_iris','start_tunnel','start_v5');
begin
  if starting then perform cv_guard.take('tower',30); end if;
  perform cv_guard.legacy_game('tower',p_run,starting);
  return cv_guard.cv_tower_play(p_run,p_question,p_action,p_pick);
end;
$$;

-- One nonce per question. An identical retry returns the original receipt;
-- a different pick never receives that receipt or another grading attempt.
create or replace function public.cv_challenge(p_mode text,p_run uuid,p_question bigint,p_action text,
  p_pick integer default null,p_nonce uuid default null,p_day date default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  u uuid:=auth.uid(); today date:=(clock_timestamp() at time zone 'Asia/Tokyo')::date;
  daily boolean:=p_mode='daily'; starting boolean:=p_action='start';
  a cv_guard.attempts; d public.cv_daily_players; t public.cv_tower;
  current_id uuid; result jsonb; n int; prev_ms bigint; rapid boolean;
begin
  if u is null or p_run is null or p_question is null or p_action is null or p_mode is null
    or p_mode not in ('daily','tower') or p_action not in ('start','open','finish','answer')
    or (daily and p_day is distinct from today) or (not daily and p_day is not null)
    or ((p_action='answer')<>(p_pick is not null)) or (starting and p_question<>1)
    then raise exception 'invalid_request'; end if;
  if starting then perform cv_guard.take(p_mode,30);
  else perform cv_guard.take('challenge_step',180); end if;
  perform cv_guard.lock_game(p_mode);
  select * into a from cv_guard.attempts where player=u and mode=p_mode and request=p_run for update;
  if daily then
    select * into d from public.cv_daily_players where player=u and day=today for update;
    current_id:=d.run;
  else
    select * into t from public.cv_tower where player=u for update;
    current_id:=t.run;
  end if;
  if starting and a.player is null and current_id is distinct from p_run then
    insert into cv_guard.attempts(player,mode,request) values(u,p_mode,p_run) returning * into a;
  elsif a.player is null or current_id is distinct from p_run then
    return cv_guard.signal(u,current_id,p_mode||'_stale_run');
  end if;
  if daily and starting then
    return cv_guard.cv_daily_start(p_run,today);
  end if;
  if p_action in ('open','start') then
    if (not daily and not starting and (a.question=0 or p_question=1))
      or (p_question<>a.question+1 and (p_question<>a.question or a.last_pick is not null))
      or p_question<1 or (daily and p_question>10) then
      return cv_guard.signal(u,p_run,p_mode||'_order'); end if;
    if daily then
      result:=cv_guard.cv_daily_step(p_run,p_question::int,'open',null);
    else
      result:=cv_guard.cv_tower_play(p_run,p_question,case when starting then 'start_v5' else 'open' end,null);
      -- As in daily, withhold the final pair until playback is under way.
      n:=jsonb_array_length(result->'moves');
      result:=jsonb_set(result,'{moves}',(result->'moves')-(n-1)-(n-2));
    end if;
    if p_question<>a.question then
      update cv_guard.attempts set question=p_question,nonce=gen_random_uuid(),tail=false,last_pick=null
        where player=u and mode=p_mode and request=p_run returning * into a;
    end if;
    return result||jsonb_build_object('nonce',a.nonce);
  end if;
  if p_question<>a.question or a.nonce is null or p_nonce is distinct from a.nonce then
    return cv_guard.signal(u,p_run,p_mode||'_question'); end if;
  if a.last_pick is not null then
    if p_action<>'answer' or p_pick is distinct from a.last_pick then
      return cv_guard.signal(u,p_run,p_mode||'_replay'); end if;
    return case when daily then d.last_result else t.last_result end;
  end if;
  if p_action='finish' then
    if daily then
      result:=cv_guard.cv_daily_step(p_run,p_question::int,'finish',null);
    else
      if t.plan is null or t.question<>p_question or t.ready_at is null then raise exception 'invalid_question'; end if;
      if clock_timestamp()<t.ready_at-4*(t.plan->>'duration')::int*interval '1 millisecond'
        then raise exception 'too_early'; end if;
      result:=jsonb_build_array(t.plan->'moves'->-2,t.plan->'moves'->-1);
    end if;
    update cv_guard.attempts set tail=true where player=u and mode=p_mode and request=p_run;
    return result;
  end if;
  if not a.tail then return cv_guard.signal(u,p_run,p_mode||'_no_finish'); end if;
  begin
    if daily then
      prev_ms:=d.total_ms;
      result:=cv_guard.cv_daily_step(p_run,p_question::int,'answer',p_pick);
    else
      prev_ms:=t.total_ms;
      result:=cv_guard.cv_tower_play(p_run,p_question,'answer',p_pick);
    end if;
  exception when raise_exception then
    if sqlerrm<>'too_early' then raise; end if;
    return cv_guard.signal(u,p_run,p_mode||'_early');
  end;
  rapid:=(result->>'correct')::boolean and (result->>'ms')::bigint-prev_ms<100;
  update cv_guard.attempts set last_pick=p_pick,fast=case when rapid then a.fast+1 else 0 end
    where player=u and mode=p_mode and request=p_run returning * into a;
  if a.fast=4 then perform cv_guard.signal(u,p_run,p_mode||'_fast_streak','review'); end if;
  return result;
end;
$$;

revoke all on all functions in schema cv_guard from public,anon,authenticated;
do $$
declare f regprocedure;
begin
  foreach f in array array[
    'public.cv_recovery_exchange(uuid,text,jsonb)',
    'public.cv_rank_open(uuid,text,uuid)','public.cv_rank_identity(uuid,text,uuid,boolean,boolean)',
    'public.cv_rank_round(uuid,text,uuid,integer,boolean,jsonb,jsonb)',
    'public.cv_challenge(text,uuid,bigint,text,integer,uuid,date)',
    'public.cv_submit_ranked_result(uuid,text,integer,integer,boolean)',
    'public.cv_round_score(uuid,integer,integer,integer)','public.cv_start_ranked_match(uuid,text,uuid)',
    'public.cv_daily_start(uuid,date)','public.cv_daily_step(uuid,integer,text,integer)',
    'public.cv_tower_play(uuid,bigint,text,integer)'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to authenticated',f);
  end loop;
end;
$$;
notify pgrst,'reload schema';
commit;
