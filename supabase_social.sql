begin;
create table if not exists public.cv_friend_finishes(
 game uuid not null, player uuid references auth.users on delete cascade, opponent uuid not null,
 finished timestamptz not null default now(),primary key(game,player),check(player<>opponent));
create table if not exists public.cv_chat_messages(
 id bigint generated always as identity primary key, sender uuid not null references auth.users,
 recipient uuid not null references auth.users, body text not null check(char_length(body) between 1 and 200),
 sent timestamptz not null default clock_timestamp(), seen boolean not null default false);
create index if not exists cv_chat_pair on public.cv_chat_messages(sender,recipient,id desc);
create table if not exists public.cv_chat_blocks(owner uuid, peer uuid,primary key(owner,peer));
create table if not exists public.cv_chat_reports(reporter uuid,message bigint references public.cv_chat_messages,reported timestamptz default now(),primary key(reporter,message));
revoke all on public.cv_friend_finishes,public.cv_chat_messages,public.cv_chat_blocks,public.cv_chat_reports from public,anon,authenticated;
alter table public.cv_chat_messages enable row level security;
create or replace function public.cv_friend_finish(g uuid,p uuid) returns void language sql security definer set search_path=pg_catalog as $$
 insert into public.cv_friend_finishes(game,player,opponent) values(g,auth.uid(),p) on conflict do nothing;
$$;
create or replace function public.cv_recent_peers(u uuid) returns table(peer uuid,last_game timestamptz) language sql stable security definer set search_path=pg_catalog as $$
 select who,max(at_time) from (
 select case when player_a=u then player_b else player_a end who,completed_at at_time from public.cup_vision_matches
 where u in(player_a,player_b) and status in('completed','forfeited')
 union all select f.opponent,greatest(f.finished,r.finished) from public.cv_friend_finishes f join public.cv_friend_finishes r
 on f.game=r.game and f.player=r.opponent and f.opponent=r.player where f.player=u
 ) encounters group by who order by max(at_time) desc,who limit 3;
$$;
revoke all on function public.cv_recent_peers(uuid) from public,anon,authenticated;
create or replace function public.cv_chat_allowed(p uuid) returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from public.cv_recent_peers(auth.uid()) where peer=p)
 and exists(select 1 from public.cv_recent_peers(p) where peer=auth.uid())
 and not exists(select 1 from public.cv_chat_blocks where (owner,peer) in ((auth.uid(),p),(p,auth.uid())));
$$;
create or replace function public.cv_contacts() returns table(peer uuid,name text,unread bigint,blocked boolean,available boolean)
language sql stable security definer set search_path=pg_catalog as $$
 select r.peer,p.display_name,(select count(*) from public.cv_chat_messages m where m.sender=r.peer and m.recipient=auth.uid() and not m.seen and public.cv_chat_allowed(r.peer)),
 exists(select 1 from public.cv_chat_blocks b where b.owner=auth.uid() and b.peer=r.peer), public.cv_chat_allowed(r.peer)
 from public.cv_recent_peers(auth.uid()) r join public.cup_vision_profiles p on p.user_id=r.peer order by r.last_game desc,r.peer;
$$;
create or replace function public.cv_chat_send(p uuid,msg text) returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));
 if not public.cv_chat_allowed(p) or nullif(btrim(msg),'') is null or char_length(msg)>200 then raise exception 'invalid_message'; end if;
 if exists(select from public.cv_chat_messages where sender=auth.uid() and sent>clock_timestamp()-interval '3 seconds') then raise exception 'rate_limit'; end if;
 insert into public.cv_chat_messages(sender,recipient,body) values(auth.uid(),p,btrim(msg));
end; $$;
create or replace function public.cv_chat_read(p uuid,before_id bigint default null)
returns setof public.cv_chat_messages language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not public.cv_chat_allowed(p) then raise exception 'unavailable'; end if;
 return query select * from public.cv_chat_messages m where (sender,recipient) in ((auth.uid(),p),(p,auth.uid()))
 and (before_id is null or id<before_id) order by id desc limit 51;
end; $$;
create or replace function public.cv_chat_seen(p uuid,through_id bigint) returns void language sql security definer set search_path=pg_catalog as $$
 update public.cv_chat_messages set seen=true where recipient=auth.uid() and sender=p and not seen and id<=through_id and public.cv_chat_allowed(p);
$$;
create or replace function public.cv_chat_block(p uuid,on_off boolean) returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
 if on_off then
 if not exists(select from public.cv_recent_peers(auth.uid()) where peer=p) then raise exception 'unavailable'; end if;
 insert into public.cv_chat_blocks values(auth.uid(),p) on conflict do nothing;
 else delete from public.cv_chat_blocks where owner=auth.uid() and peer=p; end if;
end; $$;
create or replace function public.cv_chat_report(mid bigint) returns void language sql security definer set search_path=pg_catalog as $$
 insert into public.cv_chat_reports select auth.uid(),id,now() from public.cv_chat_messages where id=mid and recipient=auth.uid() on conflict do nothing;
$$;
drop policy if exists cv_chat_participant on public.cv_chat_messages;
create policy cv_chat_participant on public.cv_chat_messages for select to authenticated using
 ((sender=auth.uid() and public.cv_chat_allowed(recipient)) or (recipient=auth.uid() and public.cv_chat_allowed(sender)));
grant select on public.cv_chat_messages to authenticated;
do $$ declare f regprocedure; begin
 foreach f in array array['public.cv_friend_finish(uuid,uuid)'::regprocedure,'public.cv_chat_allowed(uuid)','public.cv_contacts()','public.cv_chat_send(uuid,text)','public.cv_chat_read(uuid,bigint)','public.cv_chat_seen(uuid,bigint)','public.cv_chat_block(uuid,boolean)','public.cv_chat_report(bigint)']::regprocedure[] loop
 execute format('revoke all on function %s from public,anon',f);
 execute format('grant execute on function %s to authenticated',f);
 end loop;
 if not exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='cv_chat_messages') then
 alter publication supabase_realtime add table public.cv_chat_messages;
 end if;
end; $$;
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
  and (p_result='' or p_result='WIN' and m.winner_id=auth.uid() or p_result='LOSE' and m.winner_id<>auth.uid())
  order by m.completed_at desc,m.id desc limit 21 offset greatest(0,p_offset);
$$;
revoke all on function public.cv_history_filtered(integer,text) from public,anon;
grant execute on function public.cv_history_filtered(integer,text) to authenticated;
commit;
