-- Run after supabase_chat_grace.sql. No scheduler is needed for the JST rollover.
begin;
create table if not exists public.cv_daily_patterns (
  day date not null, question integer not null check (question between 1 and 10),
  cups integer not null, origin integer not null, moves jsonb not null,
  step_ms integer not null, solution integer not null,
  primary key(day,question)
);
create table if not exists public.cv_daily_players (
  day date not null, player uuid references auth.users on delete cascade,
  run uuid not null, attempts integer not null default 1,
  answered integer not null default 0, hits integer not null default 0,
  total_ms integer not null default 0, started timestamptz, unlocked boolean not null default false,
  last_result jsonb, ranked_hits integer, ranked_ms integer,
  primary key(day,player)
);
create index if not exists cv_daily_scores on public.cv_daily_players(day,ranked_hits desc,ranked_ms)
  where ranked_hits is not null;
alter table public.cv_daily_patterns enable row level security;
alter table public.cv_daily_players enable row level security;
revoke all on public.cv_daily_patterns,public.cv_daily_players from public,anon,authenticated;

-- Concurrent first players converge on the same private row for each question.
create or replace function public.cv_daily_pattern(d date,q integer)
returns public.cv_daily_patterns language plpgsql security definer set search_path=pg_catalog as $$
declare
  plan public.cv_daily_patterns;
  n integer := case when q<4 then 3 when q<8 then 4 else 5 end;
  origin_slot integer := floor(random()*n);
  target integer := origin_slot;
  path jsonb := '[]';
  a integer;
  b integer;
  feint boolean;
begin
  select * into plan from public.cv_daily_patterns where day=d and question=q;
  if found then return plan; end if;
  for i in 1..(5+q) loop
    a := case when i=1 then origin_slot else floor(random()*n)::integer end;
    b := (a+1+floor(random()*(n-1))::integer)%n;
    feint := q>=3 and i>1 and random()<q*0.027;
    path := path || jsonb_build_array(jsonb_build_array(a,b,feint));
    if not feint then
      target := case target when a then b when b then a else target end;
    end if;
  end loop;
  insert into public.cv_daily_patterns values(d,q,n,origin_slot,path,830-53*q,target)
    on conflict do nothing;
  select * into plan from public.cv_daily_patterns where day=d and question=q;
  return plan;
end;
$$;
revoke all on function public.cv_daily_pattern(date,integer) from public,anon,authenticated;

-- One row per player/day. The first start consumes the ranked attempt. Later
-- practice runs reuse the working columns, keeping the first score immutable.
create or replace function public.cv_daily_start(p_run uuid, p_day date)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  today date := (clock_timestamp() at time zone 'Asia/Tokyo')::date;
  s public.cv_daily_players;
begin
  if auth.uid() is null or p_day is distinct from today then raise exception 'invalid_day'; end if;
  insert into public.cv_daily_players as p(day,player,run) values(today,auth.uid(),p_run)
    on conflict(day,player) do update set
      attempts=p.attempts+1,run=p_run,answered=0,hits=0,total_ms=0,started=null,unlocked=false,last_result=null
    where p.run<>p_run;
  select * into s from public.cv_daily_players where day=today and player=auth.uid();
  return jsonb_build_object('day',today,'attempt',s.attempts,'answered',s.answered,'hits',s.hits,'ms',s.total_ms);
end;
$$;

-- Only the current question may advance. The final moves are withheld until
-- playback is under way. Clients can submit a slot, never a score or a timestamp.
create or replace function public.cv_daily_step(p_run uuid,p_question integer,p_action text,p_pick integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  today date := (clock_timestamp() at time zone 'Asia/Tokyo')::date;
  s public.cv_daily_players;
  plan public.cv_daily_patterns;
  moves_count integer;
  ready_at timestamptz;
  elapsed integer;
  correct boolean;
  result jsonb;
begin
  select * into s from public.cv_daily_players
    where day=today and player=auth.uid() and run=p_run for update;
  if not found then raise exception 'invalid_run'; end if;
  if p_action='answer' and s.answered=p_question and s.last_result is not null then
    return s.last_result;
  end if;
  if p_question is distinct from s.answered+1 or p_question>10 then raise exception 'invalid_question'; end if;
  plan := public.cv_daily_pattern(today,p_question);
  moves_count := jsonb_array_length(plan.moves);
  if p_action='open' then
    update public.cv_daily_players set started=coalesce(started,clock_timestamp())
      where day=today and player=s.player;
    return jsonb_build_object('start',plan.origin,'count',plan.cups,'duration',plan.step_ms,
      'moves',plan.moves-(moves_count-1)-(moves_count-2),
      'hazard',case when p_question>=8 then 'blackout' when p_question>=5 then 'image' else '' end,
      'extraImage',p_question=10);
  end if;
  if s.started is null then raise exception 'not_started'; end if;
  ready_at := s.started + (1300+moves_count*plan.step_ms)*interval '1 millisecond';
  if p_action='finish' then
    if clock_timestamp()<ready_at-4*plan.step_ms*interval '1 millisecond' then
      raise exception 'too_early';
    end if;
    update public.cv_daily_players set unlocked=true where day=today and player=s.player;
    return jsonb_build_array(plan.moves->(moves_count-2),plan.moves->(moves_count-1));
  end if;
  if p_action is distinct from 'answer' or not s.unlocked or p_pick is null or p_pick < -1 or p_pick>=plan.cups then
    raise exception 'invalid_pick';
  end if;
  elapsed := floor(extract(epoch from clock_timestamp()-ready_at)*1000);
  if elapsed<0 then raise exception 'too_early'; end if;
  correct := elapsed<=3000 and p_pick=plan.solution;
  if correct then
    s.hits := s.hits+1;
    s.total_ms := s.total_ms+elapsed;
  end if;
  result := jsonb_build_object('correct',correct,'timeout',elapsed>3000 or p_pick=-1,
    'hits',s.hits,'ms',s.total_ms,'solution',plan.solution);
  update public.cv_daily_players set answered=p_question,hits=s.hits,total_ms=s.total_ms,
    started=null,unlocked=false,last_result=result,
    ranked_hits=case when p_question=10 and attempts=1 then s.hits else ranked_hits end,
    ranked_ms=case when p_question=10 and attempts=1 then s.total_ms else ranked_ms end
    where day=today and player=s.player;
  return result;
end;
$$;

create or replace function public.cv_daily_board(p_day date default null)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  with dates as (
    select (now() at time zone 'Asia/Tokyo')::date today
  ), board as (
    select rank() over(order by s.ranked_hits desc,s.ranked_ms) place,
      coalesce(p.display_name,'チャレンジャー') as name,p.rating,s.ranked_hits hits,s.ranked_ms ms,s.player=auth.uid() me
    from public.cv_daily_players s left join public.cup_vision_profiles p on s.player=p.user_id, dates
    where s.day=coalesce(p_day,today) and s.ranked_hits is not null
  )
  select jsonb_build_object('today',today,'day',coalesce(p_day,today),
    'rollover_ms',ceil(extract(epoch from ((today+1)::timestamp - (now() at time zone 'Asia/Tokyo')))*1000),
    'participants',(select count(*) from public.cv_daily_players where day=coalesce(p_day,today)),
    'attempts',coalesce((select attempts from public.cv_daily_players where day=today and player=auth.uid()),0),
    'mine',(select place from board where me),
    'scores',coalesce((select jsonb_agg(to_jsonb(b) order by place,name)
      from (select * from board where place<=100 or me) b),'[]'::jsonb)) from dates;
$$;
revoke all on function public.cv_daily_start(uuid,date),public.cv_daily_step(uuid,integer,text,integer),
  public.cv_daily_board(date) from public,anon;
grant execute on function public.cv_daily_start(uuid,date),public.cv_daily_step(uuid,integer,text,integer),
  public.cv_daily_board(date) to authenticated;
commit;
