-- PR20 phase 7, after the updated erasure migration. No enrollment, grants of
-- operator status, force flag, or change of the erasure gate at install.
begin;
set local lock_timeout='5s';
set local search_path=pg_catalog,pg_temp;
select pg_advisory_xact_lock(hashtextextended('cv_ops.install',0));
do $$ begin
 if not exists(select from pg_namespace where nspname='cv_ops' and nspowner=current_user::regrole)
   or not exists(select from pg_attribute where attrelid='cv_ops.erasure_jobs'::regclass and attname='approval_session')
 then raise exception 'Check owner and updated erasure migration'; end if;
end $$;

-- Only an independently authenticated project owner approves factor IDs.
create table if not exists cv_ops.mfa_policy(
 player uuid primary key references cv_ops.admins(player) on delete cascade,
 trusted uuid[] not null default '{}', enforced boolean not null default false,
 suspended boolean not null default false, recovery_checked boolean not null default false,
 solo boolean not null default false, changed timestamptz not null default clock_timestamp(),
 check(not enforced or (recovery_checked and cardinality(trusted)>0)),
 check(not solo or enforced)
);
create unique index if not exists cv_one_solo on cv_ops.mfa_policy(solo) where solo;
create table if not exists cv_ops.mfa_intents(
 actor uuid primary key references cv_ops.admins(player) on delete cascade,
 sid uuid not null, action text not null, ref uuid not null, revision integer not null,
 started timestamptz not null, binding text not null
);
alter table cv_ops.mfa_policy enable row level security;
alter table cv_ops.mfa_intents enable row level security;
revoke all on cv_ops.mfa_policy,cv_ops.mfa_intents from public,anon,authenticated,service_role;

create or replace function cv_ops.policy_change() returns trigger language plpgsql
 security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=coalesce(new.player,old.player);
begin
 if tg_op='UPDATE' and new.player<>old.player then raise exception 'immutable_owner'; end if;
 if tg_op='UPDATE' and old.suspended and not new.suspended and not new.enforced
 then raise exception 'recovery_requires_mfa'; end if;
 if tg_op<>'DELETE' then
   new.changed:=clock_timestamp();
   if not new.suspended and exists(select from unnest(new.trusted) f where not exists(
      select from auth.mfa_factors where id=f and user_id=u and factor_type='totp' and status='verified'))
   then raise exception 'invalid_factor'; end if;
 end if;
 delete from cv_ops.mfa_intents where actor=u;
 insert into cv_ops.audit(db_actor,action,target,result,old_state,new_state)
 values(session_user,'mfa_policy_'||lower(tg_op),u::text,'ok',
  case when tg_op<>'INSERT' then case when old.suspended then 'suspended' when old.solo then 'solo' when old.enforced then 'required' else 'optional' end end,
  case when tg_op<>'DELETE' then case when new.suspended then 'suspended' when new.solo then 'solo' when new.enforced then 'required' else 'optional' end end);
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
create or replace trigger cv_mfa_policy_change before insert or update or delete on cv_ops.mfa_policy
 for each row execute function cv_ops.policy_change();

create or replace function cv_ops.sid() returns uuid language sql stable set search_path=pg_catalog,pg_temp as $$
 select (current_setting('request.jwt.claims',true)::jsonb->>'session_id')::uuid
$$;
-- Supabase updates the TOTP AMR row on each successful verification. Token
-- renewal alone does not move this timestamp. No client-provided timestamp.
create or replace function cv_ops.totp_at(u uuid, sid uuid) returns timestamptz
 language sql stable set search_path=pg_catalog,pg_temp as $$
 select m.updated_at from auth.sessions s join auth.users a on a.id=s.user_id
 join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
 join auth.mfa_amr_claims m on m.session_id=s.id and m.authentication_method='totp'
 join cv_ops.mfa_policy p on p.player=u
 where s.user_id=u and s.id=$2 and s.aal='aal2' and not a.is_anonymous and a.deleted_at is null
   and (s.not_after is null or s.not_after>clock_timestamp())
   and f.status='verified' and f.factor_type='totp' and f.id=any(p.trusted)
   and not p.suspended and m.updated_at>=p.changed
$$;
create or replace function cv_ops.proof(u uuid) returns timestamptz
 language sql stable set search_path=pg_catalog,pg_temp as $$
 with c as (select current_setting('request.jwt.claims',true)::jsonb jwt,cv_ops.totp_at(u,cv_ops.sid()) at_time)
 select at_time from c where u=auth.uid() and jwt->>'aal'='aal2' and exists(
  select from jsonb_array_elements(jwt->'amr') a where a->>'method'='totp'
  and (a->>'timestamp')::bigint=floor(extract(epoch from at_time)))
$$;

create or replace function cv_ops.authorize(writing boolean) returns uuid
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); pol cv_ops.mfa_policy;
begin
 perform 1 from cv_ops.admins where player=u for share;
 if not found then raise exception 'ops_forbidden' using errcode='42501'; end if;
 select * into pol from cv_ops.mfa_policy where player=u for share;
 if pol.suspended or (pol.enforced and cv_ops.proof(u) is null)
 then raise exception 'ops_mfa_required' using errcode='42501'; end if;
 if writing then perform cv_guard.take('ops_write',20);
 else perform cv_guard.take('ops_read',60); end if;
 return u;
end $$;

create or replace function cv_ops.solo_ok(u uuid) returns boolean language sql stable
 set search_path=pg_catalog,pg_temp as $$
 select exists(select from cv_ops.mfa_policy p join cv_ops.executors e using(player)
   where p.player=u and p.solo and p.enforced and p.recovery_checked and not p.suspended)
   and cv_ops.erasure_enabled()
$$;
-- Accessible to a suspended member solely for enrolling a replacement. No dashboard data.
create or replace function public.cv_ops_security() returns jsonb language plpgsql
 security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); p cv_ops.mfa_policy; elevated boolean; allowed boolean;
 linked boolean; recent boolean; enabled boolean; registered int;
begin
 perform 1 from cv_ops.admins where player=u for share;
 if not found then raise exception 'ops_forbidden' using errcode='42501'; end if;
 perform cv_guard.take('ops_read',60);
 select * into p from cv_ops.mfa_policy where player=u for share;
 select not a.is_anonymous,s.created_at>clock_timestamp()-interval '15 minutes' into linked,recent
 from auth.users a join auth.sessions s on s.user_id=a.id where a.id=u and s.id=cv_ops.sid();
 select count(*) into registered from auth.mfa_factors where user_id=u and status='verified' and factor_type='totp';
 elevated:=cv_ops.proof(u) is not null;
 allowed:=not coalesce(p.suspended,false) and (not coalesce(p.enforced,false) or elevated);
 enabled:=allowed and elevated and cv_ops.can_execute(u) and cv_ops.erasure_enabled();
 return jsonb_build_object('registered',registered,'trusted',coalesce(p.trusted,'{}'),
   'required',coalesce(p.enforced,false),'suspended',coalesce(p.suspended,false),
   'aal2',coalesce(current_setting('request.jwt.claims',true)::jsonb->>'aal'='aal2',false),
   'linked',linked,'recent',recent,'verified',elevated,'allowed',allowed,
   'executor',exists(select from cv_ops.executors where player=u),
   'solo',allowed and cv_ops.solo_ok(u),'enabled',enabled);
end $$;

-- Bind each additional TOTP to one actor/session and an exact action, object
-- and version. Include preview nonce and privilege epochs. Never store a JWT.
create or replace function cv_ops.intent_binding(u uuid, act text, ref_id uuid, rev integer)
 returns text language plpgsql set search_path=pg_catalog,pg_temp as $$
declare target uuid; snapshot jsonb; reviewer_id uuid;
begin
 if act in ('enroll','remove') then
   target:=u;
   if act='enroll' and ref_id<>u then raise exception 'invalid_target'; end if;
   if act='remove' and not exists(select from auth.mfa_factors f where f.id=ref_id and f.user_id=u
     and f.factor_type='totp' and f.status='verified' and not exists(
       select from cv_ops.mfa_policy where player=u and f.id=any(trusted)))
   then raise exception 'invalid_target'; end if;
   select jsonb_agg(id order by id) into snapshot from auth.mfa_factors where user_id=u and status='verified';
 elsif act in ('erase','ready') then
   select player,reviewer,jsonb_build_array(state,consent_at,preview,changed_at)
    into target,reviewer_id,snapshot from cv_ops.deletion_requests where id=ref_id and revision=rev;
 elsif act in ('withdraw','reassign','renew') then
   select player,reviewer,jsonb_build_array(stage,executor,proposal,proposed_by,consent_until,changed_at)
    into target,reviewer_id,snapshot from cv_ops.erasure_jobs where id=ref_id and revision=rev;
 end if;
 if target is null or (target=u and act not in ('enroll','remove')) then raise exception 'stale_request'; end if;
 return encode(sha256(convert_to(jsonb_build_array(target,snapshot,
   (select added from cv_ops.admins where player=reviewer_id),
   (select changed from cv_ops.mfa_policy where player=reviewer_id),
   (select enrolled_at from cv_ops.executors where player=u),
   (select changed from cv_ops.mfa_policy where player=u),
   (select expires from cv_ops.preservation where player=target))::text,'UTF8')),'hex');
end $$;
create or replace function public.cv_ops_begin_step(p_action text,p_request uuid,p_revision integer)
 returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.authorize(true); binding text;
begin
 if cv_ops.proof(u) is null then raise exception 'ops_mfa_required' using errcode='42501'; end if;
 binding:=cv_ops.intent_binding(u,p_action,p_request,p_revision);
 insert into cv_ops.mfa_intents values(u,cv_ops.sid(),p_action,p_request,p_revision,clock_timestamp(),binding)
 on conflict(actor) do update set sid=excluded.sid,action=excluded.action,ref=excluded.ref,
   revision=excluded.revision,started=excluded.started,binding=excluded.binding;
 insert into cv_ops.audit(actor,action,target,result) values(u,'mfa_begin',case when p_action not in ('remove','enroll') then p_request::text end,p_action);
 return true;
end $$;
create or replace function cv_ops.step_up(act text, ref_id uuid, rev integer) returns timestamptz
 language plpgsql set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); verified timestamptz:=cv_ops.proof(u);
begin
 delete from cv_ops.mfa_intents i where actor=u and sid=cv_ops.sid() and action=act and ref=ref_id
  and revision=rev and started>clock_timestamp()-interval '2 minutes'
  and date_trunc('second',verified)>started and verified<=clock_timestamp()+interval '2 seconds'
  and binding=cv_ops.intent_binding(u,act,ref_id,rev);
 if not found then raise exception 'fresh_totp_required' using errcode='42501'; end if;
 insert into cv_ops.audit(actor,action,result) values(u,'mfa_verified',act);
 return verified;
end $$;
create or replace function public.cv_ops_mfa_change(p_action text,p_request uuid) returns boolean
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.authorize(true);
begin
 if p_action not in ('enroll','remove') then raise exception 'invalid_action'; end if;
 perform cv_ops.step_up(p_action,p_request,0);
 return true;
end $$;

create or replace function cv_ops.worker_proof(ex uuid, reviewer_id uuid, session_ref uuid,
 proof_time timestamptz, approved timestamptz) returns void
 language plpgsql set search_path=pg_catalog,pg_temp as $$
begin
 perform 1 from cv_ops.mfa_policy where player=reviewer_id and not suspended and changed<=approved for share;
 if not found then raise exception 'review_expired'; end if;
 perform 1 from cv_ops.mfa_policy p join auth.sessions s on s.user_id=p.player
   join auth.mfa_factors f on f.id=s.factor_id and f.user_id=p.player
   join auth.mfa_amr_claims m on m.session_id=s.id and m.authentication_method='totp'
   where p.player=ex and not p.suspended and p.changed<=approved and s.id=session_ref for share;
 if not found or proof_time is null or proof_time<=clock_timestamp()-interval '4 minutes 30 seconds'
   or cv_ops.totp_at(ex,session_ref) is distinct from proof_time
 then raise exception 'approval_expired'; end if;
end $$;

-- A new, scoped proof can refresh the same assignment only. No role changes.
create or replace function public.cv_ops_renew(p_request uuid,p_revision integer,p_phrase text)
 returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.authorize(true); j cv_ops.erasure_jobs;
begin
 select * into j from cv_ops.erasure_jobs where id=p_request for update;
 if not found or j.executor is distinct from u or j.player is null or j.player=u or j.proposal is not null
   or j.revision is distinct from p_revision or j.lease_until>clock_timestamp()
   or p_phrase is distinct from ('renew '||j.id::text)
   or not cv_ops.can_execute(u) or (u=j.reviewer and not cv_ops.solo_ok(u))
   or not exists(select from cv_ops.executors where player=u and enrolled_at<=j.approved_at for share)
   or not exists(select from cv_ops.admins where player=j.reviewer and added<=j.approved_at for share)
   or not pg_try_advisory_xact_lock(hashtextextended('erase.'||j.player::text,0))
   or cv_ops.stop_reason(j.player) is not null then raise exception 'unsafe_renewal'; end if;
 if j.stage='frozen' or exists(select from auth.users where id=j.player) then
   if not exists(select from cv_ops.deletion_requests where player=j.player and id=j.id and state='ready'
     and reviewer=j.reviewer and consent_at+interval '24 hours'=j.consent_until
     and j.consent_until>clock_timestamp() for update) then raise exception 'invalid_request'; end if;
 end if;
 perform cv_ops.worker_proof(u,j.reviewer,cv_ops.sid(),cv_ops.step_up('renew',j.id,j.revision),j.approved_at);
 update cv_ops.erasure_jobs set revision=revision+1,approval_session=cv_ops.sid(),proof_at=cv_ops.proof(u),
   changed_at=clock_timestamp(),lease=null,lease_until=null where id=j.id;
 insert into cv_ops.audit(actor,action,target,result) values(u,'renew_worker',j.id::text,'ok');
 return true;
end $$;
revoke all on function cv_ops.worker_proof(uuid,uuid,uuid,timestamptz,timestamptz),
 public.cv_ops_renew(uuid,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.cv_ops_renew(uuid,integer,text) to authenticated;
revoke all on function cv_ops.policy_change(),cv_ops.sid(),cv_ops.totp_at(uuid,uuid),cv_ops.proof(uuid),
 cv_ops.authorize(boolean),cv_ops.solo_ok(uuid),cv_ops.intent_binding(uuid,text,uuid,integer),
 cv_ops.step_up(text,uuid,integer),public.cv_ops_security(),public.cv_ops_begin_step(text,uuid,integer),
 public.cv_ops_mfa_change(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.cv_ops_security(),public.cv_ops_begin_step(text,uuid,integer),
 public.cv_ops_mfa_change(text,uuid) to authenticated;
do $$ begin
 if exists(select from pg_publication_tables where schemaname='cv_ops')
  or exists(select from pg_roles r where rolname in ('anon','authenticated') and
   (has_schema_privilege(r.oid,'cv_ops','usage,create') or exists(
    select from pg_proc p where pronamespace='cv_ops'::regnamespace and has_function_privilege(r.oid,p.oid,'execute'))))
 then raise exception 'unexpected ops access'; end if;
end $$;
notify pgrst,'reload schema';
commit;
