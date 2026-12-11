-- ============================================================================
-- CUP VISION — オンラインランクマッチ（Eloレート・連勝記録・不正防止）用 Supabase SQL
-- ============================================================================
-- 【設定手順】旧版から更新する場合は試合終了後に適用。進行中の旧形式の試合は失効します。
-- 1. Supabaseダッシュボード左メニュー「Authentication」→「Providers」または「Configuration > Sign In / Providers」を開く
-- 2. 「Allow anonymous sign-ins（匿名ログイン）」を ON にして Save する
-- 3. 左メニュー「SQL Editor」→「New query」を開き、このファイルの内容をすべて貼り付けて「Run」を押す
-- 4. index.html の GAME_SETTINGS.supabaseUrl と supabaseAnonKey に同じプロジェクトの
--    Project URL と Publishable key（または legacy anon key）を設定してください。
-- 5. 更新したHTMLをHTTPSで配信して両端末を再読み込みし、「Supabaseランク同期済」を確認。
--    ランダム対戦後、matches が1件、profiles が両者各1試合分更新されたことを確認してください。
-- ============================================================================
 
begin;

-- ----------------------------------------------------------------------------
-- 1. プレイヤー戦績・レートプロフィールテーブル
-- ----------------------------------------------------------------------------
create table if not exists public.cup_vision_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'チャレンジャー' check (char_length(display_name) between 1 and 24),
  rating integer not null default 1000 check (rating between 100 and 4000),
  wins integer not null default 0 check (wins >= 0),
  losses integer not null default 0 check (losses >= 0),
  draws integer not null default 0 check (draws >= 0),
  current_streak integer not null default 0 check (current_streak >= 0),
  best_streak integer not null default 0 check (best_streak >= 0),
  active_match_id uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_cup_vision_profiles_rating
  on public.cup_vision_profiles (rating desc);

-- ----------------------------------------------------------------------------
-- 2. ランクマッチ試合管理テーブル（二重登録防止・切断敗北処理・不正防止用）
-- ----------------------------------------------------------------------------
create table if not exists public.cup_vision_matches (
  id uuid primary key default gen_random_uuid(),
  player_a uuid not null references public.cup_vision_profiles(user_id) on delete cascade,
  player_b uuid not null references public.cup_vision_profiles(user_id) on delete cascade,
  match_secret text not null check (char_length(match_secret) between 8 and 64),
  status text not null default 'active' check (status in ('active', 'completed', 'forfeited', 'expired')),
  rating_a_before integer not null,
  rating_b_before integer not null,
  rating_a_after integer null,
  rating_b_after integer null,
  delta_a integer null,
  delta_b integer null,
  score_a integer null,
  score_b integer null,
  report_a_score_a integer null,
  report_a_score_b integer null,
  report_b_score_a integer null,
  report_b_score_b integer null,
  winner_id uuid null,
  forfeit_loser_id uuid null,
  created_at timestamptz not null default now(),
  completed_at timestamptz null,
  constraint cup_vision_matches_distinct_players check (player_a <> player_b)
);

create index if not exists idx_cup_vision_matches_players_created
  on public.cup_vision_matches (player_a, player_b, created_at desc);

-- ----------------------------------------------------------------------------
-- 対戦への参加同意。公開プロフィールにはトークンを含めない。
create table if not exists public.cv_rank_tickets (
  user_id uuid primary key references auth.users on delete cascade,
  token uuid not null, issued_at timestamptz not null
);
alter table public.cv_rank_tickets enable row level security;
revoke all on public.cv_rank_tickets from public, anon, authenticated;
alter table public.cup_vision_matches
  add column if not exists seen_a timestamptz,
  add column if not exists seen_b timestamptz;

create or replace function public.cv_issue_ticket() returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare t uuid := gen_random_uuid();
begin
  insert into public.cv_rank_tickets values(auth.uid(),t,now())
  on conflict(user_id) do update set token=excluded.token, issued_at=excluded.issued_at;
  return t;
end;
$$;

-- 3. Row Level Security (RLS) — クライアントからの直接書き換えを完全禁止
-- ----------------------------------------------------------------------------
alter table public.cup_vision_profiles enable row level security;
alter table public.cup_vision_matches enable row level security;

-- クライアントからの直接 INSERT / UPDATE / DELETE 権限を剥奪（SECURITY DEFINER RPC経由のみ許可）
revoke all on public.cup_vision_profiles from public, anon, authenticated;
revoke all on public.cup_vision_matches from public, anon, authenticated;

grant select on public.cup_vision_profiles to anon, authenticated;
grant select on public.cup_vision_matches to authenticated;

drop policy if exists "cup_vision_profiles_select_all" on public.cup_vision_profiles;
create policy "cup_vision_profiles_select_all"
  on public.cup_vision_profiles
  for select
  to anon, authenticated
  using (true);

drop policy if exists "cup_vision_matches_select_own" on public.cup_vision_matches;
create policy "cup_vision_matches_select_own"
  on public.cup_vision_matches
  for select
  to authenticated
  using (auth.uid() = player_a or auth.uid() = player_b);

-- ----------------------------------------------------------------------------
-- 4. Eloレート計算関数 (K = 32、引き分け対応、勝利時最低+1・敗北時最低-1保証)
-- ----------------------------------------------------------------------------
create or replace function public.cv_calc_elo_delta(
  r_self integer,
  r_opp integer,
  actual numeric
)
returns integer
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  expected numeric;
  raw_delta integer;
begin
  expected := 1.0 / (1.0 + power(10.0, (r_opp - r_self)::numeric / 400.0));
  raw_delta := round(32.0 * (actual - expected))::integer;
  if actual = 1.0 and raw_delta < 1 then
    return 1;
  elsif actual = 0.0 and raw_delta > -1 then
    return -1;
  end if;
  return raw_delta;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5. プロフィール初期化・取得 RPC（匿名認証ユーザー専用）
-- ----------------------------------------------------------------------------
create or replace function public.cv_ensure_profile(
  p_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_clean_name text;
  v_prof public.cup_vision_profiles%rowtype;
begin
  if v_uid is null then
    raise exception 'authentication_required';
  end if;

  v_clean_name := nullif(left(btrim(coalesce(p_name, '')), 14), '');

  -- 古い試合に対する更新を先に終え、両参加者の参照を整理する。
  with expired as (
    update public.cup_vision_matches set status='expired', completed_at=now()
    where status='active' and created_at <= now()-interval '12 minutes'
      and v_uid in (player_a,player_b)
    returning id
  )
  update public.cup_vision_profiles set active_match_id=null
    where active_match_id in (select id from expired);

  insert into public.cup_vision_profiles (user_id, display_name)
  values (v_uid, coalesce(v_clean_name, 'チャレンジャー'))
  on conflict (user_id) do update
    set display_name = coalesce(v_clean_name, public.cup_vision_profiles.display_name),
        updated_at = now();

  select * into v_prof
  from public.cup_vision_profiles
  where user_id = v_uid;

  return jsonb_build_object(
    'user_id', v_prof.user_id,
    'display_name', v_prof.display_name,
    'rating', v_prof.rating,
    'wins', v_prof.wins,
    'losses', v_prof.losses,
    'draws', v_prof.draws,
    'current_streak', v_prof.current_streak,
    'best_streak', v_prof.best_streak
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6. ランクマッチ開始登録 RPC（同一ペア談合連戦・自己対戦を防止）
-- ----------------------------------------------------------------------------
drop function if exists public.cv_start_ranked_match(uuid,text);
create or replace function public.cv_start_ranked_match(
  p_opponent_id uuid,
  p_match_secret text,
  p_ticket uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_pa public.cup_vision_profiles%rowtype;
  v_pb public.cup_vision_profiles%rowtype;
  v_recent_pair_count integer;
  v_match_id uuid;
begin
  if v_uid is null then
    raise exception 'authentication_required';
  end if;
  if p_opponent_id is null or v_uid = p_opponent_id then
    return jsonb_build_object('rated', false, 'reason', 'self_match');
  end if;
  if p_match_secret is null or char_length(p_match_secret) < 8 or char_length(p_match_secret) > 64 then
    raise exception 'invalid_match_secret';
  end if;

  -- デッドロック防止のためUUID順でロック取得
  if v_uid < p_opponent_id then
    select * into v_pa from public.cup_vision_profiles where user_id = v_uid for update;
    select * into v_pb from public.cup_vision_profiles where user_id = p_opponent_id for update;
  else
    select * into v_pb from public.cup_vision_profiles where user_id = p_opponent_id for update;
    select * into v_pa from public.cup_vision_profiles where user_id = v_uid for update;
  end if;

  if v_pa.user_id is null or v_pb.user_id is null then
    return jsonb_build_object('rated', false, 'reason', 'profile_not_found');
  end if;

  if exists(select 1 from public.cup_vision_matches
    where id in (v_pa.active_match_id,v_pb.active_match_id) and status='active'
      and created_at > now()-interval '12 minutes' and seen_a is not null) then
    return jsonb_build_object('rated',false,'reason','busy');
  end if;
  -- 談合による不正レート上げ防止：同一ペア間でのレート変動は15分間に最大3試合まで
  select count(*) into v_recent_pair_count
  from public.cup_vision_matches
  where ((player_a = v_uid and player_b = p_opponent_id) or (player_a = p_opponent_id and player_b = v_uid))
    and status in ('completed', 'forfeited')
    and created_at > now() - interval '15 minutes';

  if v_recent_pair_count >= 3 then
    return jsonb_build_object('rated', false, 'reason', 'pair_cooldown');
  end if;

  delete from public.cv_rank_tickets where user_id=p_opponent_id and token=p_ticket
    and issued_at > now()-interval '2 minutes';
  if not found then return jsonb_build_object('rated',false,'reason','ticket_required'); end if;
  insert into public.cup_vision_matches (
    player_a, player_b, match_secret, status, seen_a, seen_b, rating_a_before, rating_b_before
  ) values (
    v_uid, p_opponent_id, p_match_secret, 'active', now(), now(), v_pa.rating, v_pb.rating
  )
  returning id into v_match_id;

  update public.cup_vision_profiles
     set active_match_id = v_match_id,
         updated_at = now()
   where user_id in (v_uid, p_opponent_id);

  return jsonb_build_object(
    'rated', true,
    'match_id', v_match_id,
    'rating_a', v_pa.rating,
    'rating_b', v_pb.rating
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. 試合結果確定 ＆ Eloレート更新 RPC（二重登録防止・相手切断時の不戦勝/敗北処理）
-- ----------------------------------------------------------------------------
-- 得点差400ptまで、従来のElo変動の0.75～1.5倍。最大48。
create or replace function public.cv_match_delta(a integer, b integer, actual numeric, margin integer)
returns integer language sql immutable set search_path = pg_catalog as $$
  with base as (select public.cv_calc_elo_delta(a,b,actual) as delta),
  weighted as (
    select case when margin is null or actual = 0.5 then delta
      else sign(delta)::int * greatest(1, round(abs(delta) *
        (0.75 + 0.75 * least(400, greatest(0, margin)) / 400))::int) end as delta from base
  )
  select greatest(-48,100-a,b-4000,least(48,4000-a,b-100,delta)) from weighted;
$$;

alter table public.cup_vision_matches
  add column if not exists grace_a interval not null default interval '15 seconds',
  add column if not exists grace_b interval not null default interval '15 seconds',
  add column if not exists reply_due_a timestamptz,
  add column if not exists reply_due_b timestamptz,
  add column if not exists recovery_a jsonb,
  add column if not exists recovery_b jsonb;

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

-- ----------------------------------------------------------------------------
-- 8. 途中退出・タブ閉鎖時の自己敗北確定 RPC（切断による敗北回避対策）
-- ----------------------------------------------------------------------------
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

-- 旧版の参加確認のない試合と期限超過分を整理
update public.cup_vision_matches set status='expired',completed_at=now()
where status='active' and (seen_a is null or created_at<=now()-interval '12 minutes');
update public.cup_vision_profiles p set active_match_id=null where active_match_id is not null
and not exists(select 1 from public.cup_vision_matches m where m.id=p.active_match_id and m.status='active');
revoke all on function public.cv_issue_ticket() from public, anon;
grant execute on function public.cv_issue_ticket() to authenticated;
revoke all on function public.cv_match_pulse(uuid) from public, anon;
grant execute on function public.cv_match_pulse(uuid) to authenticated;
revoke all on function public.cv_ensure_profile(text) from public, anon;
grant execute on function public.cv_ensure_profile(text) to authenticated;
revoke all on function public.cv_start_ranked_match(uuid,text,uuid) from public, anon;
grant execute on function public.cv_start_ranked_match(uuid,text,uuid) to authenticated;
revoke all on function public.cv_submit_ranked_result(uuid,text,integer,integer,boolean) from public, anon;
grant execute on function public.cv_submit_ranked_result(uuid,text,integer,integer,boolean) to authenticated;
revoke all on function public.cv_forfeit_active_match(uuid,text) from public, anon;
grant execute on function public.cv_forfeit_active_match(uuid,text) to authenticated;
-- 自分の行だけは100位圏外でも取得可能。非公開列を結果に含めない。
create or replace function public.cv_leaderboard(p_sort text)
returns table ("position" bigint, display_name text, rating integer, wins integer, losses integer,
  draws integer, current_streak integer, best_streak integer, is_me boolean)
language sql stable security definer set search_path = pg_catalog as $$
  with ranked as (
    select row_number() over (order by
      case p_sort when 'wins' then p.wins when 'streak' then p.best_streak else p.rating end desc,
      p.rating desc, p.wins desc, p.best_streak desc, p.user_id) as position,
      p.display_name,p.rating,p.wins,p.losses,p.draws,p.current_streak,p.best_streak,
      p.user_id = (select auth.uid()) as is_me
    from public.cup_vision_profiles p where greatest(p.wins,p.losses,p.draws)>0
  )
  select * from ranked where position <= 100 or is_me order by position;
$$;
revoke all on public.cup_vision_profiles from public, anon, authenticated;
revoke all on function public.cv_leaderboard(text) from public;
grant execute on function public.cv_leaderboard(text) to anon, authenticated;

commit;
