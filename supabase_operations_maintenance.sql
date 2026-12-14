-- Separate daily schedule. Never modify the three existing jobs or game data.
begin;
set local search_path=pg_catalog,pg_temp;
select pg_advisory_xact_lock(hashtextextended('cv_ops.install',0));
create or replace function cv_ops.prune() returns void language plpgsql
security invoker set search_path=pg_catalog,pg_temp as $$
begin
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
revoke all on function cv_ops.prune() from public,anon,authenticated;
do $$
declare task constant text:='cv-cleanup-operations'; cmd constant text:='select cv_ops.prune()';
begin
  if not exists(select from cron.job where jobname=task) then
    perform cron.schedule(task,'17 4 * * *',cmd);
  elsif (select count(*) from cron.job where jobname=task)<>1 or not exists(
    select from cron.job where jobname=task and username=current_user and database=current_database()
      and active and schedule='17 4 * * *' and command=cmd
  ) then raise exception 'Check operations cleanup job and owner'; end if;
end;
$$;
commit;
