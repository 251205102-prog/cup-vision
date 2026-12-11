-- 既存環境用。旧版クライアントの対戦終了後に全文を実行。

begin;

alter table public.cup_vision_matches
  add column if not exists grace_a interval not null default interval '15 seconds',
  add column if not exists grace_b interval not null default interval '15 seconds',
  add column if not exists reply_due_a timestamptz,
  add column if not exists reply_due_b timestamptz,
  add column if not exists recovery_a jsonb,
  add column if not exists recovery_b jsonb;

create or replace function public.cv_match_pulse(p_match_id uuid) returns void
language sql security definer set search_path = pg_catalog as $$
  update public.cup_vision_matches set
    grace_a=case when player_a=auth.uid() then grace_a-greatest(interval '0',now()-seen_a-interval '3 seconds') else grace_a end,
    grace_b=case when player_b=auth.uid() then grace_b-greatest(interval '0',now()-seen_b-interval '3 seconds') else grace_b end,
    seen_a=case when player_a=auth.uid() then greatest(now(),seen_a) else seen_a end,
    seen_b=case when player_b=auth.uid() then greatest(now(),seen_b) else seen_b end
  where id=p_match_id and status='active' and auth.uid() in (player_a,player_b)
    and now() < coalesce(case when player_a=auth.uid() then reply_due_a else reply_due_b end,'infinity')
    and now() < case when player_a=auth.uid() then seen_a+grace_a else seen_b+grace_b end + interval '3 seconds'
    and created_at > now()-interval '12 minutes';
$$;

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
      coalesce(reply_due_a,now()+grace_a) else reply_due_a end,
    reply_due_b=case when not is_a then null when p_packet->'request'='true'::jsonb then
      coalesce(reply_due_b,now()+grace_b) else reply_due_b end where id=m.id;
  return jsonb_build_object('status','active','peer',case when is_a then m.recovery_b else m.recovery_a end);
end;
$$;
revoke all on function public.cv_recovery_exchange(uuid,text,jsonb) from public, anon;
grant execute on function public.cv_recovery_exchange(uuid,text,jsonb) to authenticated;

-- A reachable participant learns about a relay request even on a one-way data channel.
create or replace function public.cv_link_heartbeat(p_match_id uuid)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare state text;
begin
  perform public.cv_match_pulse(p_match_id);
  select case when status<>'active' then status
    when (case when player_a=auth.uid() then reply_due_a else reply_due_b end) is not null then 'reply'
    else 'active' end into state
    from public.cup_vision_matches where id=p_match_id and auth.uid() in (player_a,player_b);
  return state;
end;
$$;
revoke all on function public.cv_link_heartbeat(uuid) from public, anon;
grant execute on function public.cv_link_heartbeat(uuid) to authenticated;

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
  v_forfeit_loser uuid := null;
  v_new_status text := 'completed';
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
    if (case when v_is_a then v_m.seen_a else v_m.seen_b end) < now()-interval '3 seconds'
      or (v_m.report_a_score_a is not null and v_m.report_b_score_a is not null)
      or (now() < (case when v_is_a then v_m.seen_b+v_m.grace_b else v_m.seen_a+v_m.grace_a end)+interval '3 seconds'
        and now() < coalesce(case when v_is_a then v_m.reply_due_b else v_m.reply_due_a end,'infinity'))
      then
      return jsonb_build_object('settled',false,'reason','unconfirmed');
    end if;
    v_new_status := 'forfeited';
    if v_is_a then
      v_actual_a := 1.0; v_actual_b := 0.0;
      v_winner := v_m.player_a; v_forfeit_loser := v_m.player_b;
    else
      v_actual_a := 0.0; v_actual_b := 1.0;
      v_winner := v_m.player_b; v_forfeit_loser := v_m.player_a;
    end if;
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

  if v_new_status='forfeited' then
    v_after_a := greatest(100, least(4000, v_m.rating_a_before + case when v_actual_a=1 then 16 else -48 end));
    v_after_b := greatest(100, least(4000, v_m.rating_b_before + case when v_actual_b=1 then 16 else -48 end));
    v_delta_a := v_after_a - v_m.rating_a_before;
    v_delta_b := v_after_b - v_m.rating_b_before;
  else
    v_delta_a := public.cv_match_delta(v_m.rating_a_before, v_m.rating_b_before, v_actual_a,
      abs(v_score_a-v_score_b));
    v_delta_b := -v_delta_a;
    v_after_a := v_m.rating_a_before + v_delta_a;
    v_after_b := v_m.rating_b_before + v_delta_b;
  end if;

  update public.cup_vision_matches
     set status = v_new_status, recovery_a = null, recovery_b = null,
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
         forfeit_loser_id = v_forfeit_loser,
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
    'status', v_new_status,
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

create or replace function public.cv_forfeit_active_match(
  p_match_id uuid,
  p_match_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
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
  if (v_uid <> v_m.player_a and v_uid <> v_m.player_b) or v_m.match_secret is distinct from p_match_secret then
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

commit;
