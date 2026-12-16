'use strict';
// Quarantine only. Inspect every stored row, including JSON, arrays and text. Only
// UUID candidates leave PostgreSQL; output never contains raw IDs or message bodies.
const schemas=['auth','public','cv_ops','cv_guard','cv_test','storage'];
const required=`auth.users auth.sessions auth.identities public.cup_vision_profiles public.cup_vision_matches
public.cv_chat_blocks public.cv_chat_messages public.cv_chat_reports public.cv_daily_patterns public.cv_daily_players
public.cv_friend_finishes public.cv_friend_presence public.cv_rank_tickets public.cv_round_receipts public.cv_tower
cv_ops.admins cv_ops.activity cv_ops.audit cv_ops.settings cv_ops.reviews cv_ops.deletion_requests
cv_guard.attempts cv_guard.budgets cv_guard.integrity_mode cv_guard.signals
cv_test.audit cv_test.developers cv_test.pending cv_test.state cv_test.targets storage.buckets storage.objects`.split(/\s+/);
const quote=value=>'"'+value.replaceAll('"','""')+'"';
async function scan(db,log){
 const match=log.matcher(),hits=new Map(),seen=new Set();
 await db.query('begin isolation level repeatable read read only');
 try{
   await db.query("set local search_path=pg_catalog,pg_temp; set local row_security=off;set local statement_timeout='90s'");
   const {rows}=await db.query(`select nspname,relname,relkind from pg_class c join pg_namespace n on c.relnamespace=n.oid
      where nspname=any($1::text[]) and relkind in ('r','m','f') order by 1,2`,[schemas]);
   for(const {nspname,relname,relkind} of rows){
     if(relkind==='f')throw Error('unexpected foreign table');
     const name=nspname+'.'+relname;
     seen.add(name);
     await db.query(`declare cv_scan no scroll cursor for
       select lower(replace(x[1],'-','')) as tag from only ${quote(nspname)}.${quote(relname)} t
       cross join lateral regexp_matches(to_jsonb(t)::text,
       '([a-f0-9]{8}-?[a-f0-9]{4}-?[a-f0-9]{4}-?[a-f0-9]{4}-?[a-f0-9]{12})','gi') x`);
     for(;;){
       const {rows:batch}=await db.query('fetch 1000 from cv_scan');
       for(const {tag} of batch){
         const id=tag.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5');
         for(const ref of match(id)){
           if(!hits.has(ref))hits.set(ref,new Set());
           hits.get(ref).add(name);
         }
       }
       if(batch.length<1000)break;
     }
     await db.query('close cv_scan');
   }
   const phase6=['cv_ops.erasure_gate','cv_ops.erasure_jobs','cv_ops.preservation','cv_ops.executors'];
   if(seen.has('cv_ops.mfa_policy')!==seen.has('cv_ops.mfa_intents'))throw Error('incomplete MFA restore');
   if(required.some(k=>!seen.has(k))||(phase6.some(k=>seen.has(k))&&phase6.some(k=>!seen.has(k))))
     throw Error('incomplete restore');
   return {hits,seen};
 }finally{await db.query('rollback');}
}
module.exports={scan};
