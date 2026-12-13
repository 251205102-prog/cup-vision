-- Owner only, after migration. Do not publish raw IDs. Signals are not verdicts.
begin read only;
select enforce as require_v2_for_new_starts from cv_guard.integrity_mode;
select first_mix_a is not null as verified_protocol,confirmed_round,count(*) as active
  from public.cup_vision_matches where status='active' group by 1,2;
select reason,outcome,count(distinct actor) as accounts,sum(occurrences) as events
  from cv_guard.signals where last_seen>=now()-interval '24 hours' group by 1,2 order by events desc;
select actor,latest_id as match_or_run,first_seen,last_seen,reason,outcome,occurrences
  from cv_guard.signals order by last_seen desc limit 200;
select j.jobname,j.active,j.schedule,d.status,d.end_time from cron.job j left join lateral
  (select status,end_time from cron.job_run_details where jobid=j.jobid order by runid desc limit 1) d on true
  where j.jobname in ('cv-expire-connections','cv-cleanup-connection-logs','cv-cleanup-integrity');
commit;
