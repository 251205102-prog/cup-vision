-- Only execute through an already project-scoped connection to
-- ogoisztrzwhmkqdzoczg (CUP-VISION-Staging). Never connect this to production.
-- A missing/incorrect DB project binding yields no rows: treat as unverified.
begin read only;
with clock as (
  select now() as checked_at,
    (now() at time zone 'Asia/Tokyo')::date as day_jst
), wanted(jobname, schedule, daily_jst) as (values
  ('cv-expire-connections','5 seconds',null::time),
  ('cv-cleanup-connection-logs','17 3 * * *',time '12:17'),
  ('cv-cleanup-integrity','47 3 * * *',time '12:47'),
  ('cv-cleanup-operations','17 4 * * *',time '13:17')
), windows as (
  select w.*, c.checked_at,
    case when w.daily_jst is null then c.checked_at - interval '30 minutes'
    else (c.day_jst + w.daily_jst) at time zone 'Asia/Tokyo' end as starts_at
  from wanted w cross join clock c
)
select w.jobname, w.checked_at, w.starts_at,
  count(distinct j.jobid) as jobs,
  count(d.runid) filter (where d.status='succeeded') as successful,
  count(d.runid) filter (where d.status='failed') as failed,
  max(d.end_time) filter (where d.status='succeeded') as last_success,
  case
    when current_setting('cron.timezone',true) is distinct from 'GMT' then 'unverified'
    when count(distinct j.jobid) <> 1 or not coalesce(bool_and(j.active and j.schedule=w.schedule),false) then 'fail'
    when w.checked_at < w.starts_at then 'unverified'
    when count(d.runid) filter (where d.status='failed') > 0 then 'fail'
    when w.daily_jst is null
      and coalesce(max(d.end_time) filter (where d.status='succeeded') >= w.checked_at - interval '2 minutes',false)
      then 'pass'
    when w.daily_jst is not null and count(d.runid) filter (where d.status='succeeded') > 0 then 'pass'
    else 'unverified'
  end as verdict
from windows w
left join cron.job j on j.jobname=w.jobname and j.database=current_database()
left join cron.job_run_details d on d.jobid=j.jobid and d.start_time >= w.starts_at and d.start_time <= w.checked_at
where exists (select 1 from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg')
group by w.jobname,w.checked_at,w.starts_at,w.daily_jst
order by w.jobname;
commit;
