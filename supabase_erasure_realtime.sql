-- Isolated lab ONLY, after supabase_erasure.sql. Stop clients and publication DDL.
-- ALTER PUBLICATION affects every member. Never change a shared publication.
begin;
set local lock_timeout='5s';
set local search_path=pg_catalog,pg_temp;
do $$
begin
 if not exists(select from cv_ops.erasure_gate where project_ref ~ '^[a-z]{20}$'
     and project_ref<>'rpcktfgokbtqfgwiavlt' and enabled_until<=clock_timestamp() for update)
    or exists(select from cv_ops.erasure_jobs where state<>'complete')
 then raise exception 'disabled isolation project required'; end if;
 if not exists(select from pg_publication where pubname='supabase_realtime'
       and not puballtables and pubinsert and pubupdate)
   or exists(select from pg_publication_namespace n join pg_publication p on p.oid=n.pnpubid
       where p.pubname='supabase_realtime')
   or (select count(*) from pg_publication_tables where pubname='supabase_realtime')<>1
   or not exists(select from pg_publication_tables where pubname='supabase_realtime'
       and schemaname='public' and tablename='cv_chat_messages')
   or exists(select from pg_publication_tables t join pg_publication p using(pubname)
       where pubname<>'supabase_realtime' and schemaname='public' and tablename='cv_chat_messages' and p.pubdelete)
 then raise exception 'review shared or unexpected publication'; end if;
 alter publication supabase_realtime set (publish='insert, update');
end $$;
commit;
