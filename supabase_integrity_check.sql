-- Read only. Safe before and after the delta, as the DB owner.
begin read only;
select to_regclass('cv_guard.signals') as signals,to_regclass('cv_guard.attempts') as attempts,
  to_regprocedure('public.cv_rank_open(uuid,text,uuid)') as registration,
  to_regprocedure('public.cv_rank_round(uuid,text,uuid,integer,boolean,jsonb,jsonb)') as evidence,
  to_regprocedure('public.cv_challenge(text,uuid,bigint,text,integer,uuid,date)') as challenge,
  to_regprocedure('cv_guard.cv_submit_ranked_result(uuid,text,integer,integer,boolean)') as original_elo,
  to_regprocedure('cv_guard.prune_integrity()') as retention;
select c.relname,c.relrowsecurity,r.rolname,has_schema_privilege(r.oid,n.oid,'usage') as schema_access,
  has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate') as table_access
  from pg_class c join pg_namespace n on c.relnamespace=n.oid cross join pg_roles r
  where n.nspname='cv_guard' and c.relkind='r' and r.rolname in ('anon','authenticated');
select p.oid::regprocedure as rpc,p.prosecdef,
  array(select cfg from unnest(p.proconfig) cfg where cfg like 'search_path=%') as path,
  has_function_privilege('anon',p.oid,'execute') as guest,
  has_function_privilege('authenticated',p.oid,'execute') as signed_in
  from pg_proc p join pg_namespace n on p.pronamespace=n.oid
  where n.nspname='cv_guard' or (n.nspname='public' and p.proname in
    ('cv_rank_open','cv_rank_identity','cv_rank_round','cv_challenge','cv_submit_ranked_result',
     'cv_recovery_exchange','cv_round_score','cv_start_ranked_match','cv_daily_start','cv_daily_step','cv_tower_play'));
select status,count(*) as matches,sum(delta_a) as delta_a,sum(delta_b) as delta_b
  from public.cup_vision_matches group by status;
select count(*) as profiles,sum(rating) as rp,sum(wins) as wins,sum(losses) as losses,
  (select count(*) from auth.users) as accounts,
  (select count(*) from public.cv_chat_messages) as messages,
  (select sum(cardinality(unlocked)) from public.cv_tower) as skins,
  (select max(v5_stage) from public.cv_tower) as best,
  (select count(ranked_hits) from public.cv_daily_players) as daily_results
from public.cup_vision_profiles;
commit;
