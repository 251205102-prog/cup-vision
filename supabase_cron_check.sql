-- SQL Editor, as disconnect-job owner. No job commands or log payloads.
begin read only;
select j.jobid,j.jobname,j.active,j.schedule,j.username=current_user as owned_here,
  count(d.runid) as logs, count(d.runid) filter (where d.end_time<=now()-interval '7 days'
    and d.status in ('succeeded','failed') and d.username=current_user) as older_than_7_days,
  min(d.start_time) as earliest,max(d.end_time) as latest_end
from cron.job j left join cron.job_run_details d on d.jobid=j.jobid
where j.jobname in ('cv-expire-connections','cv-cleanup-connection-logs')
group by j.jobid,j.jobname,j.active,j.schedule,j.username;
select j.jobname,d.* from cron.job j cross join lateral
  (select r.runid,r.status,r.start_time,r.end_time from cron.job_run_details r
   where r.jobid=j.jobid order by r.runid desc limit 5) d
where j.jobname in ('cv-expire-connections','cv-cleanup-connection-logs')
order by j.jobname,d.runid desc;
commit;
