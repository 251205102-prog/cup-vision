-- After #19 requests AND global guard. Same owner. No enrolment or execution at install.
begin;
set local lock_timeout='5s';
set local search_path=pg_catalog,pg_temp;
select pg_advisory_xact_lock(hashtextextended('cv_ops.install',0));
do $$ begin
 if not exists(select from pg_namespace where nspname='cv_ops' and nspowner=current_user::regrole)
   or to_regprocedure('public.cv_data_guard()') is null or to_regclass('cv_test.state') is null
   then raise exception 'verify guard, owner and history boundaries'; end if;
end $$;

create table if not exists cv_ops.erasure_gate(
 singleton boolean primary key default true check(singleton),
 project_ref text, google_verified boolean not null default false, realtime_verified boolean not null default false,
 guard_verified boolean not null default false, recovery_verified boolean not null default false,
 enabled_until timestamptz not null default '-infinity'
);
insert into cv_ops.erasure_gate default values on conflict do nothing;
create table if not exists cv_ops.executors(
 player uuid primary key references cv_ops.admins(player) on delete cascade
);
create table if not exists cv_ops.preservation(
 player uuid primary key references auth.users(id), reason text not null check(reason in ('legal','dispute')),
 expires timestamptz not null check(expires<=now()+interval '30 days')
);
-- Independent of Auth: a lost response after Admin API success must be recoverable.
create table if not exists cv_ops.erasure_jobs(
 id uuid primary key, player uuid unique, executor uuid, reviewer uuid,
 requested_at timestamptz not null, changed_at timestamptz not null default now(),
 state text not null check(state in ('processing','failed','complete')),
 stage text not null check(stage in ('frozen','auth','verified')),
 lease uuid, lease_until timestamptz, result text not null default 'queued',
 check((state='complete' and stage='verified' and player is null) or
       (state<>'complete' and stage<>'verified' and player is not null))
);
-- Pre-upgrade frozen jobs lack an approval snapshot. Require a new review.
alter table cv_ops.erasure_jobs
 add column if not exists proposal_session uuid,
 add column if not exists proposal_proof timestamptz,
 add column if not exists approval_session uuid,
 add column if not exists proof_at timestamptz,
 add column if not exists frozen_at timestamptz not null default clock_timestamp(),
 add column if not exists approved_at timestamptz,
 add column if not exists consent_until timestamptz,
 add column if not exists revision integer not null default 0,
 add column if not exists proposal text check(proposal in ('withdraw','reassign')),
 add column if not exists proposed_by uuid,
 add column if not exists proposed_at timestamptz;
alter table cv_ops.executors add column if not exists enrolled_at timestamptz not null default clock_timestamp();
-- A surviving finish still counts once, at the original mutually confirmed time.
alter table public.cv_friend_finishes add column if not exists retired_finish timestamptz;
alter table cv_ops.erasure_gate enable row level security;
alter table cv_ops.executors enable row level security;
alter table cv_ops.preservation enable row level security;
alter table cv_ops.erasure_jobs enable row level security;
revoke all on cv_ops.erasure_gate,cv_ops.executors,cv_ops.preservation,cv_ops.erasure_jobs from public,anon,authenticated,service_role;
alter table cv_ops.deletion_requests
 add column if not exists consent_at timestamptz,
 add column if not exists reviewer uuid,
 add column if not exists preview jsonb,
 drop constraint if exists deletion_requests_state_check;
alter table cv_ops.deletion_requests add constraint deletion_requests_state_check
 check(state in ('pending','checking','held','ready','cancelled','withdrawn'));

-- Preserve NOT NULL on both game IDs (including SQL NOT IN checks). Only retired,
-- settled sides may lack a profile. Never cascade a profile deletion into matches.
do $$ begin
 if not exists(select from pg_attribute where attrelid='public.cup_vision_matches'::regclass and attname='retired_a' and not attisdropped) then
  alter table public.cup_vision_matches
    drop constraint cup_vision_matches_player_a_fkey, drop constraint cup_vision_matches_player_b_fkey,
    alter column rating_a_before drop not null, alter column rating_b_before drop not null,
    add constraint cv_live_ratings check((retired_a or rating_a_before is not null) and
      (retired_b or rating_b_before is not null)),
    add column retired_a boolean not null default false,
    add column retired_b boolean not null default false,
    add column account_a uuid generated always as (case when not retired_a then player_a end) stored
      references public.cup_vision_profiles(user_id),
    add column account_b uuid generated always as (case when not retired_b then player_b end) stored
      references public.cup_vision_profiles(user_id),
    add constraint cv_live_sides check(not (retired_a and retired_b) and
      (status<>'active' or not (retired_a or retired_b)));
 end if;
end $$;
create index if not exists cv_account_a on public.cup_vision_matches(account_a);
create index if not exists cv_account_b on public.cup_vision_matches(account_b);
create or replace function public.cv_my_history(p_offset integer default 0)
returns table(played_at timestamptz,opponent text,outcome text,my_score integer,their_score integer,
 before_rating integer,after_rating integer,delta integer,finish text)
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select m.completed_at,coalesce(p.display_name,'退会済み'),
    case when m.winner_id is null then 'DRAW' when m.winner_id=auth.uid() then 'WIN' else 'LOSE' end,
    case when m.player_a=auth.uid() then m.score_a else m.score_b end,
    case when m.player_a=auth.uid() then m.score_b else m.score_a end,
    case when m.player_a=auth.uid() then m.rating_a_before else m.rating_b_before end,
    case when m.player_a=auth.uid() then m.rating_a_after else m.rating_b_after end,
    case when m.player_a=auth.uid() then m.delta_a else m.delta_b end,
    case when m.status='completed' then '通常決着' when m.winner_id=auth.uid() then '不戦勝' else '途中退出' end
  from public.cup_vision_matches m left join public.cup_vision_profiles p
    on p.user_id=case when m.player_a=auth.uid() then m.player_b else m.player_a end
  where auth.uid() in (m.player_a,m.player_b) and m.status in ('completed','forfeited')
  and m.completed_at>coalesce((select history_after from cv_test.state where player=auth.uid()),'-infinity'::timestamptz)
  order by m.completed_at desc,m.id desc limit 21 offset greatest(0,p_offset);
$$;
create or replace function public.cv_history_filtered(p_offset integer,p_result text)
returns table(played_at timestamptz,opponent text,outcome text,my_score integer,their_score integer,
 before_rating integer,after_rating integer,delta integer,finish text)
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select m.completed_at,coalesce(p.display_name,'退会済み'),
    case when m.winner_id is null then 'DRAW' when m.winner_id=auth.uid() then 'WIN' else 'LOSE' end,
    case when m.player_a=auth.uid() then m.score_a else m.score_b end,
    case when m.player_a=auth.uid() then m.score_b else m.score_a end,
    case when m.player_a=auth.uid() then m.rating_a_before else m.rating_b_before end,
    case when m.player_a=auth.uid() then m.rating_a_after else m.rating_b_after end,
    case when m.player_a=auth.uid() then m.delta_a else m.delta_b end,
    case when m.status='completed' then '通常決着' when m.winner_id=auth.uid() then '不戦勝' else '途中退出' end
  from public.cup_vision_matches m left join public.cup_vision_profiles p
    on p.user_id=case when m.player_a=auth.uid() then m.player_b else m.player_a end
  where auth.uid() in (m.player_a,m.player_b) and m.status in ('completed','forfeited')
  and m.completed_at>coalesce((select history_after from cv_test.state where player=auth.uid()),'-infinity'::timestamptz)
  and (p_result='' or p_result='WIN' and m.winner_id=auth.uid() or p_result='LOSE' and m.winner_id<>auth.uid())
  order by m.completed_at desc,m.id desc limit 21 offset greatest(0,p_offset);
$$;
CREATE OR REPLACE FUNCTION public.cv_recent_peers(u uuid)
 RETURNS TABLE(peer uuid, last_game timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 select who,max(at_time) from (
 select case when player_a=u then player_b else player_a end who,completed_at at_time from public.cup_vision_matches
 where not retired_a and not retired_b and u in(player_a,player_b) and status in('completed','forfeited')
 union all select f.opponent,greatest(f.finished,r.finished) from public.cv_friend_finishes f join public.cv_friend_finishes r
 on f.game=r.game and f.player=r.opponent and f.opponent=r.player where f.player=u
 ) encounters group by who order by max(at_time) desc,who limit 3;
$function$
;

create or replace function cv_ops.erasure_enabled() returns boolean language sql stable
 set search_path=pg_catalog,pg_temp as $$
 select to_regprocedure('cv_ops.step_up(text,uuid,integer)') is not null
 and exists(select from cv_ops.erasure_gate where project_ref ~ '^[a-z]{20}$'
   and project_ref<>'rpcktfgokbtqfgwiavlt' and google_verified and realtime_verified and guard_verified
   and recovery_verified and enabled_until>now())
 and exists(select from pg_db_role_setting where setrole='authenticator'::regrole and setdatabase=0
   and 'pgrst.db_pre_request=public.cv_data_guard'=any(setconfig))
 and not exists(select from pg_db_role_setting r cross join lateral unnest(r.setconfig) entry
   where r.setrole in (0,'authenticator'::regrole) and split_part(entry,'=',1)='pgrst.db_pre_request'
   and entry<>'pgrst.db_pre_request=public.cv_data_guard')
 and exists(select from pg_policies where schemaname='public' and tablename='cv_chat_messages'
   and policyname='cv_chat_live_session' and permissive='RESTRICTIVE' and qual like '%cv_session_valid%')
 and exists(select from pg_class where oid='public.cv_chat_messages'::regclass and relrowsecurity)
 -- DELETE payloads can bypass SELECT RLS in Postgres Changes. Require a safe
 -- publication before queuing or advancing a job. Do not alter any publication.
 and exists(select from pg_publication p join pg_publication_tables t using(pubname)
   where p.pubname='supabase_realtime' and t.schemaname='public' and t.tablename='cv_chat_messages'
   and p.pubinsert and p.pubupdate and not p.pubdelete)
 and not exists(select from pg_publication p join pg_publication_tables t using(pubname)
   where t.schemaname='public' and t.tablename='cv_chat_messages' and p.pubdelete)
 and exists(select from cv_guard.integrity_mode where enforce)
$$;

-- Existing PostgREST and Realtime checks now deny frozen accounts too.
create or replace function cv_ops.live_player() returns uuid language plpgsql stable
security invoker set search_path=pg_catalog,pg_temp as $$
declare u uuid:=auth.uid();
  sid uuid:=(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid;
begin
  if not pg_try_advisory_xact_lock_shared(hashtextextended('erase.'||u::text,0))
    or exists(select from cv_ops.erasure_jobs where player=u) or not exists(select from auth.sessions s join auth.users a on a.id=s.user_id
    where s.id=sid and s.user_id=u and a.deleted_at is null
      and (s.not_after is null or s.not_after>now()))
  then raise exception 'session_required' using errcode='42501'; end if;
  return u;
end;
$$;

-- Block new cross-account references from peers, including late friend packets.
create or replace function cv_ops.check_peer() returns trigger language plpgsql
 security definer set search_path=pg_catalog,pg_temp as $$
declare peer_id uuid; k text;
begin
 foreach k in array tg_argv loop
   peer_id:=(to_jsonb(new)->>k)::uuid;
   if not pg_try_advisory_xact_lock_shared(hashtextextended('erase.'||peer_id::text,0))
     or exists(select from cv_ops.erasure_jobs where player=peer_id)
     or not exists(select from auth.users where id=peer_id and deleted_at is null)
     then raise exception 'peer_unavailable'; end if;
 end loop;
 return new;
end $$;
create or replace trigger cv_live_pair before insert on public.cup_vision_matches
 for each row execute function cv_ops.check_peer('player_a','player_b');
create or replace trigger cv_live_friend before insert on public.cv_friend_finishes
 for each row execute function cv_ops.check_peer('player','opponent');
create or replace trigger cv_live_presence before insert on public.cv_friend_presence
 for each row execute function cv_ops.check_peer('player','opponent');
create or replace trigger cv_live_message before insert on public.cv_chat_messages
 for each row execute function cv_ops.check_peer('sender','recipient');
create or replace trigger cv_live_block before insert on public.cv_chat_blocks
 for each row execute function cv_ops.check_peer('owner','peer');

create or replace function cv_ops.stop_reason(u uuid) returns text language plpgsql
 set search_path=pg_catalog,pg_temp as $$
begin
 if exists(select from cv_ops.admins where player=u) or exists(select from cv_test.developers where player=u)
    or exists(select from cv_test.targets where player=u)
    or exists(select from cv_ops.erasure_jobs where u in (executor,reviewer,proposed_by))
    or exists(select from cv_ops.deletion_requests where reviewer=u and state='ready')
 then return 'protected'; end if;
 if exists(select from cv_ops.preservation where player=u) then return 'preservation'; end if;
 if exists(select from public.cup_vision_profiles where user_id=u and active_match_id is not null)
    or exists(select from public.cup_vision_matches where u in(player_a,player_b)
       and (status='active' or greatest(created_at,completed_at)>now()-interval '5 minutes'))
    or exists(select from public.cv_friend_presence where u in(player,opponent) and last_seen>now()-interval '5 minutes')
    or exists(select from public.cv_rank_tickets where user_id=u and issued_at>now()-interval '2 minutes')
 then return 'busy'; end if;
 if to_regclass('storage.objects') is null or to_regclass('auth.identities') is null then return 'inventory'; end if;
 if exists(select from storage.objects o where o.owner_id=u::text or o.owner=u)
 then return 'storage'; end if;
 return null;
end $$;

-- The applicant must renew intent after the review starts. No UUID argument.
create or replace function public.cv_erasure_consent(p_request uuid,p_revision integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player();
begin
 perform cv_guard.take('deletion',15);
 update cv_ops.deletion_requests set consent_at=now(),changed_at=now(),revision=revision+1
 where id=p_request and player=u and state='checking' and revision=p_revision and cv_ops.erasure_enabled();
 if not found then raise exception 'stale_request'; end if;
 insert into cv_ops.audit(action,target,result) values('deletion_consent',p_request::text,'ok');
 return jsonb_build_object('result','ok');
end $$;
create or replace function public.cv_deletion_request(p_action text,p_request uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); r cv_ops.deletion_requests; prior text;
begin
  if p_action is null or p_action not in ('status','submit','cancel') then raise exception 'invalid_action'; end if;
  perform cv_guard.take('deletion',15);
  perform pg_advisory_xact_lock(hashtextextended('cv_deletion.'||u::text,0));
  select * into r from cv_ops.deletion_requests where player=u for update;
  if exists(select from cv_ops.erasure_jobs where id=r.id) then raise exception 'locked'; end if;
  prior:=r.state;
  if p_action<>'status' then
    if r.id is distinct from p_request then raise exception 'stale_request'; end if;
    if p_action='submit' then
      if prior is not null and prior not in ('cancelled','withdrawn') then raise exception 'already_pending'; end if;
      insert into cv_ops.deletion_requests(player) values(u)
      on conflict(player) do update set id=excluded.id,state='pending',consent_at=null,reviewer=null,preview=null,revision=0,
        requested_at=excluded.requested_at,changed_at=excluded.changed_at returning * into r;
    else
      if r.id is null or prior in ('cancelled','withdrawn') then raise exception 'stale_request'; end if;
      update cv_ops.deletion_requests set state='cancelled',consent_at=null,reviewer=null,preview=null,changed_at=now(),revision=revision+1
        where player=u returning * into r;
    end if;
    insert into cv_ops.audit(action,target,result,old_state,new_state)
      values('deletion_'||p_action,r.id::text,'ok',prior,r.state);
  end if;
  return jsonb_build_object('id',r.id,'revision',r.revision,
    'confirmable',r.state='checking' and cv_ops.erasure_enabled() and
     (r.consent_at is null or r.consent_at<now()-interval '24 hours'),'state',coalesce(r.state,'none'),'requested_at',r.requested_at,'changed_at',r.changed_at);
end;
$$;

create or replace function cv_ops.can_execute(u uuid) returns boolean language plpgsql stable
 set search_path=pg_catalog,pg_temp as $$
begin
 if not cv_ops.erasure_enabled() then return false; end if;
 return exists(select from cv_ops.executors where player=u) and cv_ops.proof(u) is not null;
end $$;

create or replace function public.cv_ops_deletions(p_page integer,p_filter text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); payload jsonb; enabled boolean:=cv_ops.erasure_enabled();
begin
 perform cv_ops.authorize(false);
 if p_page is null or p_page not between 0 and 100000 or p_filter is null
    or p_filter not in ('','open','pending','checking','ready','held','cancelled','withdrawn','processing','failed','complete')
 then raise exception 'invalid_options'; end if;
 select coalesce(jsonb_agg(x order by x.requested_at desc,x.id),'[]') into payload from (
  select q.*,p.display_name nickname,j.stage,j.frozen_at,j.consent_until,j.proposal,
    (enabled and j.executor=u and j.proposal is null and coalesce(j.lease_until,'-infinity')<=now()
      and cv_ops.can_execute(u)) renewable,
    (j.player is not null and (j.state='failed' or j.frozen_at<now()-interval '1 hour'
       or j.consent_until<=now() or j.approved_at is null)) needs_attention,
    (enabled and j.player is not null and j.player<>u and coalesce(j.lease_until,'-infinity')<=now()
      and cv_ops.can_execute(u)) recoverable,
    (j.proposed_by<>u and j.proposed_at>now()-interval '10 minutes') second_review from (
   select d.id,d.player,d.state,d.requested_at,d.changed_at,d.revision,
    enabled and d.state='checking' and d.consent_at>=now()-interval '24 hours' and d.player<>u as verified,
    enabled and d.state='ready' and (d.reviewer<>u or cv_ops.solo_ok(u)) and cv_ops.can_execute(u) as executable,null::text as result
   from cv_ops.deletion_requests d where not exists(select from cv_ops.erasure_jobs where id=d.id)
   union all select j.id,j.player,j.state,j.requested_at,j.changed_at,j.revision,false,false,j.result from cv_ops.erasure_jobs j
  ) q left join cv_ops.erasure_jobs j on j.id=q.id left join public.cup_vision_profiles p on p.user_id=q.player
  where p_filter='' or q.state=p_filter or (p_filter='open' and q.state not in ('cancelled','withdrawn','complete'))
  order by q.requested_at desc,q.id limit 21 offset p_page*20
 ) x;
 insert into cv_ops.audit(actor,action,result) values(u,'read_deletions','ok');
 return jsonb_build_object('data',jsonb_build_object('rows',payload-20,'more',jsonb_array_length(payload)>20),'time',now());
end $$;

create or replace function public.cv_ops_deletion_review(p_request uuid,p_revision integer,p_state text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); r cv_ops.deletion_requests; outcome text:='conflict';
begin
 perform cv_ops.authorize(true);
 if p_state is null or p_state not in ('checking','held','withdrawn','ready') then raise exception 'invalid_review'; end if;
 select * into r from cv_ops.deletion_requests where id=p_request for update;
 if found and r.revision=p_revision and r.state in ('pending','checking','held','ready')
    and r.state<>p_state and r.player<>u and not exists(select from cv_ops.erasure_jobs where id=r.id)
    and (p_state<>'ready' or (r.state='checking' and r.consent_at>=now()-interval '24 hours'
      and cv_ops.erasure_enabled() and cv_ops.stop_reason(r.player) is null)) then
   if p_state='ready' then perform cv_ops.step_up('ready',p_request,p_revision); end if;
   update cv_ops.deletion_requests set state=p_state,changed_at=now(),revision=revision+1,preview=null,
    reviewer=case when p_state='ready' then u end, consent_at=case when p_state='ready' then consent_at end
   where id=r.id;
   outcome:='ok';
 end if;
 insert into cv_ops.audit(actor,action,target,result,old_state,new_state)
 values(u,'review_deletion',p_request::text,outcome,r.state,case when outcome='ok' then p_state else r.state end);
 return jsonb_build_object('result',outcome);
end $$;

-- No delete privilege for browsers. A two minute preview binds the actor, request,
-- current revision, current impact and a single-use unpredictable challenge.
create or replace function public.cv_ops_erase(p_request uuid,p_revision integer,p_nonce uuid default null,
 p_phrase text default null,p_intent boolean default false,p_scope boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); r cv_ops.deletion_requests; reason text; impact jsonb; fingerprint text;
begin
 perform cv_ops.authorize(true);
 perform 1 from cv_ops.executors where player=u for share;
 if not found or not cv_ops.can_execute(u) or not cv_ops.erasure_enabled()
 then raise exception 'execution_disabled' using errcode='42501'; end if;
 select * into r from cv_ops.deletion_requests where id=p_request for update;
 if not found or r.revision is distinct from p_revision or r.state<>'ready' or r.consent_at is null
    or r.consent_at<=clock_timestamp()-interval '24 hours' or r.player=u or (r.reviewer=u and not cv_ops.solo_ok(u))
    or not exists(select from cv_ops.admins a join cv_ops.mfa_policy p using(player)
      where player=r.reviewer and a.added<=r.changed_at and p.changed<=r.changed_at and not p.suspended for share)
    or not exists(select from auth.users where id=r.player and deleted_at is null)
    or exists(select from cv_ops.erasure_jobs where id=r.id)
 then raise exception 'stale_request'; end if;
 if not pg_try_advisory_xact_lock(hashtextextended('erase.'||r.player::text,0))
 then raise exception 'retry_busy'; end if;
 reason:=cv_ops.stop_reason(r.player);
 if reason is not null then
   update cv_ops.deletion_requests set state='held',revision=revision+1,preview=null,reviewer=null,
     consent_at=null,changed_at=now() where id=r.id;
   insert into cv_ops.audit(actor,action,target,result,old_state,new_state)
     values(u,'erase_hold',r.id::text,reason,'ready','held');
   return jsonb_build_object('result','held','reason',reason);
 end if;
 select jsonb_build_object('nickname',(select display_name from public.cup_vision_profiles where user_id=r.player),
   'matches',(select count(*) from public.cup_vision_matches where r.player in(player_a,player_b)),
   'messages',(select count(*) from public.cv_chat_messages where r.player in(sender,recipient)),
   'reports',(select count(*) from cv_ops.reports where r.player in(actor,reporter)),
   'days',(select count(*) from public.cv_daily_players where player=r.player)) into impact;
 fingerprint:=encode(sha256(convert_to(impact::text,'UTF8')),'hex');
 if p_nonce is null then
   p_nonce:=gen_random_uuid();
   update cv_ops.deletion_requests set preview=jsonb_build_object('nonce',p_nonce,'actor',u,
     'hash',fingerprint,'expires',now()+interval '2 minutes') where id=r.id;
   insert into cv_ops.audit(actor,action,target,result) values(u,'erase_preview',r.id::text,'ok');
   return impact||jsonb_build_object('result','preview','nonce',p_nonce,'request',r.id);
 end if;
 if p_intent is not true or p_scope is not true or p_phrase is distinct from ('消去 '||r.id::text)
    or r.preview->>'nonce' is distinct from p_nonce::text or r.preview->>'actor' is distinct from u::text
    or r.preview->>'hash' is distinct from fingerprint or (r.preview->>'expires')::timestamptz<=clock_timestamp()
 then raise exception 'confirmation_required'; end if;
 insert into cv_ops.erasure_jobs(id,player,executor,reviewer,requested_at,state,stage,approved_at,consent_until,approval_session,proof_at)
   values(r.id,r.player,u,r.reviewer,r.requested_at,'processing','frozen',clock_timestamp(),r.consent_at+interval '24 hours',
     cv_ops.sid(),cv_ops.step_up('erase',p_request,p_revision));
 update cv_ops.deletion_requests set revision=revision+1,preview=null where id=r.id;
 insert into cv_ops.audit(actor,action,target,result,old_state,new_state)
   values(u,'erase_queue',r.id::text,'queued','ready','processing');
 return jsonb_build_object('result','queued');
end $$;

-- Serialize new holds or privilege assignments against purge and dispatch.
create or replace function cv_ops.protect_change() returns trigger language plpgsql
 security definer set search_path=pg_catalog,pg_temp as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('erase.'||new.player::text,0));
 if tg_table_name<>'preservation' and exists(select from cv_ops.erasure_jobs where player=new.player)
 then raise exception 'frozen'; end if;
 return new;
end $$;
create or replace trigger cv_protect_hold before insert or update on cv_ops.preservation
 for each row execute function cv_ops.protect_change();
create or replace trigger cv_protect_admin before insert or update on cv_ops.admins
 for each row execute function cv_ops.protect_change();
create or replace trigger cv_protect_dev before insert or update on cv_test.developers
 for each row execute function cv_ops.protect_change();
create or replace trigger cv_protect_test before insert or update on cv_test.targets
 for each row execute function cv_ops.protect_change();

-- Both recovery signers must be current, freshly authenticated executors.
-- The proposal fence stops the old worker. Never restore partially erased data.
create or replace function public.cv_ops_recover(p_request uuid,p_revision integer,p_action text,p_phrase text)
 returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); j cv_ops.erasure_jobs; result_code text;
begin
 perform cv_ops.authorize(true);
 perform 1 from cv_ops.executors where player=u for share;
 if not found or not cv_ops.can_execute(u) or not cv_ops.erasure_enabled()
 then raise exception 'recovery_denied' using errcode='42501'; end if;
 select * into j from cv_ops.erasure_jobs where id=p_request for update;
 if not found or j.player is null or j.player=u or j.revision is distinct from p_revision
  or j.lease_until>clock_timestamp() or p_action is null or p_action not in ('withdraw','reassign')
  or p_phrase is distinct from (p_action||' '||j.id::text)
  or (p_action='withdraw' and j.stage<>'frozen')
  or not pg_try_advisory_xact_lock(hashtextextended('erase.'||j.player::text,0))
 then raise exception 'unsafe_recovery'; end if;
 if j.stage='frozen' or exists(select from auth.users where id=j.player) then
   if not exists(select from cv_ops.deletion_requests where id=j.id and player=j.player
       and state='ready' and reviewer=j.reviewer for update) then raise exception 'invalid_request'; end if;
 end if;
 if p_action='reassign' and (cv_ops.stop_reason(j.player) is not null or
    (exists(select from auth.users where id=j.player) and coalesce(j.consent_until,'-infinity')<=clock_timestamp()))
 then raise exception 'unsafe_recovery'; end if;
 perform cv_ops.step_up(p_action,p_request,p_revision);
 if j.proposed_at is null or j.proposed_at<=clock_timestamp()-interval '10 minutes' then
   update cv_ops.erasure_jobs set proposal=p_action,proposed_by=u,proposed_at=clock_timestamp(),
    proposal_session=cv_ops.sid(),proposal_proof=cv_ops.proof(u),
    revision=revision+1,changed_at=clock_timestamp(),lease=null,lease_until=null where id=j.id;
   result_code:='proposed';
 else
   if j.proposal is distinct from p_action or j.proposed_by=u or not exists(
     select from cv_ops.executors e join cv_ops.admins a on a.player=e.player
     join cv_ops.mfa_policy pol on pol.player=e.player and not pol.suspended and pol.changed<=j.proposed_at
     where e.player=j.proposed_by and j.proposal_proof is not null and cv_ops.totp_at(e.player,j.proposal_session)=j.proposal_proof
       and e.enrolled_at<=j.proposed_at and a.added<=j.proposed_at for share)
   then raise exception 'second_approval_required'; end if;
   if p_action='withdraw' then
     if not exists(select from auth.users where id=j.player and deleted_at is null)
       or cv_ops.stop_reason(j.player) is not null then raise exception 'unsafe_recovery'; end if;
     update cv_ops.deletion_requests set state='withdrawn',consent_at=null,reviewer=null,
      revision=revision+1,changed_at=clock_timestamp(),preview=null where id=j.id and player=j.player;
     delete from cv_ops.erasure_jobs where id=j.id and stage='frozen';
     result_code:='withdrawn';
   else
     update cv_ops.erasure_jobs set reviewer=j.proposed_by,executor=u,approved_at=clock_timestamp(),
       proof_at=cv_ops.proof(u),approval_session=cv_ops.sid(),
       revision=revision+1,changed_at=clock_timestamp(),proposal=null,proposed_at=null,proposed_by=null,
       proposal_session=null,proposal_proof=null,
       result='reapproved' where id=j.id;
     update cv_ops.deletion_requests set reviewer=j.proposed_by,revision=revision+1 where id=j.id;
     result_code:='reapproved';
   end if;
 end if;
 insert into cv_ops.audit(actor,action,target,result,old_state,new_state)
 values(u,'recovery_'||p_action,j.id::text,result_code,j.state,case when result_code='withdrawn' then 'withdrawn' else j.state end);
 return jsonb_build_object('result',result_code);
end $$;

-- No worker chooses a user. Claims are leased and bound to a previously approved job.
create or replace function cv_ops.erasure_step(ref uuid,cmd text,ticket uuid)
returns jsonb language plpgsql set search_path=pg_catalog,pg_temp as $$
declare j cv_ops.erasure_jobs; u uuid; reason text; previous text;
begin
 select * into j from cv_ops.erasure_jobs where id=ref for update;
 if not found or ticket is null then raise exception 'unknown_job'; end if;
 if j.state='complete' then return jsonb_build_object('stage','verified'); end if;
 u:=j.player; previous:=j.state;
 if j.proposal is not null then raise exception 'recovery_pending'; end if;
 if cmd='claim' then
   if j.lease_until>clock_timestamp() then raise exception 'leased'; end if;
   j.lease:=ticket; j.lease_until:=clock_timestamp()+interval '3 minutes'; j.state:='processing'; j.result:='running';
 elsif j.lease is distinct from ticket or coalesce(j.lease_until,'-infinity')<=clock_timestamp() then raise exception 'lease_required';
 end if;
 if cmd='fail' then
   j.state:='failed'; j.result:='interrupted';
 else
   perform 1 from cv_ops.executors where player=j.executor and enrolled_at<=j.approved_at for share;
   if not found or (j.reviewer=j.executor and not cv_ops.solo_ok(j.executor)) or u in(j.executor,j.reviewer)
     or not exists(select from cv_ops.admins where player=j.reviewer and added<=j.approved_at for share)
     or not exists(select from cv_ops.admins where player=j.executor and added<=j.approved_at for share)
     or not exists(select from cv_ops.erasure_gate where enabled_until>clock_timestamp() for share)
     or not cv_ops.erasure_enabled() then raise exception 'not_authorized'; end if;
   -- Workstation must be independent of browser RPCs. Never use a new
   -- session, factor or policy to silently continue an older approval.
   perform cv_ops.worker_proof(j.executor,j.reviewer,j.approval_session,j.proof_at,j.approved_at);
   -- After Auth succeeds, verifying absence is safe even if consent has expired.
   if j.stage='frozen' or cmd='dispatch' or exists(select from auth.users where id=u) then
     if coalesce(j.consent_until,'-infinity')<=clock_timestamp() or not exists(
       select from cv_ops.deletion_requests d join auth.users a on a.id=d.player
       where d.id=j.id and d.player=u and d.reviewer=j.reviewer and d.state='ready'
       and d.consent_at+interval '24 hours'=j.consent_until and a.deleted_at is null)
     then raise exception 'consent_required'; end if;
   end if;
   if not pg_try_advisory_xact_lock(hashtextextended('erase.'||u::text,0))
   then raise exception 'retry_busy'; end if;
   reason:=cv_ops.stop_reason(u);
   if reason is not null then raise exception 'preflight: %',reason; end if;
   if cmd in ('purge','dispatch') and
     (j.lease_until<=clock_timestamp()+interval '30 seconds' or j.consent_until<=clock_timestamp()+interval '30 seconds'
       or not exists(select from cv_ops.erasure_gate where enabled_until>clock_timestamp()+interval '30 seconds'))
     then raise exception 'renew_required'; end if;
   if cmd='purge' and j.stage='frozen' then
     if not exists(select from cv_ops.erasure_gate where enabled_until>clock_timestamp() for share)
     then raise exception 'window_expired'; end if;
     -- Do not allow the owning SQL role to accidentally approve a stale batch.
     if not exists(select from auth.users where id=u and deleted_at is null for update)
       then raise exception 'account_missing'; end if;
     if not exists(select from cv_ops.deletion_requests d where d.id=ref and d.player=u and d.state='ready'
       and d.reviewer=j.reviewer and d.consent_at is not null for update)
       then raise exception 'invalid_request'; end if;
     -- Detached atomically. There is no user-ID-only erase function.
     perform 1 from public.cv_chat_messages where u in(sender,recipient) for update;
     perform 1 from public.cv_chat_reports where reporter=u or message in
       (select id from public.cv_chat_messages where u in(sender,recipient)) for update;
     perform 1 from cv_guard.signals where actor=u for update;
     -- Lock waits can consume the original authorization window.
     if j.lease_until<=clock_timestamp()+interval '30 seconds'
       or j.consent_until<=clock_timestamp()+interval '30 seconds'
       or not exists(select from cv_ops.erasure_gate where enabled_until>clock_timestamp()+interval '30 seconds')
       or not cv_ops.erasure_enabled() or cv_ops.stop_reason(u) is not null
     then raise exception 'renew_required'; end if;
     delete from cv_ops.mfa_intents i where i.ref=j.id;
     delete from cv_ops.reviews v where by_admin=u or split_part(v.ref,'/',1)=u::text or v.ref in
       (select ev.ref from cv_ops.reports ev where u in(actor,reporter)
        union all select ev.ref from cv_ops.signals ev where actor=u);
     update cv_ops.audit set target=null where target in
       (select ev.ref from cv_ops.reports ev where u in(actor,reporter)) or split_part(target,'/',1)=u::text;
     update cv_ops.audit set actor=null where actor=u;
     delete from public.cv_chat_reports where reporter=u or message in
       (select id from public.cv_chat_messages where u in(sender,recipient));
     delete from public.cv_chat_messages where u in(sender,recipient);
     delete from public.cv_chat_blocks where u in(owner,peer);
     delete from public.cv_friend_presence where u in(player,opponent);
     update public.cv_friend_finishes f set retired_finish=greatest(f.finished,g.finished)
     from public.cv_friend_finishes g where g.player=u and f.game=g.game and f.player=g.opponent and f.opponent=u;
     delete from public.cv_friend_finishes where player=u;
     update public.cv_friend_finishes set opponent=gen_random_uuid() where opponent=u;
     delete from cv_guard.signals where actor=u;
     delete from cv_guard.budgets where player=u;
     delete from cv_guard.attempts where player=u;
     delete from cv_ops.activity where player=u;
     delete from cv_test.pending where actor=u or strpos(snapshot::text,u::text)>0;
     delete from cv_test.audit where actor=u or strpos(snapshot::text,u::text)>0;
     delete from cv_test.state where player=u;
     delete from public.cv_rank_tickets where user_id=u;
     delete from public.cv_daily_players where player=u;
     delete from public.cv_tower where player=u;
     delete from public.cv_round_receipts where match_id in
       (select id from public.cup_vision_matches where u in(player_a,player_b));
     -- No remaining owner after both sides have left.
     delete from public.cup_vision_matches where (player_a=u and retired_b) or (player_b=u and retired_a);
     with sides as materialized (
       select id,gen_random_uuid() alias from public.cup_vision_matches where u in(player_a,player_b)
     )
     update public.cup_vision_matches m set
       retired_a=player_a=u,retired_b=player_b=u,
       player_a=case when player_a=u then s.alias else player_a end,
       player_b=case when player_b=u then s.alias else player_b end,
       winner_id=case when winner_id=u then s.alias else winner_id end,
       forfeit_loser_id=case when forfeit_loser_id=u then s.alias else forfeit_loser_id end,
       rating_a_before=case when player_a<>u then rating_a_before end,
       rating_b_before=case when player_b<>u then rating_b_before end,
       rating_a_after=case when player_a<>u then rating_a_after end,
       rating_b_after=case when player_b<>u then rating_b_after end,
       delta_a=case when player_a<>u then delta_a end,delta_b=case when player_b<>u then delta_b end,
       match_secret=gen_random_uuid()::text,recovery_a=null,recovery_b=null,round_plans=null,
       seen_a=null,seen_b=null,grace_a=interval '0',grace_b=interval '0',
       skin_a='DEFAULT',skin_b='DEFAULT',report_a_score_a=null,report_b_score_a=null,
       report_a_score_b=null,report_b_score_b=null,reply_due_a=null,reply_due_b=null
     from sides s where m.id=s.id and m.status<>'active';
     delete from public.cup_vision_profiles where user_id=u;
     if j.lease_until<=clock_timestamp() or j.consent_until<=clock_timestamp()
       or not exists(select from cv_ops.erasure_gate where enabled_until>clock_timestamp())
     then raise exception 'window_expired'; end if;
     j.stage:='auth'; j.result:='detached';
   elsif cmd='dispatch' and j.stage='auth' then
     -- The worker holds this transaction through the bounded Admin API call.
     j.result:='dispatch';
   elsif cmd='verify' and j.stage='auth' then
     if exists(select from auth.users where id=u) or exists(select from auth.sessions where user_id=u)
       or exists(select from auth.identities where user_id=u)
       or exists(select from cv_ops.deletion_requests where player=u)
       or exists(select from public.cup_vision_profiles where user_id=u)
       or exists(select from public.cup_vision_matches where u in(player_a,player_b,winner_id,forfeit_loser_id))
       or exists(select from public.cv_chat_messages where u in(sender,recipient))
       or exists(select from public.cv_friend_finishes where u in(player,opponent))
       or exists(select from public.cv_friend_presence where u in(player,opponent))
       or exists(select from public.cv_chat_blocks where u in(owner,peer))
       or exists(select from public.cv_chat_reports where reporter=u)
       or exists(select from cv_guard.signals where actor=u)
       or exists(select from cv_ops.reviews v where by_admin=u or split_part(v.ref,'/',1)=u::text)
       or exists(select from cv_guard.budgets where player=u)
     then raise exception 'not_erased'; end if;
     j.stage:='verified'; j.state:='complete'; j.player:=null; j.result:='verified';
   elsif cmd is distinct from 'claim' then raise exception 'out_of_order';
   end if;
 end if;
 update cv_ops.erasure_jobs set state=j.state,stage=j.stage,result=j.result,changed_at=clock_timestamp(),revision=revision+1,
   lease=case when j.state='processing' then j.lease end,
   lease_until=case when j.state='processing' then j.lease_until end,player=j.player,
   approval_session=case when j.player is not null then j.approval_session end,
   proof_at=case when j.player is not null then j.proof_at end,
   executor=case when j.player is not null then j.executor end,reviewer=case when j.player is not null then j.reviewer end
 where id=ref;
 insert into cv_ops.audit(db_actor,action,target,result,old_state,new_state)
 values(current_user,'worker_'||cmd,ref::text,j.result,previous,j.state);
 return jsonb_build_object('stage',j.stage,'player',j.player,'auth_exists',exists(select from auth.users where id=u));
end $$;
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
friends as (select (played at time zone 'Asia/Tokyo')::date as day,count(*) friends
  from (select f.finished played from public.cv_friend_finishes f join public.cv_friend_finishes g on f.game=g.game
    and f.opponent=g.player and g.opponent=f.player where (f.finished,f.player)>(g.finished,g.player)
    union all select retired_finish from public.cv_friend_finishes where retired_finish is not null) ends
  cross join period where played>=since group by 1),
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

create or replace function cv_ops.prune() returns void language plpgsql
security invoker set search_path=pg_catalog,pg_temp as $$
begin
  if to_regclass('cv_ops.mfa_intents') is not null then
    delete from cv_ops.mfa_intents where started<now()-interval '2 minutes';
  end if;
  delete from cv_ops.erasure_jobs where state='complete' and changed_at<now()-interval '180 days';
  delete from cv_ops.preservation where expires<=now();
  delete from cv_guard.budgets where bucket in ('activity','ops_read','ops_write')
    and minute<floor(extract(epoch from now())/60)-43200;
  delete from cv_ops.activity where day<(now() at time zone 'Asia/Tokyo')::date-29;
  delete from cv_ops.reviews n where kind='signals' and not exists
    (select from cv_ops.signals s where s.ref=n.ref);
  delete from cv_ops.reviews n where kind='reports' and not exists
    (select from cv_ops.reports r where r.ref=n.ref);
  delete from cv_ops.audit where at_time<now()-interval '180 days';
end;
$$;

revoke all on function cv_ops.protect_change(),public.cv_ops_recover(uuid,integer,text,text),
 cv_ops.prune(),cv_ops.erasure_enabled(),cv_ops.can_execute(uuid),cv_ops.stop_reason(uuid),
 cv_ops.erasure_step(uuid,text,uuid),cv_ops.check_peer(),cv_ops.live_player(),
 public.cv_erasure_consent(uuid,integer),public.cv_ops_erase(uuid,integer,uuid,text,boolean,boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.cv_ops_recover(uuid,integer,text,text),public.cv_erasure_consent(uuid,integer),public.cv_ops_erase(uuid,integer,uuid,text,boolean,boolean)
 to authenticated;
do $$ begin
 if exists(select from pg_roles r where rolname in ('anon','authenticated') and
  (has_schema_privilege(r.oid,'cv_ops','usage,create') or exists(
    select from pg_class c where c.relnamespace='cv_ops'::regnamespace and relkind='r'
      and (not relrowsecurity or has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,trigger')
        or has_any_column_privilege(r.oid,c.oid,'select,insert,update,references')))
    or exists(select from pg_proc p where pronamespace='cv_ops'::regnamespace
       and has_function_privilege(r.oid,p.oid,'execute'))))
   or exists(select from pg_publication_tables where schemaname='cv_ops')
 then raise exception 'unexpected access to private operations'; end if;
end $$;
notify pgrst,'reload schema';
commit;
