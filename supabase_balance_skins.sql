-- Additive upgrade after supabase_tower.sql. Leave existing scores and skins in place.
begin;
-- Existing best_* and cv_tower_board() stay on the legacy leaderboard.
-- Only runs started after this migration can enter the new leaderboard.
alter table public.cv_tower
  add column if not exists current_run boolean not null default false,
  add column if not exists season_stage bigint not null default 0,
  add column if not exists season_lives integer not null default 0,
  add column if not exists season_ms bigint not null default 0,
  add column if not exists season_streak bigint not null default 0;
create index if not exists cv_tower_current_rank on public.cv_tower(season_stage desc,season_lives desc,season_ms)
  where season_stage>0;

create or replace function public.cv_collection(p_equip text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  u uuid := auth.uid();
  s public.cv_tower;
begin
  if u is null then raise exception 'login_required'; end if;
  if p_equip is not null then
    insert into public.cv_tower(player) values(u) on conflict do nothing;
    update public.cv_tower set equipped=p_equip where player=u and p_equip=any(unlocked);
    if not found then raise exception 'skin_locked'; end if;
  end if;
  select * into s from public.cv_tower where player=u;
  return jsonb_build_object('equipped',coalesce(s.equipped,'DEFAULT'),
    'best',greatest(s.best_stage,s.season_stage,0),'record',greatest(s.best_streak,s.season_streak,0),
    'skins',(select jsonb_agg(jsonb_build_object('id',skin,'goal',clear_stage,
      'owned',skin=any(coalesce(s.unlocked,array['DEFAULT']))) order by clear_stage)
      from public.cv_tower_catalog()));
end;
$$;

create or replace function public.cv_tower_current_board()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  with board as (
    select rank() over(order by t.season_stage desc,t.season_lives desc,t.season_ms) place,
      t.player=auth.uid() me, coalesce(p.display_name,'チャレンジャー') as name,
      t.season_stage stage,t.season_lives lives,t.season_ms ms,t.season_streak streak
    from public.cv_tower t left join public.cup_vision_profiles p on p.user_id=t.player
    where t.season_stage>0
  )
  select jsonb_build_object('mine',(select place from board where me),
    'participants',(select count(*) from board),
    'scores',coalesce((select jsonb_agg(to_jsonb(b) order by place,name)
      from (select * from board where place<=100 or me) b),'[]'::jsonb))
$$;

revoke all on function public.cv_tower_current_board() from public,anon;
grant execute on function public.cv_tower_current_board() to authenticated;

-- start opens question 1. Subsequent opens are read-only retries until graded.
-- A client supplies only a run key, request sequence and selected slot.
create or replace function public.cv_tower_play(p_run uuid,p_question bigint,p_action text,p_pick integer default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  u uuid := auth.uid();
  s public.cv_tower;
  n integer;
  steps integer;
  duration integer;
  boss boolean;
  origin_slot integer;
  a integer;
  b integer;
  previous_pair integer := -1;
  kind text;
  advanced boolean;
  feint boolean;
  path jsonb := '[]';
  elapsed bigint;
  correct boolean;
  reward text;
  better boolean;
begin
  if u is null or p_run is null or p_question is null then raise exception 'invalid_user_or_run'; end if;
  if p_action='start' and p_question=1 then
    insert into public.cv_tower as t(player,run,current_run) values(u,p_run,true)
    on conflict(player) do update set current_run=true,run=p_run,question=1,stage=1,lives=3,streak=0,total_ms=0,
      plan=null,solution=null,ready_at=null,last_result=null
    where t.run is distinct from p_run;
  end if;
  select * into s from public.cv_tower where player=u and run=p_run for update;
  if not found then raise exception 'invalid_run'; end if;
  if p_action='answer' and p_question=s.question-1 and s.last_result is not null then
    return s.last_result;
  end if;
  if p_question<>s.question or s.lives=0 then raise exception 'invalid_question'; end if;
  if p_action='answer' then
    if s.plan is null or p_pick is null or p_pick < -1 or p_pick >= (s.plan->>'count')::int then
      raise exception 'invalid_pick';
    end if;
    elapsed := floor(extract(epoch from clock_timestamp()-s.ready_at)*1000);
    if elapsed<0 then raise exception 'too_early'; end if;
    correct := elapsed<=3000 and p_pick=s.solution;
    if correct then
      select skin into reward from public.cv_tower_catalog()
        where clear_stage=s.stage and not (skin=any(s.unlocked));
      if reward is not null then s.unlocked := array_append(s.unlocked,reward); end if;
      s.stage := s.stage+1;
      s.streak := s.streak+1;
      s.total_ms := s.total_ms+elapsed;
    else
      s.lives := s.lives-1;
      s.streak := 0;
    end if;
    -- Compare lives at the instant of reaching the stage, not after game over.
    if s.current_run then
      better := (s.stage,s.lives,-s.total_ms) > (s.season_stage,s.season_lives,-s.season_ms);
      if better then
        s.season_stage:=s.stage;
        s.season_lives:=s.lives;
        s.season_ms:=s.total_ms;
      end if;
      s.season_streak:=greatest(s.season_streak,s.streak);
    else
      -- A run already in progress at upgrade stays in its own division.
      if (s.stage,s.lives,-s.total_ms) > (s.best_stage,s.best_lives,-s.best_ms) then
        s.best_stage:=s.stage;
        s.best_lives:=s.lives;
        s.best_ms:=s.total_ms;
      end if;
      s.best_streak:=greatest(s.best_streak,s.streak);
    end if;
    s.last_result := jsonb_build_object('correct',correct,'solution',s.solution,
      'timeout',elapsed>3000 or p_pick=-1,'stage',s.stage,'lives',s.lives,'reward',reward,
      'streak',s.streak,'best',greatest(s.best_stage,s.season_stage),
      'record',greatest(s.best_streak,s.season_streak),'ms',s.total_ms);
    update public.cv_tower set question=s.question+1,stage=s.stage,lives=s.lives,streak=s.streak,
      total_ms=s.total_ms,plan=null,solution=null,ready_at=null,last_result=s.last_result,
      best_stage=s.best_stage,best_lives=s.best_lives,best_ms=s.best_ms,best_streak=s.best_streak,
      season_stage=s.season_stage,season_lives=s.season_lives,season_ms=s.season_ms,season_streak=s.season_streak,
      unlocked=s.unlocked where player=u;
    return s.last_result;
  end if;
  if p_action is distinct from 'open' and (p_action is distinct from 'start' or p_question<>1) then
    raise exception 'invalid_action';
  end if;
  if s.plan is null then
    boss := s.stage%5=0;
    if not s.current_run or s.stage<=3 then
      n := case when s.stage<=10 then 3 when s.stage<=20 then 4 else 5 end;
      steps := least(16,4+s.stage/3+case when boss then 2 else 0 end);
      duration := 830-least(360,(s.stage-1)*15)-least(75,greatest(0,s.stage-25)*3);
    else
      n := case when s.stage<8 then 3 when s.stage<16 then 4 else 5 end;
      steps := least(18,5+s.stage/2+case when s.stage>=10 then 2 else 0 end)
        + case when boss then 3 else 0 end;
      -- Bound speed and distance even after the difficulty curve plateaus.
      duration := greatest(385,case when s.stage<10 then 820-30*s.stage
        else 520-least(125,(s.stage-10)*9) end - case when boss then 50 else 0 end);
    end if;
    advanced := s.current_run and s.stage>=4;
    origin_slot := floor(random()*n);
    s.solution := origin_slot;
    for i in 1..steps loop
      -- Bosses use a three-cup sweep. Later stages also weave two pairs.
      feint := advanced and (i=3 or (s.stage>=10 and i=7)
        or (i>4 and i<steps and i%4=1 and random()<.40));
      if (boss and i in (2,steps)) or
         (advanced and not feint and (i=2 or (s.stage>=10 and i%5=1 and i>1)
           or (i>4 and i%6<>2 and random()<.18))) or
         (not advanced and s.stage>=16 and random()<least(.32,s.stage*.008)) then
        kind := 'rotate';
        a := floor(random()*(n-2));
        b := a+2;
        if random()<.5 then a:=b; b:=a-2; end if;
        if s.solution=a then s.solution:=b;
        elsif s.solution between least(a,b) and greatest(a,b) then
          s.solution:=s.solution+sign(a-b)::integer;
        end if;
      elsif (advanced and n>=4 and not feint and (i=4 or i%6=2 or (i>4 and random()<.22)))
         or (not advanced and s.stage>=16 and (i=4 or random()<least(.3,s.stage*.006))) then
        kind := 'double';
        a:=0; b:=1;
        s.solution := case s.solution when 0 then 1 when 1 then 0
          when n-2 then n-1 when n-1 then n-2 else s.solution end;
      else
        kind := case when feint or (not advanced and s.stage>=6 and (i=3 or (i>3 and random()<.12))) then 'feint' else 'swap' end;
        a := case when i=1 then origin_slot else floor(random()*n)::integer end;
        select k into b from generate_series(0,n-1) k
          where k<>a and abs(k-a)<=2 and least(k,a)*10+greatest(k,a)<>previous_pair
          order by random() limit 1;
        if kind='swap' then
          s.solution := case s.solution when a then b when b then a else s.solution end;
        end if;
      end if;
      previous_pair := least(a,b)*10+greatest(a,b);
      path := path || jsonb_build_array(jsonb_build_array(a,b,kind='feint',kind));
    end loop;
    s.plan := jsonb_build_object('start',origin_slot,'count',n,'moves',path,'duration',duration,
      'boss',boss,'hazard',case when s.stage>15 then 'blackout' when s.stage>10 then 'image' else '' end,
      'extraImage',s.stage>20);
    update public.cv_tower set plan=s.plan,solution=s.solution,
      ready_at=clock_timestamp()+(1300+steps*duration)*interval '1 millisecond',
      season_stage=case when current_run then greatest(season_stage,1) else season_stage end,
      season_lives=case when current_run and season_stage<=1 then 3 else season_lives end
      where player=u;
  end if;
  return s.plan;
end;
$$;

-- Return only a verified equipped finish, never another player's inventory.
create or replace function public.cv_verified_finish(u uuid)
returns text language sql stable security definer set search_path=pg_catalog as $$
  select coalesce((select t.equipped from public.cv_tower t
    join public.cv_tower_catalog() c on c.skin=t.equipped
    where t.player=u and t.equipped=any(t.unlocked)), 'DEFAULT');
$$;
revoke all on function public.cv_verified_finish(uuid) from public,anon,authenticated;

alter table public.cup_vision_matches
  add column if not exists skin_a text, add column if not exists skin_b text;
alter table public.cv_friend_presence add column if not exists skin text;

-- Freeze both finishes once, under the same lock as the first authenticated pulse.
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
  if m.skin_a is null then
    m.skin_a := public.cv_verified_finish(m.player_a);
    m.skin_b := public.cv_verified_finish(m.player_b);
    update public.cup_vision_matches set skin_a=m.skin_a,skin_b=m.skin_b where id=m.id;
  end if;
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
    'mySkin',case when is_a then m.skin_a else m.skin_b end,
    'peerSkin',case when is_a then m.skin_b else m.skin_a end,
    'reply',(case when is_a then m.reply_due_a else m.reply_due_b end) is not null,
    'mine',(case when is_a then m.grace_a else m.grace_b end)>interval '0',
    'theirs',(case when is_a then m.grace_b else m.grace_a end)>interval '0',
    'peerOffline',now()>=peer_seen+interval '3 seconds',
    'remaining',ceil(extract(epoch from peer_due-now())*1000));
end;
$$;

-- Each authenticated friend records their own finish once. Require reciprocal presence.
create or replace function public.cv_friend_connection(p_match_id uuid,p_peer uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  mine boolean;
  my_skin text;
  peer public.cv_friend_presence%rowtype;
  due timestamptz;
begin
  insert into public.cv_friend_presence as f(game,player,opponent,last_seen)
    values(p_match_id,auth.uid(),p_peer,now())
    on conflict(game,player) do update set
      last_seen=greatest(f.last_seen,now()), unused=f.unused and now()<f.last_seen+interval '3 seconds'
    where f.opponent=p_peer and now()<f.last_seen+case when f.unused then interval '18 seconds' else interval '3 seconds' end
    returning unused,skin into mine,my_skin;
  if not found then return jsonb_build_object('status','timed_out'); end if;
  if my_skin is null then
    my_skin := public.cv_verified_finish(auth.uid());
    update public.cv_friend_presence set skin=my_skin where game=p_match_id and player=auth.uid();
  end if;
  select * into peer from public.cv_friend_presence
    where game=p_match_id and player=p_peer and opponent=auth.uid();
  if not found then return jsonb_build_object('status','waiting'); end if;
  due := peer.last_seen+case when peer.unused then interval '18 seconds' else interval '3 seconds' end;
  return jsonb_build_object('status',case when now()>=due then 'forfeited' else 'active' end,
    'mySkin',my_skin,'peerSkin',peer.skin,
    'mine',mine,'theirs',peer.unused,'peerOffline',now()>=peer.last_seen+interval '3 seconds',
    'remaining',ceil(extract(epoch from due-now())*1000));
end;
$$;
commit;
