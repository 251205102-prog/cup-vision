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

-- ----------------------------------------------------------------------------
-- 8. 途中退出・タブ閉鎖時の自己敗北確定 RPC（切断による敗北回避対策）
-- ----------------------------------------------------------------------------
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

select cron.schedule('cv-expire-connections','5 seconds','select public.cv_expire_connections()');
commit;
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

-- Apply after supabase_daily.sql. One private row per participating user.
begin;
create table if not exists public.cv_tower (
  player uuid primary key references auth.users(id) on delete cascade,
  run uuid, question bigint not null default 1,
  stage bigint not null default 1, lives integer not null default 3,
  streak bigint not null default 0, total_ms bigint not null default 0,
  plan jsonb, solution integer, ready_at timestamptz, last_result jsonb,
  best_stage bigint not null default 0, best_lives integer not null default 0,
  best_ms bigint not null default 0, best_streak bigint not null default 0,
  unlocked text[] not null default array['DEFAULT'], equipped text not null default 'DEFAULT'
);
alter table public.cv_tower enable row level security;
revoke all on public.cv_tower from public,anon,authenticated;
create index if not exists cv_tower_ranking on public.cv_tower(best_stage desc,best_lives desc,best_ms);

-- The catalog is independent of the renderer. Only a server result can grant a skin.
create or replace function public.cv_tower_catalog()
returns table(skin text, clear_stage integer) language sql immutable set search_path=pg_catalog as $$
  values ('DEFAULT',0),('CARBON',5),('FROST',10),('GOLD',15),('NEON',20),('PRISM',30)
$$;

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
    'best',coalesce(s.best_stage,0),'record',coalesce(s.best_streak,0),
    'skins',(select jsonb_agg(jsonb_build_object('id',skin,'goal',clear_stage,
      'owned',skin=any(coalesce(s.unlocked,array['DEFAULT']))) order by clear_stage)
      from public.cv_tower_catalog()));
end;
$$;

create or replace function public.cv_tower_board()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  with board as (
    select rank() over(order by t.best_stage desc,t.best_lives desc,t.best_ms) place,
      t.player=auth.uid() me, coalesce(p.display_name,'チャレンジャー') as name,
      t.best_stage stage,t.best_lives lives,t.best_ms ms,t.best_streak streak
    from public.cv_tower t left join public.cup_vision_profiles p on p.user_id=t.player
    where t.best_stage>0
  )
  select jsonb_build_object('mine',(select place from board where me),
    'participants',(select count(*) from board),
    'scores',coalesce((select jsonb_agg(to_jsonb(b) order by place,name)
      from (select * from board where place<=100 or me) b),'[]'::jsonb))
$$;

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
  path jsonb := '[]';
  elapsed bigint;
  correct boolean;
  reward text;
  better boolean;
begin
  if u is null or p_run is null or p_question is null then raise exception 'invalid_user_or_run'; end if;
  if p_action='start' and p_question=1 then
    insert into public.cv_tower as t(player,run) values(u,p_run)
    on conflict(player) do update set run=p_run,question=1,stage=1,lives=3,streak=0,total_ms=0,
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
    better := (s.stage,s.lives,-s.total_ms) > (s.best_stage,s.best_lives,-s.best_ms);
    if better then
      s.best_stage := s.stage;
      s.best_lives := s.lives;
      s.best_ms := s.total_ms;
    end if;
    s.best_streak := greatest(s.best_streak,s.streak);
    s.last_result := jsonb_build_object('correct',correct,'solution',s.solution,
      'timeout',elapsed>3000 or p_pick=-1,'stage',s.stage,'lives',s.lives,'reward',reward,
      'streak',s.streak,'best',s.best_stage,'record',s.best_streak,'ms',s.total_ms);
    update public.cv_tower set question=s.question+1,stage=s.stage,lives=s.lives,streak=s.streak,
      total_ms=s.total_ms,plan=null,solution=null,ready_at=null,last_result=s.last_result,
      best_stage=s.best_stage,best_lives=s.best_lives,best_ms=s.best_ms,best_streak=s.best_streak,
      unlocked=s.unlocked where player=u;
    return s.last_result;
  end if;
  if p_action is distinct from 'open' and (p_action is distinct from 'start' or p_question<>1) then
    raise exception 'invalid_action';
  end if;
  if s.plan is null then
    boss := s.stage%5=0;
    n := case when s.stage<=10 then 3 when s.stage<=20 then 4 else 5 end;
    steps := least(16,4+s.stage/3+case when boss then 2 else 0 end);
    duration := 830-least(360,(s.stage-1)*15)-least(75,greatest(0,s.stage-25)*3);
    origin_slot := floor(random()*n);
    s.solution := origin_slot;
    for i in 1..steps loop
      -- Bosses use a three-cup sweep. Later stages also weave two pairs.
      if (boss and i in (2,steps)) or (s.stage>=16 and random()<least(.32,s.stage*.008)) then
        kind := 'rotate';
        a := floor(random()*(n-2));
        b := a+2;
        if random()<.5 then a:=b; b:=a-2; end if;
        if s.solution=a then s.solution:=b;
        elsif s.solution between least(a,b) and greatest(a,b) then
          s.solution:=s.solution+sign(a-b)::integer;
        end if;
      elsif s.stage>=16 and (i=4 or random()<least(.3,s.stage*.006)) then
        kind := 'double';
        a:=0; b:=1;
        s.solution := case s.solution when 0 then 1 when 1 then 0
          when n-2 then n-1 when n-1 then n-2 else s.solution end;
      else
        kind := case when s.stage>=6 and (i=3 or (i>3 and random()<.12)) then 'feint' else 'swap' end;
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
      best_stage=greatest(best_stage,1),best_lives=case when best_stage<=1 then 3 else best_lives end
      where player=u;
  end if;
  return s.plan;
end;
$$;

revoke all on function public.cv_tower_catalog(),public.cv_collection(text),public.cv_tower_board(),
  public.cv_tower_play(uuid,bigint,text,integer) from public,anon,authenticated;
grant execute on function public.cv_collection(text),public.cv_tower_board(),
  public.cv_tower_play(uuid,bigint,text,integer) to authenticated;
commit;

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

-- Apply after supabase_balance_skins.sql. Keep both existing divisions intact.
begin;
alter table public.cv_tower
  add column if not exists iris_run boolean not null default false,
  add column if not exists iris_stage bigint not null default 0,
  add column if not exists iris_lives integer not null default 0,
  add column if not exists iris_ms bigint not null default 0,
  add column if not exists iris_streak bigint not null default 0;
create index if not exists cv_tower_iris_rank on public.cv_tower(iris_stage desc,iris_lives desc,iris_ms)
  where iris_stage>0;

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
    'best',greatest(s.best_stage,s.season_stage,s.iris_stage,0),'record',greatest(s.best_streak,s.season_streak,s.iris_streak,0),
    'skins',(select jsonb_agg(jsonb_build_object('id',skin,'goal',clear_stage,
      'owned',skin=any(coalesce(s.unlocked,array['DEFAULT']))) order by clear_stage)
      from public.cv_tower_catalog()));
end;
$$;

create or replace function public.cv_tower_iris_board()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  with board as (
    select rank() over(order by t.iris_stage desc,t.iris_lives desc,t.iris_ms) place,
      t.player=auth.uid() me, coalesce(p.display_name,'チャレンジャー') as name,
      t.iris_stage stage,t.iris_lives lives,t.iris_ms ms,t.iris_streak streak
    from public.cv_tower t left join public.cup_vision_profiles p on p.user_id=t.player
    where t.iris_stage>0
  )
  select jsonb_build_object('mine',(select place from board where me),
    'participants',(select count(*) from board),
    'scores',coalesce((select jsonb_agg(to_jsonb(b) order by place,name)
      from (select * from board where place<=100 or me) b),'[]'::jsonb))
$$;

revoke all on function public.cv_tower_iris_board() from public,anon;
grant execute on function public.cv_tower_iris_board() to authenticated;

-- Only the first request for a new run selects the division. Cached clients
-- using 'start' still see the previous hazard and play on the previous board.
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
  if p_action in ('start','start_iris') and p_question=1 then
    insert into public.cv_tower as t(player,run,current_run,iris_run) values(u,p_run,true,p_action='start_iris')
    on conflict(player) do update set current_run=true,iris_run=excluded.iris_run,run=p_run,question=1,stage=1,lives=3,streak=0,total_ms=0,
      plan=null,solution=null,ready_at=null,last_result=null
    where t.run is distinct from p_run;
  end if;
  select * into s from public.cv_tower where player=u and run=p_run for update;
  if not found then raise exception 'invalid_run'; end if;
  if p_action in ('start','start_iris') and s.iris_run<>(p_action='start_iris') then
    raise exception 'invalid_division';
  end if;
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
    if s.iris_run then
      better := (s.stage,s.lives,-s.total_ms) > (s.iris_stage,s.iris_lives,-s.iris_ms);
      if better then
        s.iris_stage:=s.stage;
        s.iris_lives:=s.lives;
        s.iris_ms:=s.total_ms;
      end if;
      s.iris_streak:=greatest(s.iris_streak,s.streak);
    elsif s.current_run then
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
      'streak',s.streak,'best',greatest(s.best_stage,s.season_stage,s.iris_stage),
      'record',greatest(s.best_streak,s.season_streak,s.iris_streak),'ms',s.total_ms);
    update public.cv_tower set question=s.question+1,stage=s.stage,lives=s.lives,streak=s.streak,
      total_ms=s.total_ms,plan=null,solution=null,ready_at=null,last_result=s.last_result,
      best_stage=s.best_stage,best_lives=s.best_lives,best_ms=s.best_ms,best_streak=s.best_streak,
      season_stage=s.season_stage,season_lives=s.season_lives,season_ms=s.season_ms,season_streak=s.season_streak,
      iris_stage=s.iris_stage,iris_lives=s.iris_lives,iris_ms=s.iris_ms,iris_streak=s.iris_streak,
      unlocked=s.unlocked where player=u;
    return s.last_result;
  end if;
  if p_action is null or (p_action<>'open' and (p_action not in ('start','start_iris') or p_question<>1)) then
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
      'boss',boss,'hazard',case when s.stage>15 and s.iris_run then 'iris'
        when s.stage>15 then 'blackout' when s.stage>10 then 'image' else '' end,
      'extraImage',s.stage>20);
    update public.cv_tower set plan=s.plan,solution=s.solution,
      ready_at=clock_timestamp()+(1300+steps*duration)*interval '1 millisecond',
      iris_stage=case when iris_run then greatest(iris_stage,1) else iris_stage end,
      iris_lives=case when iris_run and iris_stage<=1 then 3 else iris_lives end,
      season_stage=case when current_run and not iris_run then greatest(season_stage,1) else season_stage end,
      season_lives=case when current_run and not iris_run and season_stage<=1 then 3 else season_lives end
      where player=u;
  end if;
  return s.plan;
end;
$$;
commit;

-- Apply after supabase_tower_iris.sql. Keep all existing divisions intact.
begin;
alter table public.cv_tower
  add column if not exists tunnel_run boolean not null default false,
  add column if not exists tunnel_stage bigint not null default 0,
  add column if not exists tunnel_lives integer not null default 0,
  add column if not exists tunnel_ms bigint not null default 0,
  add column if not exists tunnel_streak bigint not null default 0;
create index if not exists cv_tower_tunnel_rank on public.cv_tower(tunnel_stage desc,tunnel_lives desc,tunnel_ms)
  where tunnel_stage>0;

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
    'best',greatest(s.best_stage,s.season_stage,s.iris_stage,s.tunnel_stage,0),'record',greatest(s.best_streak,s.season_streak,s.iris_streak,s.tunnel_streak,0),
    'skins',(select jsonb_agg(jsonb_build_object('id',skin,'goal',clear_stage,
      'owned',skin=any(coalesce(s.unlocked,array['DEFAULT']))) order by clear_stage)
      from public.cv_tower_catalog()));
end;
$$;

create or replace function public.cv_tower_tunnel_board()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  with board as (
    select rank() over(order by t.tunnel_stage desc,t.tunnel_lives desc,t.tunnel_ms) place,
      t.player=auth.uid() me, coalesce(p.display_name,'チャレンジャー') as name,
      t.tunnel_stage stage,t.tunnel_lives lives,t.tunnel_ms ms,t.tunnel_streak streak
    from public.cv_tower t left join public.cup_vision_profiles p on p.user_id=t.player
    where t.tunnel_stage>0
  )
  select jsonb_build_object('mine',(select place from board where me),
    'participants',(select count(*) from board),
    'scores',coalesce((select jsonb_agg(to_jsonb(b) order by place,name)
      from (select * from board where place<=100 or me) b),'[]'::jsonb))
$$;

revoke all on function public.cv_tower_tunnel_board() from public,anon;
grant execute on function public.cv_tower_tunnel_board() to authenticated;

-- Only the first request for a new run selects the division. Cached clients
-- using 'start' or 'start_iris' keep their own rules and leaderboards.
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
  if p_action in ('start','start_iris','start_tunnel') and p_question=1 then
    insert into public.cv_tower as t(player,run,current_run,iris_run,tunnel_run)
    values(u,p_run,true,p_action='start_iris',p_action='start_tunnel')
    on conflict(player) do update set current_run=true,iris_run=excluded.iris_run,
      tunnel_run=excluded.tunnel_run,run=p_run,question=1,stage=1,lives=3,streak=0,total_ms=0,
      plan=null,solution=null,ready_at=null,last_result=null
    where t.run is distinct from p_run;
  end if;
  select * into s from public.cv_tower where player=u and run=p_run for update;
  if not found then raise exception 'invalid_run'; end if;
  if p_action in ('start','start_iris','start_tunnel') and
    (s.iris_run<>(p_action='start_iris') or s.tunnel_run<>(p_action='start_tunnel')) then
    raise exception 'invalid_division';
  end if;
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
    if s.tunnel_run then
      better := (s.stage,s.lives,-s.total_ms) > (s.tunnel_stage,s.tunnel_lives,-s.tunnel_ms);
      if better then
        s.tunnel_stage:=s.stage;
        s.tunnel_lives:=s.lives;
        s.tunnel_ms:=s.total_ms;
      end if;
      s.tunnel_streak:=greatest(s.tunnel_streak,s.streak);
    elsif s.iris_run then
      better := (s.stage,s.lives,-s.total_ms) > (s.iris_stage,s.iris_lives,-s.iris_ms);
      if better then
        s.iris_stage:=s.stage;
        s.iris_lives:=s.lives;
        s.iris_ms:=s.total_ms;
      end if;
      s.iris_streak:=greatest(s.iris_streak,s.streak);
    elsif s.current_run then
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
      'streak',s.streak,'best',greatest(s.best_stage,s.season_stage,s.iris_stage,s.tunnel_stage),
      'record',greatest(s.best_streak,s.season_streak,s.iris_streak,s.tunnel_streak),'ms',s.total_ms);
    update public.cv_tower set question=s.question+1,stage=s.stage,lives=s.lives,streak=s.streak,
      total_ms=s.total_ms,plan=null,solution=null,ready_at=null,last_result=s.last_result,
      best_stage=s.best_stage,best_lives=s.best_lives,best_ms=s.best_ms,best_streak=s.best_streak,
      season_stage=s.season_stage,season_lives=s.season_lives,season_ms=s.season_ms,season_streak=s.season_streak,
      iris_stage=s.iris_stage,iris_lives=s.iris_lives,iris_ms=s.iris_ms,iris_streak=s.iris_streak,
      tunnel_stage=s.tunnel_stage,tunnel_lives=s.tunnel_lives,tunnel_ms=s.tunnel_ms,tunnel_streak=s.tunnel_streak,
      unlocked=s.unlocked where player=u;
    return s.last_result;
  end if;
  if p_action is null or (p_action<>'open' and (p_action not in ('start','start_iris','start_tunnel') or p_question<>1)) then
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
      'boss',boss,'hazard',case when s.stage>15 and s.tunnel_run then 'tunnel'
        when s.stage>15 and s.iris_run then 'iris'
        when s.stage>15 then 'blackout' when s.stage>10 then 'image' else '' end,
      'extraImage',s.stage>20);
    update public.cv_tower set plan=s.plan,solution=s.solution,
      ready_at=clock_timestamp()+(1300+steps*duration)*interval '1 millisecond',
      tunnel_stage=case when tunnel_run then greatest(tunnel_stage,1) else tunnel_stage end,
      tunnel_lives=case when tunnel_run and tunnel_stage<=1 then 3 else tunnel_lives end,
      iris_stage=case when iris_run then greatest(iris_stage,1) else iris_stage end,
      iris_lives=case when iris_run and iris_stage<=1 then 3 else iris_lives end,
      season_stage=case when current_run and not iris_run and not tunnel_run then greatest(season_stage,1) else season_stage end,
      season_lives=case when current_run and not iris_run and not tunnel_run and season_stage<=1 then 3 else season_lives end
      where player=u;
  end if;
  return s.plan;
end;
$$;
commit;

-- Apply after supabase_tunnel.sql. Keep all existing divisions intact.
begin;
alter table public.cv_tower
  add column if not exists v5_run boolean not null default false,
  add column if not exists v5_stage bigint not null default 0,
  add column if not exists v5_lives integer not null default 0,
  add column if not exists v5_ms bigint not null default 0,
  add column if not exists v5_streak bigint not null default 0;
create index if not exists cv_tower_v5_rank on public.cv_tower(v5_stage desc,v5_lives desc,v5_ms)
  where v5_stage>0;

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
    'best',greatest(s.best_stage,s.season_stage,s.iris_stage,s.tunnel_stage,s.v5_stage,0),'record',greatest(s.best_streak,s.season_streak,s.iris_streak,s.tunnel_streak,s.v5_streak,0),
    'skins',(select jsonb_agg(jsonb_build_object('id',skin,'goal',clear_stage,
      'owned',skin=any(coalesce(s.unlocked,array['DEFAULT']))) order by clear_stage)
      from public.cv_tower_catalog()));
end;
$$;

create or replace function public.cv_tower_v5_board()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  with board as (
    select rank() over(order by t.v5_stage desc,t.v5_lives desc,t.v5_ms) place,
      t.player=auth.uid() me, coalesce(p.display_name,'チャレンジャー') as name,
      t.v5_stage stage,t.v5_lives lives,t.v5_ms ms,t.v5_streak streak
    from public.cv_tower t left join public.cup_vision_profiles p on p.user_id=t.player
    where t.v5_stage>0
  )
  select jsonb_build_object('mine',(select place from board where me),
    'participants',(select count(*) from board),
    'scores',coalesce((select jsonb_agg(to_jsonb(b) order by place,name)
      from (select * from board where place<=100 or me) b),'[]'::jsonb))
$$;

revoke all on function public.cv_tower_v5_board() from public,anon;
grant execute on function public.cv_tower_v5_board() to authenticated;

-- Only the first request for a new run selects the division. Cached clients
-- using earlier start actions keep their own rules and leaderboards.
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
  pair_early integer;
  pair_late integer;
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
  if p_action in ('start','start_iris','start_tunnel','start_v5') and p_question=1 then
    insert into public.cv_tower as t(player,run,current_run,iris_run,tunnel_run,v5_run)
    values(u,p_run,true,p_action='start_iris',p_action='start_tunnel',p_action='start_v5')
    on conflict(player) do update set current_run=true,iris_run=excluded.iris_run,
      v5_run=excluded.v5_run,tunnel_run=excluded.tunnel_run,run=p_run,question=1,stage=1,lives=3,streak=0,total_ms=0,
      plan=null,solution=null,ready_at=null,last_result=null
    where t.run is distinct from p_run;
  end if;
  select * into s from public.cv_tower where player=u and run=p_run for update;
  if not found then raise exception 'invalid_run'; end if;
  if p_action in ('start','start_iris','start_tunnel','start_v5') and
    (s.iris_run<>(p_action='start_iris') or s.v5_run<>(p_action='start_v5') or s.tunnel_run<>(p_action='start_tunnel')) then
    raise exception 'invalid_division';
  end if;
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
    if s.v5_run then
      better := (s.stage,s.lives,-s.total_ms) > (s.v5_stage,s.v5_lives,-s.v5_ms);
      if better then
        s.v5_stage:=s.stage;
        s.v5_lives:=s.lives;
        s.v5_ms:=s.total_ms;
      end if;
      s.v5_streak:=greatest(s.v5_streak,s.streak);
    elsif s.tunnel_run then
      better := (s.stage,s.lives,-s.total_ms) > (s.tunnel_stage,s.tunnel_lives,-s.tunnel_ms);
      if better then
        s.tunnel_stage:=s.stage;
        s.tunnel_lives:=s.lives;
        s.tunnel_ms:=s.total_ms;
      end if;
      s.tunnel_streak:=greatest(s.tunnel_streak,s.streak);
    elsif s.iris_run then
      better := (s.stage,s.lives,-s.total_ms) > (s.iris_stage,s.iris_lives,-s.iris_ms);
      if better then
        s.iris_stage:=s.stage;
        s.iris_lives:=s.lives;
        s.iris_ms:=s.total_ms;
      end if;
      s.iris_streak:=greatest(s.iris_streak,s.streak);
    elsif s.current_run then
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
      'streak',s.streak,'best',greatest(s.best_stage,s.season_stage,s.iris_stage,s.tunnel_stage,s.v5_stage),
      'record',greatest(s.best_streak,s.season_streak,s.iris_streak,s.tunnel_streak,s.v5_streak),'ms',s.total_ms);
    update public.cv_tower set question=s.question+1,stage=s.stage,lives=s.lives,streak=s.streak,
      total_ms=s.total_ms,plan=null,solution=null,ready_at=null,last_result=s.last_result,
      best_stage=s.best_stage,best_lives=s.best_lives,best_ms=s.best_ms,best_streak=s.best_streak,
      season_stage=s.season_stage,season_lives=s.season_lives,season_ms=s.season_ms,season_streak=s.season_streak,
      iris_stage=s.iris_stage,iris_lives=s.iris_lives,iris_ms=s.iris_ms,iris_streak=s.iris_streak,
      tunnel_stage=s.tunnel_stage,tunnel_lives=s.tunnel_lives,tunnel_ms=s.tunnel_ms,tunnel_streak=s.tunnel_streak,
      v5_stage=s.v5_stage,v5_lives=s.v5_lives,v5_ms=s.v5_ms,v5_streak=s.v5_streak,
      unlocked=s.unlocked where player=u;
    return s.last_result;
  end if;
  if p_action is null or (p_action<>'open' and (p_action not in ('start','start_iris','start_tunnel','start_v5') or p_question<>1)) then
    raise exception 'invalid_action';
  end if;
  if s.plan is null then
    boss := s.stage%5=0;
    if s.v5_run then
      -- Reserve two paired moves without fixing their exact timing.
      pair_early:=case when random()<.5 then 4 else 6 end;
      pair_late:=case when random()<.5 then 8 else 10 end;
      -- Bounded tiers. Late floors add pressure through group moves and pacing.
      n := case when s.stage<=7 then 3 when s.stage<=15 then 4 else 5 end;
      steps := case when s.stage<=5 then 4+s.stage/2
        when s.stage<=10 then 8+(s.stage-6)
        when s.stage<=15 then 14+(s.stage-11)/2
        when s.stage<=20 then 17+(s.stage-16)/2
        when s.stage<=30 then 20+(s.stage-21)/3
        else least(26,24+(s.stage-31)/5) end + case when boss then
          case when s.stage=5 then 2 when s.stage=10 then 3 else 4 end else 0 end;
      duration := case when s.stage<=5 then 845-s.stage*27
        when s.stage<=10 then 650-(s.stage-6)*30
        when s.stage<=15 then 482-(s.stage-11)*13
        when s.stage<=20 then 414-(s.stage-16)*8
        when s.stage<=30 then 380-(s.stage-21)*3
        else greatest(340,350-(s.stage-31)) end;
      if boss then duration:=greatest(335,duration-48); end if;
    elsif not s.current_run or s.stage<=3 then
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
      if s.v5_run then
        -- Routes within each group span at most two slots. The other pair
        -- remains in its own lane, occasionally reversing partway through.
        feint := s.stage>=6 and i>1 and i<steps and
          (i=3 or (s.stage>=11 and i=7) or (i>7 and i%3=0 and random()<.55));
        if n=5 and i<>pair_late and not feint and (i=5 or (boss and i=steps)
           or (i>7 and random()<least(.46,.16+(s.stage-16)*.015))) then
          kind:='cascade';
          a:=case when random()<.5 then 0 else 2 end;
          b:=a+2;
          if random()<.5 then a:=b; b:=a-2; end if;
        elsif n>=4 and (i in (pair_early,pair_late) or (feint and s.stage>=11 and random()<.66)
            or (i>4 and random()<.35)) then
          kind:=case when feint then 'double_feint' else 'double' end;
          a:=case when random()<.5 then 0 else n-2 end;
          b:=a+1;
        elsif (boss and i in (2,steps)) or (s.stage>=6 and
            (i=2 or (i>3 and not feint and random()<.38))) then
          kind:='rotate';
          a:=floor(random()*(n-2));
          b:=a+2;
          if random()<.5 then a:=b; b:=a-2; end if;
        else
          kind:=case when feint then 'feint' else 'swap' end;
          a:=case when i=1 then origin_slot when random()<.48 then s.solution
            else floor(random()*n)::integer end;
          select k into b from generate_series(0,n-1) k
            where k<>a and abs(k-a)<=2 and least(k,a)*10+greatest(k,a)<>previous_pair
            order by random() limit 1;
        end if;
        if kind in ('rotate','cascade') then
          if s.solution=a then s.solution:=b;
          elsif s.solution between least(a,b) and greatest(a,b) then
            s.solution:=s.solution+sign(a-b)::integer;
          elsif kind='cascade' then
            s.solution:=case s.solution when 0 then 1 when 1 then 0 when 3 then 4 else 3 end;
          end if;
        elsif kind='double' then
          s.solution:=case s.solution when 0 then 1 when 1 then 0
            when n-2 then n-1 when n-1 then n-2 else s.solution end;
        elsif kind='swap' then
          s.solution:=case s.solution when a then b when b then a else s.solution end;
        end if;
        previous_pair:=least(a,b)*10+greatest(a,b);
        path:=path || jsonb_build_array(jsonb_build_array(a,b,feint,kind));
        continue;
      end if;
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
      'pace',case when s.v5_run and s.stage>=16 then case when boss then 22 else 19 end else 14 end,
      'boss',boss,'hazard',case when s.stage>15 and (s.v5_run or s.tunnel_run) then 'tunnel'
        when s.stage>15 and s.iris_run then 'iris'
        when s.stage>15 then 'blackout' when s.stage>10 then 'image' else '' end,
      'extraImage',s.stage>20);
    update public.cv_tower set plan=s.plan,solution=s.solution,
      ready_at=clock_timestamp()+(1300+steps*duration)*interval '1 millisecond',
      v5_stage=case when v5_run then greatest(v5_stage,1) else v5_stage end,
      v5_lives=case when v5_run and v5_stage<=1 then 3 else v5_lives end,
      tunnel_stage=case when tunnel_run then greatest(tunnel_stage,1) else tunnel_stage end,
      tunnel_lives=case when tunnel_run and tunnel_stage<=1 then 3 else tunnel_lives end,
      iris_stage=case when iris_run then greatest(iris_stage,1) else iris_stage end,
      iris_lives=case when iris_run and iris_stage<=1 then 3 else iris_lives end,
      season_stage=case when current_run and not iris_run and not tunnel_run and not v5_run then greatest(season_stage,1) else season_stage end,
      season_lives=case when current_run and not iris_run and not tunnel_run and not v5_run and season_stage<=1 then 3 else season_lives end
      where player=u;
  end if;
  return s.plan;
end;
$$;
commit;
