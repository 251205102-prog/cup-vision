-- Apply after supabase_social.sql, between matches.
begin;

-- Reuse the participant and block checks used for reading messages.
create or replace function public.cv_inbox() returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(to_jsonb(entry) order by entry.sent desc nulls last, entry.peer), '[]')
  from (
    select c.*, latest.body, latest.sent, latest.id
    from public.cv_contacts() c
    left join lateral (
      select m.body,m.sent,m.id from public.cv_chat_messages m
      where c.available and (m.sender,m.recipient) in ((auth.uid(),c.peer),(c.peer,auth.uid()))
      order by m.id desc limit 1
    ) latest on true
  ) entry;
$$;
revoke all on function public.cv_inbox() from public,anon;
grant execute on function public.cv_inbox() to authenticated;

-- The existing grace columns encode one remaining recovery (15s) or none (0s).
-- Under the row lock, only a returning participant can consume their allowance.
create or replace function public.cv_match_pulse(p_match_id uuid) returns void
language sql security definer set search_path=pg_catalog as $$
  update public.cup_vision_matches set
    grace_a=case when player_a=auth.uid() and seen_a<=now()-interval '3 seconds'
                 then interval '0' else grace_a end,
    grace_b=case when player_b=auth.uid() and seen_b<=now()-interval '3 seconds'
                 then interval '0' else grace_b end,
    seen_a=case when player_a=auth.uid() then greatest(now(),seen_a) else seen_a end,
    seen_b=case when player_b=auth.uid() then greatest(now(),seen_b) else seen_b end
  where id=p_match_id and status='active' and auth.uid() in (player_a,player_b)
    and now() < coalesce(case when player_a=auth.uid() then reply_due_a else reply_due_b end,'infinity')
    and now() < case when player_a=auth.uid() then seen_a+grace_a else seen_b+grace_b end + interval '3 seconds'
    and created_at > now()-interval '12 minutes';
$$;

-- Relay requests are independent of individual disconnect allowances. A connected
-- player with a spent allowance must still have time to respond to a new request.
create or replace function public.cv_recovery_exchange(p_match_id uuid, p_match_secret text, p_packet jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  m public.cup_vision_matches%rowtype;
  is_a boolean;
begin
  if jsonb_typeof(p_packet) is distinct from 'object' or octet_length(p_packet::text)>65536 then
    raise exception 'invalid_recovery_packet';
  end if;
  select * into m from public.cup_vision_matches where id=p_match_id for update;
  if auth.uid() is null or auth.uid() not in (m.player_a,m.player_b) or m.id is null
     or m.match_secret is distinct from p_match_secret then raise exception 'unauthorized'; end if;
  is_a := auth.uid()=m.player_a;
  if m.status<>'active' then return jsonb_build_object('status',m.status); end if;
  if now() >= coalesce(case when is_a then m.reply_due_a else m.reply_due_b end,'infinity')
     or now() >= (case when is_a then m.seen_a+m.grace_a else m.seen_b+m.grace_b end)+interval '3 seconds'
     then return jsonb_build_object('status','timed_out'); end if;
  perform public.cv_match_pulse(p_match_id);
  update public.cup_vision_matches set recovery_a=case when is_a then p_packet else recovery_a end,
    recovery_b=case when is_a then recovery_b else p_packet end,
    reply_due_a=case when is_a then null when p_packet->'request'='true'::jsonb then
      coalesce(reply_due_a,now()+interval '18 seconds') else reply_due_a end,
    reply_due_b=case when not is_a then null when p_packet->'request'='true'::jsonb then
      coalesce(reply_due_b,now()+interval '18 seconds') else reply_due_b end where id=m.id;
  return jsonb_build_object('status','active','peer',case when is_a then m.recovery_b else m.recovery_a end);
end;
$$;
revoke all on function public.cv_recovery_exchange(uuid,text,jsonb) from public, anon;
grant execute on function public.cv_recovery_exchange(uuid,text,jsonb) to authenticated;

create or replace function public.cv_connection_state(p_match_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  m public.cup_vision_matches%rowtype;
  is_a boolean;
  own_due timestamptz;
  peer_due timestamptz;
  peer_seen timestamptz;
begin
  perform public.cv_match_pulse(p_match_id);
  select * into m from public.cup_vision_matches
    where id=p_match_id and auth.uid() in (player_a,player_b) for update;
  if not found then raise exception 'unauthorized'; end if;
  if m.status<>'active' then return jsonb_build_object('status',m.status); end if;
  is_a := auth.uid()=m.player_a;
  own_due := least(case when is_a then m.seen_a+m.grace_a else m.seen_b+m.grace_b end + interval '3 seconds',
                   case when is_a then m.reply_due_a else m.reply_due_b end);
  peer_seen := case when is_a then m.seen_b else m.seen_a end;
  peer_due := least(peer_seen + interval '3 seconds' + case when is_a then m.grace_b else m.grace_a end,
                    case when is_a then m.reply_due_b else m.reply_due_a end);
  if now()>=own_due then
    -- A late return must not count as evidence of presence in a double disconnect.
    return jsonb_build_object('status','timed_out');
  end if;
  if now()>=peer_due then
    perform public.cv_settle_loss(m.id,case when is_a then m.player_b else m.player_a end);
    return jsonb_build_object('status',(select status from public.cup_vision_matches where id=m.id));
  end if;
  return jsonb_build_object(
    'status','active',
    'reply',(case when is_a then m.reply_due_a else m.reply_due_b end) is not null,
    'mine',(case when is_a then m.grace_a else m.grace_b end)>interval '0',
    'theirs',(case when is_a then m.grace_b else m.grace_a end)>interval '0',
    'peerOffline',now()>=peer_seen+interval '3 seconds',
    'remaining',ceil(extract(epoch from peer_due-now())*1000));
end;
$$;
revoke all on function public.cv_connection_state(uuid) from public,anon;
grant execute on function public.cv_connection_state(uuid) to authenticated;

-- Unrated friend sessions do not have a ranked match row.
create table if not exists public.cv_friend_presence (
  game uuid not null, player uuid not null references auth.users on delete cascade,
  opponent uuid not null, last_seen timestamptz not null, unused boolean not null default true,
  primary key (game,player), check(player<>opponent)
);
revoke all on public.cv_friend_presence from public,anon,authenticated;
create index if not exists cv_friend_presence_age on public.cv_friend_presence(last_seen);
create or replace function public.cv_friend_connection(p_match_id uuid,p_peer uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  mine boolean;
  peer public.cv_friend_presence%rowtype;
  due timestamptz;
begin
  insert into public.cv_friend_presence as f(game,player,opponent,last_seen)
    values(p_match_id,auth.uid(),p_peer,now())
    on conflict(game,player) do update set
      last_seen=greatest(f.last_seen,now()), unused=f.unused and now()<f.last_seen+interval '3 seconds'
    where f.opponent=p_peer and now()<f.last_seen+case when f.unused then interval '18 seconds' else interval '3 seconds' end
    returning unused into mine;
  if not found then return jsonb_build_object('status','timed_out'); end if;
  select * into peer from public.cv_friend_presence
    where game=p_match_id and player=p_peer and opponent=auth.uid();
  if not found then return jsonb_build_object('status','waiting'); end if;
  due := peer.last_seen+case when peer.unused then interval '18 seconds' else interval '3 seconds' end;
  return jsonb_build_object('status',case when now()>=due then 'forfeited' else 'active' end,
    'mine',mine,'theirs',peer.unused,'peerOffline',now()>=peer.last_seen+interval '3 seconds',
    'remaining',ceil(extract(epoch from due-now())*1000));
end;
$$;
revoke all on function public.cv_friend_connection(uuid,uuid) from public,anon;
grant execute on function public.cv_friend_connection(uuid,uuid) to authenticated;

create or replace function public.cv_expire_connections() returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare m record; due_a timestamptz; due_b timestamptz;
begin
  delete from public.cv_friend_presence where last_seen<now()-interval '1 day';
  for m in select * from public.cup_vision_matches where status='active' and seen_a is not null
    and least(seen_a,seen_b)<now()-interval '3 seconds' for update skip locked loop
    due_a := least(m.seen_a+m.grace_a+interval '3 seconds',m.reply_due_a);
    due_b := least(m.seen_b+m.grace_b+interval '3 seconds',m.reply_due_b);
    if due_a<=now() and due_b<=now() then
      update public.cup_vision_matches set status='expired',completed_at=now() where id=m.id;
      update public.cup_vision_profiles set active_match_id=null where active_match_id=m.id;
    elsif due_a<=now() and m.seen_b>=due_a then
      perform public.cv_settle_loss(m.id,m.player_a);
    elsif due_b<=now() and m.seen_a>=due_b then
      perform public.cv_settle_loss(m.id,m.player_b);
    end if;
  end loop;
end;
$$;
revoke all on function public.cv_expire_connections() from public,anon,authenticated;

commit;
