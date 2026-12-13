-- AFTER the new static assets are deployed and tested. Does not close active matches.
begin;
update cv_guard.integrity_mode set enforce=true where singleton;
commit;
