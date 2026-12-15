'use strict';

// In-process collector for an explicitly provided, dedicated local database client.
// A hosted adapter must separately verify provider, identity, privilege and deployment;
// it is deliberately not implemented here. The caller must not share the client.
const {PGlite}=require('@electric-sql/pglite');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const UTC=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const baselines=new WeakMap();
const common=x=>({mode:'synthetic',project:'local',run:x.run,sha:x.sha,slot:x.kind});
function validTime(value) {
  if(typeof value!=='string'||!UTC.test(value)) return NaN;
  const t=Date.parse(value);
  return Number.isFinite(t)&&new Date(t).toISOString().replace('.000','')===value?t:NaN;
}
function verify(s) {
  if(!s||s.mode!=='synthetic'||s.project!=='local'||typeof s.run!=='string'||!/^LAB-[0-9A-F]{8}$/.test(s.run)||
     typeof s.sha!=='string'||!/^[a-f0-9]{40}$/.test(s.sha)||!['friend','normal','reconnect','forfeit'].includes(s.kind)||
     !Array.isArray(s.seats)||s.seats.length!==2||!s.seats.every(x=>typeof x==='string'&&UUID.test(x))||s.seats[0]===s.seats[1]) throw Error('scope');
  const from=validTime(s.from), until=validTime(s.until);
  if(!(until>from&&until-from<=3600000)) throw Error('scope');
}
async function capture(client,s,phase,before,now) {
  verify(s);
  if(typeof now!=='function'||!['before','after'].includes(phase)||phase==='before'&&s.kind!=='friend') throw Error('phase');
  const saved=before&&baselines.get(before);
  if(s.kind==='friend'&&phase==='after'&&(!saved||saved.client!==client||
     saved.seats.some((v,i)=>v!==s.seats[i])||saved.from!==s.from||saved.until!==s.until||
     ['mode','project','run','sha','slot'].some(k=>before[k]!==common(s)[k]))) throw Error('baseline');
  if(!(client instanceof PGlite)) throw Error('local_client_required');
  const exactAt=new Date(now()).toISOString();
  const at=exactAt.replace(/\.\d{3}Z$/,'Z');
  if(!(validTime(at)>=validTime(s.from)&&validTime(at)<validTime(s.until))) throw Error('outside_window');
  const args=[...s.seats,s.from,exactAt];
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout='5s'");
    if(s.kind==='friend') {
      const ratings=(await client.query("select rating from public.cup_vision_profiles where user_id in ($1::uuid,$2::uuid) order by (user_id=$1::uuid) desc",s.seats)).rows.map(r=>r.rating);
      if(ratings.length!==2) throw Error('pair_unavailable');
      if(phase==='before') {
        const baseline=Object.freeze({...common(s),at,ratings:Object.freeze(ratings)});
        baselines.set(baseline,{client,seats:[...s.seats],from:s.from,until:s.until,exactAt});
        return baseline;
      }
      if(!(validTime(before.at)>=validTime(s.from)&&validTime(before.at)<=validTime(at))) throw Error('baseline');
      const [row]=(await client.query(`
          select
            (select count(distinct game)::integer from public.cv_friend_finishes where
              ((player=$1::uuid and opponent=$2::uuid) or (player=$2::uuid and opponent=$1::uuid)) and finished between $3::timestamptz and $4::timestamptz) matches,
            (select count(*)::integer from public.cv_friend_finishes where
              ((player=$1::uuid and opponent=$2::uuid) or (player=$2::uuid and opponent=$1::uuid)) and finished between $3::timestamptz and $4::timestamptz) finishes,
            (select count(*)::integer from public.cv_chat_messages where sender=$1::uuid and recipient=$2::uuid and sent between $3::timestamptz and $4::timestamptz) "chatSent",
            (select count(*)::integer from public.cv_chat_messages where sender=$1::uuid and recipient=$2::uuid and sent between $3::timestamptz and $4::timestamptz and seen) "chatSeen"`,[...s.seats,saved.exactAt,exactAt])).rows;
      return {...common(s),at,before:before.ratings,after:ratings,...row};
    }
    const rows=(await client.query(`
      select m.status, m.confirmed_round rounds,
        case when m.player_a=$1::uuid then array[0,1] else array[1,0] end "order",
        (select count(*)::int from public.cv_round_receipts r where r.match_id=m.id) receipts,
        array[m.rating_a_before,m.rating_b_before] before, array[m.rating_a_after,m.rating_b_after] after,
        array[m.score_a,m.score_b] score,array[m.delta_a,m.delta_b] delta,
        array[m.grace_a=interval '0',m.grace_b=interval '0'] "graceConsumed",
        case when m.forfeit_loser_id=m.player_a then 0 when m.forfeit_loser_id=m.player_b then 1 end loser
      from public.cup_vision_matches m
      where ((m.player_a=$1::uuid and m.player_b=$2::uuid) or (m.player_a=$2::uuid and m.player_b=$1::uuid))
        and m.completed_at between $3::timestamptz and $4::timestamptz
      limit 2`,args)).rows;
    const base={...common(s),at,matches:rows.length};
    if(rows.length!==1) return base;
    const {status,rounds,receipts,before:prior,after,delta,score,graceConsumed,loser,order}=rows[0];
    return {...base,status,rounds,receipts,before:prior,after,delta,order,
      ...(s.kind==='forfeit'?{loser}:s.kind==='reconnect'?{score,graceConsumed}:{score})};
  } catch { throw Error('db_evidence_unavailable'); }
  finally { try { await client.query('ROLLBACK'); } catch { throw Error('local_rollback_failed'); } }
}
module.exports={capture};
