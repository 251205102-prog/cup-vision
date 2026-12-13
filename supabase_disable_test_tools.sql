-- Release only. Keep registrations, audit, and shared history/chat boundaries.
begin;
do $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace
    and proname in ('cv_test_reset','cv_test_status') and prokind='f'
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('drop function %s',f);
  end loop;
  if to_regclass('cv_test.pending') is not null then
    revoke all on schema cv_test from public,anon,authenticated;
    update cv_test.pending set expires=clock_timestamp() where expires>clock_timestamp();
  end if;
end;
$$;
notify pgrst, 'reload schema';
commit;
