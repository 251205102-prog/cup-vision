-- After PR #13 enforcement. Apply as the same DB owner. No admin is enrolled here.
begin;
set local lock_timeout='5s';
set local search_path=pg_catalog,pg_temp;
select pg_advisory_xact_lock(hashtextextended('cv_ops.install',0));
do $$
begin
  if (select enforce from cv_guard.integrity_mode where singleton) is not true or
     not exists(select from pg_namespace where nspname='cv_guard' and nspowner=current_user::regrole)
  then raise exception 'Check PR 13 enforcement and owner'; end if;
  if exists(select from pg_namespace where nspname='cv_ops' and nspowner<>current_user::regrole)
  then raise exception 'Check cv_ops owner'; end if;
end;
$$;
create schema if not exists cv_ops;
revoke all on schema cv_ops from public,anon,authenticated;
create table if not exists cv_ops.admins(
  player uuid primary key references auth.users(id) on delete cascade,
  added timestamptz not null default now()
);
create table if not exists cv_ops.activity(
  day date not null, player uuid not null references auth.users(id) on delete cascade,
  device text not null check(device in ('pc','phone','tablet','unknown')),
  first_hour smallint not null, last_hour smallint not null, cpu boolean not null,
  primary key(day,player)
);
create index if not exists cv_ops_player_day on cv_ops.activity(player,day desc);
create table if not exists cv_ops.settings(
  singleton boolean primary key default true check(singleton), started timestamptz not null default now()
);
create table if not exists cv_ops.reviews(
  kind text not null check(kind in ('reports','signals')), ref text not null,
  state text not null check(state in ('new','checking','resolved','clear')),
  memo text not null check(char_length(memo)<=500), revision integer not null,
  by_admin uuid not null, changed timestamptz not null default now(),
  primary key(kind,ref)
);
create table if not exists cv_ops.audit(
  id bigint generated always as identity primary key, at_time timestamptz not null default clock_timestamp(),
  actor uuid, db_actor name, action text not null, target text, result text not null,
  old_state text, new_state text
);
create index if not exists cv_ops_audit_age on cv_ops.audit(at_time);
alter table cv_ops.admins enable row level security;
alter table cv_ops.settings enable row level security;
alter table cv_ops.activity enable row level security;
alter table cv_ops.reviews enable row level security;
alter table cv_ops.audit enable row level security;
create index if not exists cv_ops_reports_time on public.cv_chat_reports(reported desc,message);
create index if not exists cv_ops_reports_message on public.cv_chat_reports(message);
create index if not exists cv_ops_signal_actor on cv_guard.signals(actor,last_seen desc);
create index if not exists cv_ops_daily_player on public.cv_daily_players(player,day desc);
create index if not exists cv_ops_match_start on public.cup_vision_matches(created_at);
create index if not exists cv_ops_match_b on public.cup_vision_matches(player_b,created_at desc);
create index if not exists cv_ops_friend_end on public.cv_friend_finishes(finished);

-- SQL owner only. Use delete + insert so each membership change has a record.
create or replace function cv_ops.membership() returns trigger language plpgsql
security definer set search_path=pg_catalog,pg_temp as $$
begin
  if tg_relid<>'cv_ops.admins'::regclass then raise exception 'invalid_trigger'; end if;
  if tg_op='UPDATE' then raise exception 'Use delete and insert'; end if;
  insert into cv_ops.audit(db_actor,action,target,result)
    values(session_user,'admin_'||lower(tg_op),coalesce(new.player,old.player)::text,'ok');
  return null;
end;
$$;
drop trigger if exists cv_ops_membership on cv_ops.admins;
create trigger cv_ops_membership after insert or update or delete on cv_ops.admins
  for each row execute function cv_ops.membership();

-- No client identifiers or timestamps accepted. At most one row per user/JST day.
create or replace function public.cv_activity(p_device text,p_cpu boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=auth.uid(); local_now timestamp:=now() at time zone 'Asia/Tokyo'; h int:=extract(hour from local_now);
begin
  perform cv_guard.take('activity',30);
  if p_device is null or p_device not in ('pc','phone','tablet','unknown') or p_cpu is null then
    raise exception 'invalid_activity'; end if;
  if not exists(select from cv_ops.settings) then
    insert into cv_ops.settings default values on conflict do nothing;
  end if;
  insert into cv_ops.activity as a values(local_now::date,u,p_device,h,h,p_cpu)
    on conflict(day,player) do update set last_hour=greatest(a.last_hour,h),cpu=a.cpu or p_cpu
    where a.last_hour<h or (p_cpu and not a.cpu);
  return jsonb_build_object('id',u,'admin',exists(select from cv_ops.admins where player=u));
end;
$$;

-- A fresh membership lock on every request serializes any concurrent revocation.
create or replace function cv_ops.authorize(writing boolean) returns uuid
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare u uuid:=auth.uid();
begin
  perform 1 from cv_ops.admins where player=u for share;
  if not found then raise exception 'ops_forbidden' using errcode='42501'; end if;
  if writing then perform cv_guard.take('ops_write',20);
  else perform cv_guard.take('ops_read',60); end if;
  return u;
end;
$$;

-- No arbitrary message lookup. Only reports submitted by the recipient are visible.
create or replace view cv_ops.reports with (security_invoker=true) as
select r.reporter::text||'/'||r.message::text as ref,r.reporter,m.sender as actor,
       r.reported as event_at,m.body,source.display_name as source_name,
       target.display_name as nickname
from public.cv_chat_reports r
join public.cv_chat_messages m on m.id=r.message and m.recipient=r.reporter
left join public.cup_vision_profiles source on source.user_id=r.reporter
left join public.cup_vision_profiles target on target.user_id=m.sender;
create or replace view cv_ops.signals with (security_invoker=true) as
select s.actor::text||'/'||s.reason||'/'||extract(epoch from s.hour_utc)::bigint::text as ref,
       s.actor,p.display_name as nickname,s.reason,s.first_seen,s.last_seen as event_at,
       s.occurrences,s.latest_id,s.outcome
from cv_guard.signals s left join public.cup_vision_profiles p on p.user_id=s.actor;

create or replace function cv_ops.jobs() returns jsonb
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
  return (select jsonb_agg(jsonb_build_object('name',expected.name,'active',j.active,'schedule',j.schedule,
    'last',d.last_start,'status',d.last_status,'ok',d.ok,'runs',d.runs) order by expected.name)
    from (values ('cv-expire-connections'),('cv-cleanup-connection-logs'),('cv-cleanup-integrity')) expected(name)
    left join cron.job j on j.jobname=expected.name and j.database=current_database() and j.username=current_user
    left join lateral (
      select (array_agg(start_time order by runid desc))[1] last_start,
        (array_agg(status order by runid desc))[1] last_status,
        count(*) filter(where status='succeeded') ok,
        count(*) filter(where status in ('succeeded','failed')) runs
      from (select start_time,runid,status from cron.job_run_details where jobid=j.jobid order by runid desc limit 20) q
    ) d on true);
exception when insufficient_privilege or undefined_table or invalid_schema_name or undefined_column then
  return null;
end;
$$;

create or replace function cv_ops.overview(today date) returns jsonb
language sql security invoker set search_path=pg_catalog,pg_temp as $$
select jsonb_build_object(
  'accounts',(select count(*) from auth.users),
  'new_users',(select count(*) from auth.users where created_at>=today::timestamp at time zone 'Asia/Tokyo'),
  'profiles',(select count(*) from public.cup_vision_profiles),
  'usage',(select jsonb_build_object('day',count(*) filter(where day=today),
    'week',count(distinct player) filter(where day>=today-6),'month',count(distinct player))
    from cv_ops.activity where day between today-29 and today),
  'started',(select started from cv_ops.settings),
  'matches',(select jsonb_build_object('total',count(*),
      'today',count(*) filter(where created_at>=today::timestamp at time zone 'Asia/Tokyo'),
      'complete',count(*) filter(where status='completed'),
      'exits',count(*) filter(where status='forfeited'),
      'void',count(*) filter(where status='expired'),
      'verified',count(*) filter(where status='completed' and first_mix_a is not null and confirmed_round=4))
      from public.cup_vision_matches),
  'active',(select jsonb_build_object('games',count(distinct m.id),'players',count(distinct u.id))
      from public.cup_vision_matches m cross join lateral (values(m.player_a),(m.player_b)) u(id)
      where m.status='active'),
  'reports',(select jsonb_build_object('open',count(*) filter(where coalesce(n.state,'new') in ('new','checking')),
      'done',count(*) filter(where n.state in ('resolved','clear'))) from cv_ops.reports r
      left join cv_ops.reviews n on n.kind='reports' and r.ref=n.ref),
  'events',(select coalesce(sum(occurrences),0) from cv_guard.signals),
  'recent',(select coalesce(jsonb_agg(x),'[]') from
      (select nickname,reason,event_at,occurrences from cv_ops.signals order by event_at desc limit 4) x),
  'jobs',cv_ops.jobs());
$$;

create or replace function cv_ops.analytics(today date) returns jsonb
language sql security invoker set search_path=pg_catalog,pg_temp as $$
with days as (select today-i as day from generate_series(0,29) i),
period as (select (today-29)::timestamp at time zone 'Asia/Tokyo' as since),
visits as (select day,count(*) visitors,count(*) filter(where cpu) cpu from cv_ops.activity
  where day>=today-29 group by day),
registrations as (select (created_at at time zone 'Asia/Tokyo')::date as day,count(*) registrations
  from auth.users,period where created_at>=since group by 1),
ranked as (select (created_at at time zone 'Asia/Tokyo')::date as day,count(*) ranked
  from public.cup_vision_matches,period where created_at>=since group by 1),
friends as (select (f.finished at time zone 'Asia/Tokyo')::date as day,count(*) friends
  from public.cv_friend_finishes f join public.cv_friend_finishes g on f.game=g.game
    and f.opponent=g.player and g.opponent=f.player
  cross join period where f.finished>=since and (f.finished,f.player)>(g.finished,g.player) group by 1),
tower as (select (created_at at time zone 'Asia/Tokyo')::date as day,count(*) tower
  from cv_guard.attempts where mode='tower' and created_at>=(today-6)::timestamp at time zone 'Asia/Tokyo' group by 1),
daily as (select day,sum(attempts) daily from public.cv_daily_players where day>=today-29 group by day)
select jsonb_build_object('started',(select started from cv_ops.settings),
  'days',(select jsonb_agg(jsonb_build_object('day',day,
    'visitors',case when day>=(select (started at time zone 'Asia/Tokyo')::date from cv_ops.settings)
      then coalesce(visitors,0) end,
    'cpu',case when day>=(select (started at time zone 'Asia/Tokyo')::date from cv_ops.settings)
      then coalesce(cpu,0) end,
    'tower',case when day>=today-6 then coalesce(tower.tower,0) end,
    'registrations',coalesce(registrations.registrations,0),'ranked',coalesce(ranked.ranked,0),
    'friends',coalesce(friends.friends,0),'daily',coalesce(daily.daily,0)) order by day desc)
    from days left join visits using(day) left join registrations using(day) left join ranked using(day)
      left join friends using(day) left join tower using(day) left join daily using(day)),
  'hours',(select coalesce(jsonb_object_agg(h,n),'{}') from
    (select first_hour h,count(*) n from cv_ops.activity where day>=today-29 group by first_hour) a),
  'devices',(select coalesce(jsonb_object_agg(device,n),'{}') from
    (select device,count(*) n from cv_ops.activity where day>=today-29 group by device) a));
$$;

-- Restrict the candidate page before joining in per-account detail.
create or replace function cv_ops.people(q text,filter_by text,ordering text,skip_rows int,person uuid)
returns jsonb language sql security invoker set search_path=pg_catalog,pg_temp as $$
with candidates as materialized (
  select u.id,u.created_at,p.display_name nickname,p.rating,p.wins,p.losses,p.draws,p.current_streak,p.best_streak
  from auth.users u left join public.cup_vision_profiles p on p.user_id=u.id
  where (person is null or u.id=person)
    and (q='' or strpos(lower(p.display_name),lower(q))>0 or strpos(u.id::text,lower(q))>0)
    and (filter_by='' or (filter_by='reports' and exists(select from cv_ops.reports where actor=u.id))
      or (filter_by='signals' and exists(select from cv_guard.signals where actor=u.id))
      or (filter_by='played' and p.wins+p.losses+p.draws>0))
  order by case when ordering='rating' then p.rating end desc nulls last,
    case when ordering='wins' then p.wins end desc nulls last,
    case when ordering='name' then p.display_name end asc nulls last,
    u.created_at desc,u.id limit 21 offset skip_rows
)
select coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object(
  'last_activity',(select day+make_time(last_hour,0,0) from cv_ops.activity where player=c.id order by day desc limit 1),
  'tower',greatest(t.best_stage,t.season_stage,t.iris_stage,t.tunnel_stage,t.v5_stage,0),
  'skins',coalesce(cardinality(t.unlocked),1),
  'daily',(select jsonb_build_object('day',day,'hits',ranked_hits,'ms',ranked_ms,'attempts',attempts)
    from public.cv_daily_players where player=c.id order by day desc limit 1),
  'reports',(select count(*) from cv_ops.reports where actor=c.id),
  'signals',(select coalesce(sum(occurrences),0) from cv_guard.signals where actor=c.id))
  order by case when ordering='rating' then c.rating end desc nulls last,
    case when ordering='wins' then c.wins end desc nulls last,
    case when ordering='name' then c.nickname end asc nulls last,
    c.created_at desc,c.id),'[]') from candidates c left join public.cv_tower t on t.player=c.id;
$$;

create or replace function public.cv_ops_read(p_view text,p_options jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  admin_id uuid:=cv_ops.authorize(false);
  today date:=(now() at time zone 'Asia/Tokyo')::date;
  person uuid; q text; state_filter text; reason_filter text; skip_rows integer;
  since_time timestamptz; until_time timestamptz; payload jsonb; totals jsonb;
begin
  if jsonb_typeof(p_options) is distinct from 'object' or octet_length(p_options::text)>1024
    then raise exception 'invalid_options'; end if;
  if p_view='check' then return '{"authorized":true}'; end if;
  person:=nullif(p_options->>'player','')::uuid;
  q:=btrim(coalesce(p_options->>'q',''));
  state_filter:=coalesce(p_options->>'filter','');
  reason_filter:=coalesce(p_options->>'reason','');
  skip_rows:=coalesce((p_options->>'page')::int,0);
  if skip_rows not between 0 and 100000 or length(q)>64 then raise exception 'invalid_options'; end if;
  skip_rows:=skip_rows*20;
  since_time:=coalesce(nullif(p_options->>'from','')::date,'-infinity'::date)::timestamp at time zone 'Asia/Tokyo';
  until_time:=(coalesce(nullif(p_options->>'to','')::date,'infinity'::date)+1)::timestamp at time zone 'Asia/Tokyo';
  if since_time>=until_time then raise exception 'invalid_dates'; end if;
  case p_view
  when 'overview' then payload:=cv_ops.overview(today);
  when 'analytics' then payload:=cv_ops.analytics(today);
  when 'people' then payload:=cv_ops.people(q,state_filter,p_options->>'sort',skip_rows,person);
  when 'history' then
    if person is null then raise exception 'player_required'; end if;
    select coalesce(jsonb_agg(x),'[]') into payload from (
      select m.id,m.created_at,m.completed_at,m.status,p.display_name as opponent,
        case when m.winner_id is null then null else m.winner_id=person end won,
        case when m.player_a=person then m.score_a else m.score_b end mine,
        case when m.player_a=person then m.score_b else m.score_a end theirs,
        case when m.player_a=person then m.rating_a_before else m.rating_b_before end before_rp,
        case when m.player_a=person then m.rating_a_after else m.rating_b_after end after_rp,
        m.confirmed_round,m.first_mix_a is not null as modern
      from public.cup_vision_matches m left join public.cup_vision_profiles p
        on p.user_id=case when m.player_a=person then m.player_b else m.player_a end
      where m.player_a=person or m.player_b=person order by m.created_at desc,m.id limit 21 offset skip_rows
    ) x;
  when 'reports' then
    select coalesce(jsonb_agg(to_jsonb(x)||jsonb_build_object('prior',
      (select count(*) from cv_ops.reports rr where rr.actor=x.actor and rr.event_at<x.event_at))),'[]')
    into payload from (
      select r.*,coalesce(n.state,'new') state,coalesce(n.revision,0) revision,n.memo,n.changed,n.by_admin
      from cv_ops.reports r left join cv_ops.reviews n on n.kind='reports' and n.ref=r.ref
      where (person is null or person in (r.actor,r.reporter))
        and (state_filter='' or coalesce(n.state,'new')=state_filter)
        and (q='' or strpos(lower(r.nickname),lower(q))>0 or strpos(r.actor::text,lower(q))>0
          or strpos(lower(r.source_name),lower(q))>0 or strpos(r.reporter::text,lower(q))>0)
      order by r.event_at desc,r.ref limit 21 offset skip_rows
    ) x;
  when 'signals' then
    with found as materialized (
      select r.*,coalesce(n.state,'new') state,coalesce(n.revision,0) revision,n.memo,n.changed,n.by_admin
      from cv_ops.signals r left join cv_ops.reviews n on n.kind='signals' and n.ref=r.ref
      where (person is null or person=r.actor) and r.event_at>=since_time and r.event_at<until_time
        and (state_filter='' or coalesce(n.state,'new')=state_filter)
        and (q='' or strpos(lower(r.nickname),lower(q))>0 or strpos(r.actor::text,lower(q))>0)
    )
    select (select coalesce(jsonb_agg(x),'[]') from (select * from found
        where reason_filter='' or reason=reason_filter order by event_at desc,ref limit 21 offset skip_rows) x),
      (select coalesce(jsonb_object_agg(reason,n),'{}') from
        (select reason,sum(occurrences) n from found group by reason) t)
      into payload,totals;
  when 'audit' then
    select coalesce(jsonb_agg(x),'[]') into payload from (
      select at_time,actor,db_actor,action,target,result,old_state,new_state from cv_ops.audit
      order by at_time desc,id desc limit 21 offset skip_rows
    ) x;
  else raise exception 'invalid_view';
  end case;
  if p_view in ('people','history','reports','signals','audit') then
    payload:=jsonb_build_object('rows',payload-20,'more',jsonb_array_length(payload)>20,'totals',totals);
  end if;
  insert into cv_ops.audit(actor,action,target,result) values(admin_id,'read_'||p_view,person::text,'ok');
  return jsonb_build_object('data',payload,'time',now());
end;
$$;

create or replace function public.cv_ops_review(p_kind text,p_ref text,p_state text,p_memo text,p_revision integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare admin_id uuid:=cv_ops.authorize(true); old cv_ops.reviews; found_case boolean; outcome text;
begin
  if p_kind is null or p_kind not in ('reports','signals') or p_ref is null or length(p_ref)>200
    or p_state is null or p_state not in ('new','checking','resolved','clear')
    or p_memo is null or length(p_memo)>500 or p_revision is null or p_revision<0
    then raise exception 'invalid_review'; end if;
  perform pg_advisory_xact_lock(hashtextextended('cv_ops.'||p_kind||p_ref,0));
  if p_kind='reports' then
    select true into found_case from public.cv_chat_reports r join public.cv_chat_messages m
      on m.id=r.message and m.recipient=r.reporter where r.reporter::text||'/'||r.message::text=p_ref for share of r;
  else
    select true into found_case from cv_guard.signals s
      where s.actor::text||'/'||s.reason||'/'||extract(epoch from s.hour_utc)::bigint::text=p_ref for share;
  end if;
  if found_case is not true then raise exception 'case_missing'; end if;
  select * into old from cv_ops.reviews where kind=p_kind and ref=p_ref for update;
  if coalesce(old.revision,0)<>p_revision then
    outcome:='conflict';
  else
    insert into cv_ops.reviews(kind,ref,state,memo,revision,by_admin)
      values(p_kind,p_ref,p_state,btrim(p_memo),p_revision+1,admin_id)
      on conflict(kind,ref) do update set state=excluded.state,memo=excluded.memo,
        revision=excluded.revision,by_admin=excluded.by_admin,changed=now();
    outcome:='ok';
  end if;
  insert into cv_ops.audit(actor,action,target,result,old_state,new_state)
    values(admin_id,'review_'||p_kind,p_ref,outcome,coalesce(old.state,'new'),
      case when outcome='ok' then p_state else coalesce(old.state,'new') end);
  return jsonb_build_object('result',outcome);
end;
$$;

revoke all on all tables in schema cv_ops from public,anon,authenticated;
revoke all on all sequences in schema cv_ops from public,anon,authenticated;
revoke all on all functions in schema cv_ops from public,anon,authenticated;
revoke all on function public.cv_activity(text,boolean),public.cv_ops_read(text,jsonb),
  public.cv_ops_review(text,text,text,text,integer) from public,anon,authenticated;
grant execute on function public.cv_activity(text,boolean),public.cv_ops_read(text,jsonb),
  public.cv_ops_review(text,text,text,text,integer) to authenticated;
-- Also check effective privileges inherited from other roles.
do $$
begin
  if exists(select from pg_roles r where r.rolname in ('anon','authenticated') and
    (has_schema_privilege(r.oid,'cv_ops','usage,create') or exists(
      select from pg_class c where c.relnamespace='cv_ops'::regnamespace and c.relkind in ('r','v')
        and (has_any_column_privilege(r.oid,c.oid,'select,insert,update,references')
          or has_table_privilege(r.oid,c.oid,'delete,truncate,trigger')))))
    or exists(select from pg_publication_tables where schemaname='cv_ops')
    or exists(select from pg_proc p where p.pronamespace='public'::regnamespace
      and p.proname in ('cv_activity','cv_ops_read','cv_ops_review')
      and has_function_privilege('anon',p.oid,'execute'))
  then raise exception 'Unexpected operations grants or replication'; end if;
end;
$$;
notify pgrst,'reload schema';
commit;
