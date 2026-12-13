-- Permanently remove the testing entry points. Keep audit and per-user
-- history/chat boundaries. Normal game RPCs and policies remain enabled.
begin;
drop function if exists public.cv_test_reset(text,text,text,uuid,uuid,text);
drop function if exists public.cv_test_status();
delete from cv_test.pending;
delete from cv_test.developers;
delete from cv_test.targets;
commit;
