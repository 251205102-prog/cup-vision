-- Optional standalone scheduler after supabase_integrity.sql, as the cron owner.
-- Does not touch PR12 jobs or existing player records.
begin;
set local search_path=pg_catalog,pg_temp;
select pg_advisory_xact_lock(hashtextextended('cv_guard.integrity_cleanup',0));
create or replace function cv_guard.prune_integrity()
returns void language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
  delete from cv_guard.signals where last_seen<now()-interval '30 days';
  delete from cv_guard.attempts a where created_at<now()-interval '7 days'
    and not (mode='tower' and exists(select from public.cv_tower t where t.player=a.player and t.run=a.request))
    and not (mode='daily' and exists(select from public.cv_daily_players d where d.player=a.player
      and d.day=(now() at time zone 'Asia/Tokyo')::date and d.run=a.request));
end;
$$;
revoke all on function cv_guard.prune_integrity() from public,anon,authenticated;
do $$
declare
  task constant text:='cv-cleanup-integrity';
  cmd constant text:='select cv_guard.prune_integrity()';
begin
  if not exists(select from cron.job where jobname=task) then
    perform cron.schedule(task,'47 3 * * *',cmd);
  elsif (select count(*) from cron.job where jobname=task)<>1 or not exists(
    select from cron.job where jobname=task and username=current_user and database=current_database()
      and active and schedule='47 3 * * *' and command=cmd
  ) then raise exception 'Check integrity cleanup job and owner'; end if;
end;
$$;
commit;
