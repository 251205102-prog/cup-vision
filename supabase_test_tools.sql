-- OPTIONAL. Install only during testing, after supabase_tower_v5.sql.
-- No grants to enroll accounts, no implicit developers or test targets.
begin;
create schema if not exists cv_test;
revoke all on schema cv_test from public,anon,authenticated;
create table if not exists cv_test.developers (
  player uuid primary key references auth.users(id) on delete cascade
);
create table if not exists cv_test.targets (
  player uuid primary key references auth.users(id) on delete cascade
);
create table if not exists cv_test.state (
  player uuid primary key references auth.users(id) on delete cascade,
  history_after timestamptz, chat_after bigint, cpu uuid, vision uuid, ranked uuid
);
create table if not exists cv_test.pending (
  actor uuid primary key, token uuid not null, expires timestamptz not null,
  snapshot jsonb not null, confirmed boolean not null
);
alter table cv_test.pending add column if not exists session_id text;
create table if not exists cv_test.audit (
  id bigint generated always as identity primary key, performed_at timestamptz default clock_timestamp(),
  actor uuid not null, snapshot jsonb not null
);
revoke all on all tables in schema cv_test from public,anon,authenticated;
alter table cv_test.developers enable row level security;
alter table cv_test.targets enable row level security;
alter table cv_test.state enable row level security;
alter table cv_test.pending enable row level security;
alter table cv_test.audit enable row level security;

-- Shared rows belong to two players. Keep the other participant's history,
-- chat, abuse reports, and match settlement receipts intact.
create or replace function public.cv_chat_floor() returns bigint
language sql stable security definer set search_path=pg_catalog as $$
  select coalesce((select chat_after from cv_test.state where player=auth.uid()),0)
$$;
revoke all on function public.cv_chat_floor() from public,anon;
grant execute on function public.cv_chat_floor() to authenticated;
do $$ begin
  if not exists(select from pg_policies where schemaname='public' and tablename='cv_chat_messages'
    and policyname='cv_chat_after_reset') then
    create policy cv_chat_after_reset on public.cv_chat_messages as restrictive for select to authenticated
      using (id > (select public.cv_chat_floor()));
  end if;
end $$;
create or replace function public.cv_my_history(p_offset integer default 0)
returns table(played_at timestamptz,opponent text,outcome text,my_score integer,their_score integer,
 before_rating integer,after_rating integer,delta integer,finish text)
language sql stable security definer set search_path=pg_catalog as $$
  select m.completed_at,p.display_name,
    case when m.winner_id is null then 'DRAW' when m.winner_id=auth.uid() then 'WIN' else 'LOSE' end,
    case when m.player_a=auth.uid() then m.score_a else m.score_b end,
    case when m.player_a=auth.uid() then m.score_b else m.score_a end,
    case when m.player_a=auth.uid() then m.rating_a_before else m.rating_b_before end,
    case when m.player_a=auth.uid() then m.rating_a_after else m.rating_b_after end,
    case when m.player_a=auth.uid() then m.delta_a else m.delta_b end,
    case when m.status='completed' then '通常決着' when m.winner_id=auth.uid() then '不戦勝' else '途中退出' end
  from public.cup_vision_matches m join public.cup_vision_profiles p
    on p.user_id=case when m.player_a=auth.uid() then m.player_b else m.player_a end
  where auth.uid() in (m.player_a,m.player_b) and m.status in ('completed','forfeited')
  and m.completed_at>coalesce((select history_after from cv_test.state where player=auth.uid()),'-infinity'::timestamptz)
  order by m.completed_at desc,m.id desc limit 21 offset greatest(0,p_offset);
$$;
create or replace function public.cv_history_filtered(p_offset integer,p_result text)
returns table(played_at timestamptz,opponent text,outcome text,my_score integer,their_score integer,
 before_rating integer,after_rating integer,delta integer,finish text)
language sql stable security definer set search_path=pg_catalog as $$
  select m.completed_at,p.display_name,
    case when m.winner_id is null then 'DRAW' when m.winner_id=auth.uid() then 'WIN' else 'LOSE' end,
    case when m.player_a=auth.uid() then m.score_a else m.score_b end,
    case when m.player_a=auth.uid() then m.score_b else m.score_a end,
    case when m.player_a=auth.uid() then m.rating_a_before else m.rating_b_before end,
    case when m.player_a=auth.uid() then m.rating_a_after else m.rating_b_after end,
    case when m.player_a=auth.uid() then m.delta_a else m.delta_b end,
    case when m.status='completed' then '通常決着' when m.winner_id=auth.uid() then '不戦勝' else '途中退出' end
  from public.cup_vision_matches m join public.cup_vision_profiles p
    on p.user_id=case when m.player_a=auth.uid() then m.player_b else m.player_a end
  where auth.uid() in (m.player_a,m.player_b) and m.status in ('completed','forfeited')
  and m.completed_at>coalesce((select history_after from cv_test.state where player=auth.uid()),'-infinity'::timestamptz)
  and (p_result='' or p_result='WIN' and m.winner_id=auth.uid() or p_result='LOSE' and m.winner_id<>auth.uid())
  order by m.completed_at desc,m.id desc limit 21 offset greatest(0,p_offset);
$$;
create or replace function public.cv_contacts() returns table(peer uuid,name text,unread bigint,blocked boolean,available boolean)
language sql stable security definer set search_path=pg_catalog as $$
 select r.peer,p.display_name,(select count(*) from public.cv_chat_messages m where m.id>public.cv_chat_floor() and m.sender=r.peer and m.recipient=auth.uid() and not m.seen and public.cv_chat_allowed(r.peer)),
 exists(select 1 from public.cv_chat_blocks b where b.owner=auth.uid() and b.peer=r.peer), public.cv_chat_allowed(r.peer)
 from public.cv_recent_peers(auth.uid()) r join public.cup_vision_profiles p on p.user_id=r.peer order by r.last_game desc,r.peer;
$$;
create or replace function public.cv_chat_read(p uuid,before_id bigint default null)
returns setof public.cv_chat_messages language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not public.cv_chat_allowed(p) then raise exception 'unavailable'; end if;
 return query select * from public.cv_chat_messages m where m.id>public.cv_chat_floor() and (sender,recipient) in ((auth.uid(),p),(p,auth.uid()))
 and (before_id is null or id<before_id) order by id desc limit 51;
end; $$;
create or replace function public.cv_chat_seen(p uuid,through_id bigint) returns void language sql security definer set search_path=pg_catalog as $$
 update public.cv_chat_messages set seen=true where id>public.cv_chat_floor() and recipient=auth.uid() and sender=p and not seen and id<=through_id and public.cv_chat_allowed(p);
$$;
create or replace function public.cv_inbox() returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(to_jsonb(entry) order by entry.sent desc nulls last, entry.peer), '[]')
  from (
    select c.*, latest.body, latest.sent, latest.id
    from public.cv_contacts() c
    left join lateral (
      select m.body,m.sent,m.id from public.cv_chat_messages m
      where m.id>public.cv_chat_floor() and c.available and (m.sender,m.recipient) in ((auth.uid(),c.peer),(c.peer,auth.uid()))
      order by m.id desc limit 1
    ) latest on true
  ) entry;
$$;

-- Own browser reset generations only. No target directory is exposed.
create or replace function public.cv_test_status() returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  select jsonb_build_object('developer',exists(select from cv_test.developers where player=auth.uid()),
    'target',exists(select from cv_test.targets where player=auth.uid()),
    'versions',(select jsonb_build_object('cpu',cpu,'vision',vision,'ranked',ranked)
                from cv_test.state where player=auth.uid()))
$$;
revoke all on function public.cv_test_status() from public,anon;
grant execute on function public.cv_test_status() to authenticated;

create or replace function public.cv_test_reset(
  p_step text, p_scope text, p_kind text, p_player uuid default null,
  p_token uuid default null, p_phrase text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  uid uuid:=auth.uid();
  sid text:=nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id';
  ids uuid[];
  people jsonb;
  counts jsonb:='{}';
  snap jsonb;
  pending cv_test.pending;
  nonce uuid:=gen_random_uuid();
  bulk boolean:=p_scope='all' or p_kind='all';
  purge_pairs boolean:=p_scope='all' and p_kind='all';
  do_rank boolean:=p_kind in ('ranked','boards','all');
  do_tower boolean:=p_kind in ('tower','boards','all');
  do_daily boolean:=p_kind in ('daily','boards','all');
  do_skins boolean:=p_kind in ('skins','all');
  do_history boolean:=p_kind in ('history','all');
  do_chat boolean:=p_kind in ('chat','all');
  do_cpu boolean:=p_kind in ('cpu','all');
  do_vision boolean:=p_kind in ('vision','all');
  cutoff timestamptz;
  chat_id bigint;
begin
  if uid is null or nullif(sid,'') is null or not exists(select from cv_test.developers where player=uid for share)
    then raise exception 'developer_required'; end if;
  if p_step is null or p_step not in ('preview','confirm','apply') or
     p_kind is null or p_kind not in ('ranked','history','boards','tower','daily','skins','cpu','vision','chat','all') or
     p_scope is null or p_scope not in ('self','one','all') or
     ((p_scope='one')<>(p_player is not null)) then raise exception 'invalid_request'; end if;
  perform pg_advisory_xact_lock(hashtextextended('cv_test.reset',0));
  lock table cv_test.targets in share mode;
  select array_agg(player order by player) into ids from cv_test.targets
    where p_scope='all' or player=case when p_scope='self' then uid else p_player end;
  if ids is null then raise exception 'test_target_required'; end if;
  if p_step<>'preview' then
    select * into pending from cv_test.pending where actor=uid and token=p_token and session_id=sid
      and expires>clock_timestamp() for update;
    if not found then raise exception 'expired_preview'; end if;
    if p_step='apply' and bulk and
      (not pending.confirmed or p_phrase is distinct from 'RESET TEST DATA')
      then raise exception 'confirmation_required'; end if;
  end if;
  -- Short transaction, never hold locks while the operator is reading the screen.
  -- Fail closed on concurrent writes instead of waiting on live matches.
  if p_step='apply' then
    lock table public.cup_vision_profiles,public.cup_vision_matches in share row exclusive mode nowait;
    if do_tower or do_skins then lock table public.cv_tower in share row exclusive mode nowait; end if;
    if do_daily then lock table public.cv_daily_players in share row exclusive mode nowait; end if;
    if do_chat then lock table public.cv_chat_messages in share row exclusive mode nowait; end if;
    if purge_pairs then
      lock table public.cv_round_receipts,public.cv_friend_finishes,public.cv_chat_reports
        in share row exclusive mode nowait;
    end if;
  end if;
  if exists(select from public.cup_vision_matches where status='active'
            and (player_a=any(ids) or player_b=any(ids))) or
     exists(select from public.cup_vision_profiles where user_id=any(ids) and active_match_id is not null)
    then raise exception 'active_match'; end if;
  select jsonb_agg(jsonb_build_object('id',i,'name',coalesce(display_name,'未設定')) order by i)
    into people from unnest(ids) i left join public.cup_vision_profiles on user_id=i;
  if do_rank then
    counts:=counts || (select jsonb_build_object('ranked',count(*),'rank_entries',
      count(*) filter(where greatest(wins,losses,draws)>0)) from public.cup_vision_profiles where user_id=any(ids));
  end if;
  if do_history then
    counts:=counts || (select jsonb_build_object('history',count(*))
      from unnest(ids) i join public.cup_vision_matches m on i in (m.player_a,m.player_b)
      left join cv_test.state s on s.player=i
      where m.status in ('completed','forfeited') and m.completed_at>coalesce(s.history_after,'-infinity'));
  end if;
  if do_tower then
    counts:=counts || (select jsonb_build_object('tower',count(*),'tower_entries',count(*) filter(where v5_stage>0))
      from public.cv_tower where player=any(ids));
  end if;
  if do_daily then
    counts:=counts || (select jsonb_build_object('daily',count(*),'attempts',coalesce(sum(attempts),0),
      'daily_entries',count(ranked_hits)) from public.cv_daily_players where player=any(ids));
  end if;
  if do_skins then
    counts:=counts || (select jsonb_build_object('skins',coalesce(sum(cardinality(unlocked)-1),0))
      from public.cv_tower where player=any(ids));
  end if;
  if do_chat then
    counts:=counts || (select jsonb_build_object('chat',count(*),'unread',count(*) filter(where recipient=i and not seen))
      from unnest(ids) i join public.cv_chat_messages m on i in (m.sender,m.recipient)
      left join cv_test.state s on s.player=i where m.id>coalesce(s.chat_after,0));
  end if;
  if do_cpu then counts:=counts || jsonb_build_object('cpu',cardinality(ids)); end if;
  if do_vision then counts:=counts || jsonb_build_object('vision',cardinality(ids)); end if;
  if purge_pairs then
    counts:=counts || jsonb_build_object(
      'matches',(select count(*) from public.cup_vision_matches where player_a=any(ids) and player_b=any(ids)),
      'receipts',(select count(*) from public.cv_round_receipts r join public.cup_vision_matches m
        on r.match_id=m.id where m.player_a=any(ids) and m.player_b=any(ids)),
      'friends',(select count(*) from public.cv_friend_finishes where player=any(ids) and opponent=any(ids)),
      'messages',(select count(*) from public.cv_chat_messages m where sender=any(ids) and recipient=any(ids)
        and not exists(select from public.cv_chat_reports where message=m.id)));
  end if;
  snap:=jsonb_build_object('scope',p_scope,'kind',p_kind,'targets',people,'counts',counts,'bulk',bulk);
  if p_step<>'preview' and pending.snapshot is distinct from snap then raise exception 'preview_changed'; end if;
  if p_step<>'apply' then
    insert into cv_test.pending(actor,token,expires,snapshot,confirmed,session_id)
      values(uid,nonce,clock_timestamp()+interval '3 minutes',snap,p_step='confirm',sid)
      on conflict(actor) do update set token=excluded.token,expires=excluded.expires,
        snapshot=excluded.snapshot,confirmed=excluded.confirmed,session_id=excluded.session_id;
    return snap || jsonb_build_object('token',nonce);
  end if;

  cutoff:=clock_timestamp();
  if do_chat then select coalesce(max(id),0) into chat_id from public.cv_chat_messages; end if;
  insert into cv_test.state as s(player,history_after,chat_after,cpu,vision,ranked)
    select i,case when do_history then cutoff end,chat_id,case when do_cpu then nonce end,
      case when do_vision then nonce end,case when do_rank then nonce end from unnest(ids) i
    on conflict(player) do update set history_after=coalesce(excluded.history_after,s.history_after),
      chat_after=coalesce(excluded.chat_after,s.chat_after),cpu=coalesce(excluded.cpu,s.cpu),
      vision=coalesce(excluded.vision,s.vision),ranked=coalesce(excluded.ranked,s.ranked);
  if do_rank then
    update public.cup_vision_profiles set rating=1000,wins=0,losses=0,draws=0,current_streak=0,
      best_streak=0,updated_at=cutoff where user_id=any(ids);
  end if;
  if do_daily then delete from public.cv_daily_players where player=any(ids); end if;
  if do_tower then
    update public.cv_tower set run=null,plan=null,solution=null,ready_at=null,last_result=null,
      question=1,stage=1,lives=3,streak=0,total_ms=0,current_run=false,iris_run=false,tunnel_run=false,v5_run=false,
      best_stage=0,best_lives=0,best_ms=0,best_streak=0,season_stage=0,season_lives=0,season_ms=0,season_streak=0,
      iris_stage=0,iris_lives=0,iris_ms=0,iris_streak=0,tunnel_stage=0,tunnel_lives=0,tunnel_ms=0,tunnel_streak=0,
      v5_stage=0,v5_lives=0,v5_ms=0,v5_streak=0 where player=any(ids);
  end if;
  if do_skins then
    update public.cv_tower set equipped='DEFAULT',unlocked=array['DEFAULT'] where player=any(ids);
  end if;
  -- Only the explicit all-data / all-test-accounts operation may purge
  -- shared originals, and only when BOTH participants are selected testers.
  if purge_pairs then
    delete from public.cv_chat_messages m where sender=any(ids) and recipient=any(ids)
      and not exists(select from public.cv_chat_reports where message=m.id);
    delete from public.cv_friend_finishes where player=any(ids) and opponent=any(ids);
    delete from public.cup_vision_matches where player_a=any(ids) and player_b=any(ids) and status<>'active';
  end if;
  insert into cv_test.audit(actor,snapshot) values(uid,snap);
  delete from cv_test.pending where actor=uid;
  return snap || jsonb_build_object('applied',true);
end;
$$;
revoke all on function public.cv_test_reset(text,text,text,uuid,uuid,text) from public,anon;
grant execute on function public.cv_test_reset(text,text,text,uuid,uuid,text) to authenticated;
commit;
