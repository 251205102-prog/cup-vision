-- Apply after supabase_security.sql as the owner of cv-expire-connections.
-- Change keep_days here and reapply to adjust retention. No immediate purge.
begin;
set local search_path=pg_catalog,pg_temp;
select pg_advisory_xact_lock(hashtextextended('cv_guard.cron_retention',0));
create or replace function cv_guard.prune_connection_logs()
returns bigint language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare
  keep_days constant integer := 7;
  removed bigint;
begin
  if keep_days < 1 then raise exception 'invalid_retention'; end if;
  delete from cron.job_run_details d using cron.job j
    where d.jobid=j.jobid and j.jobname='cv-expire-connections'
      and j.database=current_database() and j.username=current_user and d.username=current_user
      and d.end_time <= statement_timestamp()-make_interval(days=>keep_days)
      and d.status in ('succeeded','failed');
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function cv_guard.prune_connection_logs() from public,anon,authenticated;
do $$
declare
  task constant text := 'cv-cleanup-connection-logs';
  daily constant text := '17 3 * * *';
  cmd constant text := 'select cv_guard.prune_connection_logs()';
begin
  if (select count(*) from cron.job where jobname='cv-expire-connections'
      and username=current_user and database=current_database())<>1 then
    raise exception 'Check disconnect job, database and owner';
  end if;
  if not exists(select from cron.job where jobname=task) then
    perform cron.schedule(task,daily,cmd);
  elsif (select count(*) from cron.job where jobname=task)<>1 or not exists(
    select from cron.job where jobname=task and username=current_user and database=current_database()
      and active and schedule=daily and command=cmd
  ) then
    raise exception 'Conflicting or disabled retention job. Inspect cron.job first';
  end if;
end;
$$;
commit;
