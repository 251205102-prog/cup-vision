-- After operations. Application requests only. No account erasure or Auth changes.
begin;
set local search_path=pg_catalog,pg_temp;
set local lock_timeout='5s';
select pg_advisory_xact_lock(hashtextextended('cv_ops.install',0));
do $$
begin
  if not exists(select from pg_namespace where nspname='cv_ops' and nspowner=current_user::regrole)
    or to_regprocedure('cv_ops.authorize(boolean)') is null then raise exception 'Check operations installation and owner'; end if;
end;
$$;

-- Only the latest request per account. Rotate id on resubmission. No name/email snapshots.
create table if not exists cv_ops.deletion_requests(
  player uuid primary key references auth.users(id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  requested_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  state text not null default 'pending' check(state in ('pending','checking','held','cancelled','withdrawn')),
  revision integer not null default 0 check(revision>=0)
);
create index if not exists cv_deletion_queue on cv_ops.deletion_requests(requested_at desc,id);
alter table cv_ops.deletion_requests enable row level security;
revoke all on cv_ops.deletion_requests from public,anon,authenticated;

-- JWT signature/expiry are checked by Supabase. Also check current membership in Auth.
create or replace function cv_ops.live_player() returns uuid language plpgsql stable
security invoker set search_path=pg_catalog,pg_temp as $$
declare u uuid:=auth.uid();
  sid uuid:=(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid;
begin
  if not exists(select from auth.sessions s join auth.users a on a.id=s.user_id
    where s.id=sid and s.user_id=u and a.deleted_at is null
      and (s.not_after is null or s.not_after>now()))
  then raise exception 'session_required' using errcode='42501'; end if;
  return u;
end;
$$;
revoke all on function cv_ops.live_player() from public,anon,authenticated;

-- No target user argument. p_request is the last id observed, never a credential.
create or replace function public.cv_deletion_request(p_action text,p_request uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); r cv_ops.deletion_requests; prior text;
begin
  if p_action is null or p_action not in ('status','submit','cancel') then raise exception 'invalid_action'; end if;
  perform cv_guard.take('deletion',15);
  perform pg_advisory_xact_lock(hashtextextended('cv_deletion.'||u::text,0));
  select * into r from cv_ops.deletion_requests where player=u for update;
  prior:=r.state;
  if p_action<>'status' then
    if r.id is distinct from p_request then raise exception 'stale_request'; end if;
    if p_action='submit' then
      if prior is not null and prior not in ('cancelled','withdrawn') then raise exception 'already_pending'; end if;
      insert into cv_ops.deletion_requests(player) values(u)
      on conflict(player) do update set id=excluded.id,state='pending',revision=0,
        requested_at=excluded.requested_at,changed_at=excluded.changed_at returning * into r;
    else
      if r.id is null or prior in ('cancelled','withdrawn') then raise exception 'stale_request'; end if;
      update cv_ops.deletion_requests set state='cancelled',changed_at=now(),revision=revision+1
        where player=u returning * into r;
    end if;
    insert into cv_ops.audit(action,target,result,old_state,new_state)
      values('deletion_'||p_action,r.id::text,'ok',prior,r.state);
  end if;
  return jsonb_build_object('id',r.id,'state',coalesce(r.state,'none'),'requested_at',r.requested_at,'changed_at',r.changed_at);
end;
$$;

create or replace function public.cv_ops_deletions(p_page integer,p_filter text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); payload jsonb;
begin
  perform cv_ops.authorize(false);
  if p_page is null or p_page not between 0 and 100000 or p_filter is null
    or p_filter not in ('','open','pending','checking','held','cancelled','withdrawn')
    then raise exception 'invalid_options'; end if;
  select coalesce(jsonb_agg(x order by x.requested_at desc,x.id),'[]') into payload from (
    select d.id,d.player,d.state,d.requested_at,d.changed_at,d.revision,p.display_name as nickname
    from cv_ops.deletion_requests d left join public.cup_vision_profiles p on p.user_id=d.player
    where p_filter='' or d.state=p_filter or (p_filter='open' and d.state in ('pending','checking','held'))
    order by d.requested_at desc,d.id limit 21 offset p_page*20
  ) x;
  insert into cv_ops.audit(actor,action,result) values(u,'read_deletions','ok');
  return jsonb_build_object('data',jsonb_build_object('rows',payload-20,'more',jsonb_array_length(payload)>20),'time',now());
end;
$$;

-- A review cannot execute or certify erasure. Never reopen a withdrawn request.
create or replace function public.cv_ops_deletion_review(p_request uuid,p_revision integer,p_state text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=cv_ops.live_player(); r cv_ops.deletion_requests; outcome text:='conflict';
begin
  perform cv_ops.authorize(true);
  if p_request is null or p_revision is null or p_revision<0 or p_state is null
    or p_state not in ('checking','held','withdrawn') then raise exception 'invalid_review'; end if;
  select * into r from cv_ops.deletion_requests where id=p_request for update;
  if found and r.revision=p_revision and r.state not in ('cancelled','withdrawn') and r.state<>p_state then
    update cv_ops.deletion_requests set state=p_state,changed_at=now(),revision=revision+1 where id=p_request;
    outcome:='ok';
  end if;
  insert into cv_ops.audit(actor,action,target,result,old_state,new_state)
    values(u,'review_deletion',p_request::text,outcome,r.state,case when outcome='ok' then p_state else r.state end);
  return jsonb_build_object('result',outcome);
end;
$$;

revoke all on function public.cv_deletion_request(text,uuid),public.cv_ops_deletions(integer,text),
  public.cv_ops_deletion_review(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.cv_deletion_request(text,uuid),public.cv_ops_deletions(integer,text),
  public.cv_ops_deletion_review(uuid,integer,text) to authenticated;
do $$
begin
  if exists(select from pg_roles r where rolname in ('anon','authenticated') and
    (has_schema_privilege(r.oid,'cv_ops','usage,create')
      or has_table_privilege(r.oid,'cv_ops.deletion_requests','select,insert,update,delete,truncate,trigger')
      or has_any_column_privilege(r.oid,'cv_ops.deletion_requests','select,insert,update,references')
      or has_function_privilege(r.oid,'cv_ops.live_player()','execute')))
    or exists(select from pg_publication_tables where schemaname='cv_ops')
    or exists(select from pg_proc p where pronamespace='public'::regnamespace and
      proname in ('cv_deletion_request','cv_ops_deletions','cv_ops_deletion_review')
      and has_function_privilege('anon',p.oid,'execute')) then raise exception 'Unexpected deletion privileges'; end if;
end;
$$;
notify pgrst,'reload schema';
commit;
