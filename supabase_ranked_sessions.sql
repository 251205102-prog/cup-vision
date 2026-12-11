begin;
create or replace function public.cv_settle_loss(
  p_match_id uuid,
  p_loser uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_uid uuid := p_loser;
  v_m public.cup_vision_matches%rowtype;
  v_is_a boolean;
  v_actual_a numeric;
  v_actual_b numeric;
  v_delta_a integer;
  v_delta_b integer;
  v_after_a integer;
  v_after_b integer;
begin
  if v_uid is null then
    raise exception 'authentication_required';
  end if;

  select * into v_m
  from public.cup_vision_matches
  where id = p_match_id
  for update;

  if v_m.id is null or v_m.status <> 'active' or v_m.seen_a is null or v_m.created_at <= now()-interval '12 minutes' then
    return jsonb_build_object('settled', false);
  end if;
  if (v_uid <> v_m.player_a and v_uid <> v_m.player_b) then
    raise exception 'unauthorized';
  end if;

  v_is_a := (v_uid = v_m.player_a);
  if v_is_a then
    v_actual_a := 0.0; v_actual_b := 1.0;
  else
    v_actual_a := 1.0; v_actual_b := 0.0;
  end if;

  -- 同じプロフィールを使う新しい試合と競合しても古い値を上書きしない。
  perform user_id from public.cup_vision_profiles
    where user_id in (v_m.player_a,v_m.player_b) order by user_id for update;
  if exists(select 1 from public.cup_vision_profiles
    where user_id in (v_m.player_a,v_m.player_b) and active_match_id is distinct from p_match_id) then
    return jsonb_build_object('settled',false,'reason','expired');
  end if;

  v_after_a := greatest(100, least(4000, v_m.rating_a_before + case when v_actual_a=1 then 16 else -48 end));
  v_after_b := greatest(100, least(4000, v_m.rating_b_before + case when v_actual_b=1 then 16 else -48 end));
  v_delta_a := v_after_a - v_m.rating_a_before;
  v_delta_b := v_after_b - v_m.rating_b_before;

  update public.cup_vision_matches
     set status = 'forfeited', recovery_a = null, recovery_b = null,
         rating_a_after = v_after_a,
         rating_b_after = v_after_b,
         delta_a = v_delta_a,
         delta_b = v_delta_b,
         winner_id = case when v_is_a then v_m.player_b else v_m.player_a end,
         forfeit_loser_id = v_uid,
         completed_at = now()
   where id = p_match_id;

  update public.cup_vision_profiles
     set rating = v_after_a,
         wins = wins + case when v_actual_a = 1.0 then 1 else 0 end,
         losses = losses + case when v_actual_a = 0.0 then 1 else 0 end,
         current_streak = case when v_actual_a = 1.0 then current_streak + 1 else 0 end,
         best_streak = case when v_actual_a = 1.0 then greatest(best_streak, current_streak + 1) else best_streak end,
         active_match_id = null,
         updated_at = now()
   where user_id = v_m.player_a;

  update public.cup_vision_profiles
     set rating = v_after_b,
         wins = wins + case when v_actual_b = 1.0 then 1 else 0 end,
         losses = losses + case when v_actual_b = 0.0 then 1 else 0 end,
         current_streak = case when v_actual_b = 1.0 then current_streak + 1 else 0 end,
         best_streak = case when v_actual_b = 1.0 then greatest(best_streak, current_streak + 1) else best_streak end,
         active_match_id = null,
         updated_at = now()
   where user_id = v_m.player_b;

  return jsonb_build_object('settled', true, 'status', 'forfeited');
end;
$$;
revoke all on function public.cv_settle_loss(uuid,uuid) from public,anon,authenticated;

create or replace function public.cv_forfeit_active_match(p_match_id uuid,p_match_secret text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
  if not exists(select 1 from public.cup_vision_matches where id=p_match_id
    and auth.uid() in (player_a,player_b) and match_secret=p_match_secret)
    then raise exception 'unauthorized'; end if;
  return public.cv_settle_loss(p_match_id,auth.uid());
end;
$$;

create index if not exists cv_active_seen on public.cup_vision_matches (least(seen_a,seen_b)) where status='active';

create or replace function public.cv_expire_connections() returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare m record; due_a timestamptz; due_b timestamptz;
begin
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

create or replace function public.cv_my_match_state(p_id uuid,p_secret text) returns text
language sql stable security definer set search_path=pg_catalog as $$
  select status from public.cup_vision_matches where id=p_id and match_secret=p_secret
    and auth.uid() in (player_a,player_b);
$$;
revoke all on function public.cv_my_match_state(uuid,text) from public,anon;
grant execute on function public.cv_my_match_state(uuid,text) to authenticated;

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
  order by m.completed_at desc,m.id desc limit 21 offset greatest(0,p_offset);
$$;
revoke all on function public.cv_my_history(integer) from public,anon;
grant execute on function public.cv_my_history(integer) to authenticated;
revoke select on public.cup_vision_matches from public,anon,authenticated;

create or replace function public.cv_submit_ranked_result(
  p_match_id uuid,
  p_match_secret text,
  p_my_score integer,
  p_opp_score integer,
  p_opponent_disconnected boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_m public.cup_vision_matches%rowtype;
  v_flash_points constant integer := 100;
  v_max_guess constant integer := 700 + v_flash_points;
  v_is_a boolean;
  v_score_a integer;
  v_score_b integer;
  v_actual_a numeric;
  v_actual_b numeric;
  v_delta_a integer;
  v_delta_b integer;
  v_after_a integer;
  v_after_b integer;
  v_winner uuid := null;
  v_my_prof public.cup_vision_profiles%rowtype;
begin
  if v_uid is null then
    raise exception 'authentication_required';
  end if;

  select * into v_m
  from public.cup_vision_matches
  where id = p_match_id
  for update;

  if v_m.id is null then
    raise exception 'match_not_found';
  end if;
  if v_uid <> v_m.player_a and v_uid <> v_m.player_b then
    raise exception 'not_match_participant';
  end if;
  if v_m.match_secret is distinct from p_match_secret then
    raise exception 'invalid_match_secret';
  end if;

  v_is_a := (v_uid = v_m.player_a);

  -- 二重登録防止：すでに相手側または切断処理で確定済みの場合は再計算せず確定済み結果を返す
  if v_m.status in ('completed', 'forfeited') then
    select * into v_my_prof from public.cup_vision_profiles where user_id = v_uid;
    return jsonb_build_object(
      'settled', true,
      'already_settled', true,
      'status', v_m.status,
      'winner_id',v_m.winner_id,
      'rating_before', case when v_is_a then v_m.rating_a_before else v_m.rating_b_before end,
      'rating_after', case when v_is_a then v_m.rating_a_after else v_m.rating_b_after end,
      'delta', case when v_is_a then v_m.delta_a else v_m.delta_b end,
      'profile', jsonb_build_object(
        'user_id', v_my_prof.user_id,
        'display_name', v_my_prof.display_name,
        'rating', v_my_prof.rating,
        'wins', v_my_prof.wins,
        'losses', v_my_prof.losses,
        'draws', v_my_prof.draws,
        'current_streak', v_my_prof.current_streak,
        'best_streak', v_my_prof.best_streak
      )
    );
  end if;

  if v_m.status <> 'active' then
    return jsonb_build_object('settled',false,'reason','expired');
  end if;

  if v_m.seen_a is null or v_m.created_at <= now()-interval '12 minutes' then
    return jsonb_build_object('settled',false,'reason','expired');
  end if;
  if p_my_score is null or p_opp_score is null or p_opponent_disconnected is null
     or least(p_my_score,p_opp_score)<0 or greatest(p_my_score,p_opp_score)>2*v_max_guess+200
     or p_my_score%10<>0 or p_opp_score%10<>0 then raise exception 'invalid_score_bounds'; end if;
  if not p_opponent_disconnected and
     (p_my_score+p_opp_score not between 400 and 4*v_max_guess or now()-v_m.created_at < interval '6 seconds')
     then raise exception 'invalid_final_result'; end if;

  -- 各人は当て役2回・混ぜ役2回。当て役は100～800点、混ぜ役は100点。
  if not p_opponent_disconnected and not exists (
    select 1 from generate_series(0,2) as mine(wins)
    cross join generate_series(0,2) as opponent(wins)
    where p_my_score - (2-opponent.wins)*100 between mine.wins*100 and mine.wins*v_max_guess
      and p_opp_score - (2-mine.wins)*100 between opponent.wins*100 and opponent.wins*v_max_guess
  ) then raise exception 'invalid_final_score'; end if;

  if v_is_a then
    v_score_a := p_my_score;
    v_score_b := p_opp_score;
  else
    v_score_a := p_opp_score;
    v_score_b := p_my_score;
  end if;

  if p_opponent_disconnected then
    return jsonb_build_object('settled',false,'reason','unconfirmed');
  else
    update public.cup_vision_matches set
      report_a_score_a=case when v_is_a then coalesce(report_a_score_a,v_score_a) else report_a_score_a end,
      report_a_score_b=case when v_is_a then coalesce(report_a_score_b,v_score_b) else report_a_score_b end,
      report_b_score_a=case when not v_is_a then coalesce(report_b_score_a,v_score_a) else report_b_score_a end,
      report_b_score_b=case when not v_is_a then coalesce(report_b_score_b,v_score_b) else report_b_score_b end
      where id=p_match_id returning * into v_m;
    if v_m.report_a_score_a is null or v_m.report_b_score_a is null then
      return jsonb_build_object('settled',false,'reason','waiting');
    end if;
    if (v_m.report_a_score_a,v_m.report_a_score_b) <> (v_m.report_b_score_a,v_m.report_b_score_b) then
      return jsonb_build_object('settled',false,'reason','disputed');
    end if;
    v_score_a := v_m.report_a_score_a;
    v_score_b := v_m.report_a_score_b;
    if v_score_a > v_score_b then
      v_actual_a := 1.0; v_actual_b := 0.0; v_winner := v_m.player_a;
    elsif v_score_a < v_score_b then
      v_actual_a := 0.0; v_actual_b := 1.0; v_winner := v_m.player_b;
    else
      v_actual_a := 0.5; v_actual_b := 0.5; v_winner := null;
    end if;
  end if;

  -- 同じプロフィールを使う新しい試合と競合しても古い値を上書きしない。
  perform user_id from public.cup_vision_profiles
    where user_id in (v_m.player_a,v_m.player_b) order by user_id for update;
  if exists(select 1 from public.cup_vision_profiles
    where user_id in (v_m.player_a,v_m.player_b) and active_match_id is distinct from p_match_id) then
    return jsonb_build_object('settled',false,'reason','expired');
  end if;

  v_delta_a := public.cv_match_delta(v_m.rating_a_before, v_m.rating_b_before, v_actual_a,
    abs(v_score_a-v_score_b));
  v_delta_b := -v_delta_a;
  v_after_a := v_m.rating_a_before + v_delta_a;
  v_after_b := v_m.rating_b_before + v_delta_b;

  update public.cup_vision_matches
     set status = 'completed', recovery_a = null, recovery_b = null,
         rating_a_after = v_after_a,
         rating_b_after = v_after_b,
         delta_a = v_delta_a,
         delta_b = v_delta_b,
         score_a = v_score_a,
         score_b = v_score_b,
         report_a_score_a = case when v_is_a then v_score_a else report_a_score_a end,
         report_a_score_b = case when v_is_a then v_score_b else report_a_score_b end,
         report_b_score_a = case when not v_is_a then v_score_a else report_b_score_a end,
         report_b_score_b = case when not v_is_a then v_score_b else report_b_score_b end,
         winner_id = v_winner,
         forfeit_loser_id = null,
         completed_at = now()
   where id = p_match_id;

  -- Player A のレート・戦績・連勝を更新
  update public.cup_vision_profiles
     set rating = v_after_a,
         wins = wins + case when v_actual_a = 1.0 then 1 else 0 end,
         losses = losses + case when v_actual_a = 0.0 then 1 else 0 end,
         draws = draws + case when v_actual_a = 0.5 then 1 else 0 end,
         current_streak = case when v_actual_a = 1.0 then current_streak + 1 else 0 end,
         best_streak = case when v_actual_a = 1.0 then greatest(best_streak, current_streak + 1) else best_streak end,
         active_match_id = case when active_match_id = p_match_id then null else active_match_id end,
         updated_at = now()
   where user_id = v_m.player_a;

  -- Player B のレート・戦績・連勝を更新
  update public.cup_vision_profiles
     set rating = v_after_b,
         wins = wins + case when v_actual_b = 1.0 then 1 else 0 end,
         losses = losses + case when v_actual_b = 0.0 then 1 else 0 end,
         draws = draws + case when v_actual_b = 0.5 then 1 else 0 end,
         current_streak = case when v_actual_b = 1.0 then current_streak + 1 else 0 end,
         best_streak = case when v_actual_b = 1.0 then greatest(best_streak, current_streak + 1) else best_streak end,
         active_match_id = case when active_match_id = p_match_id then null else active_match_id end,
         updated_at = now()
   where user_id = v_m.player_b;

  select * into v_my_prof from public.cup_vision_profiles where user_id = v_uid;

  return jsonb_build_object(
    'settled', true,
    'already_settled', false,
    'status', 'completed',
    'winner_id',v_winner,
    'rating_before', case when v_is_a then v_m.rating_a_before else v_m.rating_b_before end,
    'rating_after', case when v_is_a then v_after_a else v_after_b end,
    'delta', case when v_is_a then v_delta_a else v_delta_b end,
    'profile', jsonb_build_object(
      'user_id', v_my_prof.user_id,
      'display_name', v_my_prof.display_name,
      'rating', v_my_prof.rating,
      'wins', v_my_prof.wins,
      'losses', v_my_prof.losses,
      'draws', v_my_prof.draws,
      'current_streak', v_my_prof.current_streak,
      'best_streak', v_my_prof.best_streak
    )
  );
end;
$$;

-- Store only mutually confirmed cumulative scores for an interrupted match.
alter table public.cup_vision_matches alter column score_a set default 0,
  alter column score_b set default 0,
  add column if not exists confirmed_round integer not null default 0;
create table if not exists public.cv_round_receipts (
  match_id uuid references public.cup_vision_matches on delete cascade,
  round_no integer not null, side_a boolean not null, points_a integer not null,
  points_b integer not null, primary key(match_id,round_no,side_a)
);
alter table public.cv_round_receipts enable row level security;
revoke all on public.cv_round_receipts from public,anon,authenticated;
create or replace function public.cv_round_score(p_match uuid,p_round integer,p_mine integer,p_theirs integer)
returns void language plpgsql security definer set search_path=pg_catalog as $$
declare m public.cup_vision_matches%rowtype; a boolean; pa integer; pb integer;
begin
  select * into m from public.cup_vision_matches where id=p_match for update;
  if m.id is null or auth.uid() is null or auth.uid() not in (m.player_a,m.player_b)
    then raise exception 'unauthorized'; end if;
  if m.status<>'active' or p_round<=m.confirmed_round then return; end if;
  if p_round not between 1 and 4 or least(p_mine,p_theirs)<0 or greatest(p_mine,p_theirs)>1800
    then raise exception 'invalid_score'; end if;
  a:=m.player_a=auth.uid();
  pa:=case when a then p_mine else p_theirs end;
  pb:=case when a then p_theirs else p_mine end;
  insert into public.cv_round_receipts values(p_match,p_round,a,pa,pb) on conflict do nothing;
  if (select count(*) from public.cv_round_receipts where match_id=p_match and round_no=p_round
    and points_a=pa and points_b=pb)=2 then
    update public.cup_vision_matches set score_a=pa,score_b=pb,confirmed_round=p_round where id=p_match;
  end if;
end;
$$;
revoke all on function public.cv_round_score(uuid,integer,integer,integer) from public,anon;
grant execute on function public.cv_round_score(uuid,integer,integer,integer) to authenticated;

create extension if not exists pg_cron;
select cron.schedule('cv-expire-connections','5 seconds','select public.cv_expire_connections()');
commit;
