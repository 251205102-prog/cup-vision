'use strict';

// Stage-only read port. Supply trusted configuration from the reviewed controller,
// never from a PR archive. No DB migration, accounts, or permission changes here.
const { checkServerIdentity } = require('node:tls');
const PROJECT = 'ogoisztrzwhmkqdzoczg';
const ROLE = 'cv_nightly_observer';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const POOL = /^aws-[0-9]{1,2}-[a-z0-9-]+\.pooler\.supabase\.com$/;
const POOL_USER = ROLE + '.' + PROJECT;
const SESSION = `select current_user "role", session_user "login",
  current_setting('transaction_read_only') readonly,
  (r.rolsuper or r.rolbypassrls or r.rolcreaterole or r.rolcreatedb or r.rolreplication or
    exists(select 1 from pg_catalog.pg_auth_members am where am.member=r.oid)) privileged
  from pg_catalog.pg_roles r where r.rolname=current_user`;
const RANK = `select m.status, m.confirmed_round rounds, m.player_a=$2::uuid "firstSeat",
  array[m.rating_a_before,m.rating_b_before] before, array[m.rating_a_after,m.rating_b_after] after,
  array[m.delta_a,m.delta_b] delta, array[m.score_a,m.score_b] score,
  array[m.grace_a=interval '0',m.grace_b=interval '0'] "graceConsumed",
  case when m.forfeit_loser_id=m.player_a then 0 when m.forfeit_loser_id=m.player_b then 1 else null end loser,
  (select count(*)::integer from public.cv_round_receipts r where r.match_id=m.id) receipts
  from public.cup_vision_matches m
  where m.id=$1::uuid and
    ((m.player_a=$2::uuid and m.player_b=$3::uuid) or (m.player_a=$3::uuid and m.player_b=$2::uuid))
    and m.completed_at >= $4::timestamptz and m.completed_at <= $5::timestamptz
  limit 2`;
const uuid = v => typeof v === 'string' && UUID.test(v) && v !== '00000000-0000-0000-0000-000000000000';
const pair = (v, fn) => Array.isArray(v) && v.length === 2 && fn(v[0]) && fn(v[1]);
const int = v => Number.isSafeInteger(v);
const within = (v,lo,hi) => int(v) && v >= lo && v <= hi;
const block = reason => ({ status:'BLOCKED', reason });
const samePair = (x,y) => x[0] === y[0] && x[1] === y[1];
const snapshot = row => {
  if (!row || !['completed','forfeited'].includes(row.status) || !within(row.rounds,0,4) ||
      !within(row.receipts,0,8) || typeof row.firstSeat !== 'boolean' ||
      !pair(row.before,v=>within(v,100,4000)) || !pair(row.after,v=>within(v,100,4000)) ||
      !pair(row.delta,v=>within(v,-48,48)) ||
      !pair(row.score,v=>within(v,0,1000000)) || !pair(row.graceConsumed,v=>typeof v==='boolean') ||
      !(row.loser===null || row.loser===0 || row.loser===1)) return null;
  return { status:row.status, rounds:row.rounds, receipts:row.receipts,
    before:[...row.before], after:[...row.after], delta:[...row.delta], score:[...row.score],
    graceConsumed:[...row.graceConsumed], loser:row.loser, order:row.firstSeat ? [0,1] : [1,0] };
};

async function collectRank(input, cfg, password, { Client, now = Date.now } = {}) {
  const stamp = now();
  if (input?.project !== PROJECT || cfg?.project !== PROJECT || cfg?.role !== ROLE ||
      !uuid(input?.matchId) || !pair(input?.seats,uuid) || !pair(cfg?.seats,uuid) ||
      input.seats[0] === input.seats[1] || !samePair(input.seats,cfg.seats) ||
      !within(stamp,0,8.64e15) || !within(input.startMs,0,stamp) ||
      stamp - input.startMs > 900_000) return block('SCOPE');
  const direct = cfg.host === 'db.' + PROJECT + '.supabase.co';
  if (!(direct || typeof cfg.host==='string' && POOL.test(cfg.host)) ||
      typeof cfg.ca !== 'string' || !cfg.ca.startsWith('-----BEGIN CERTIFICATE-----') ||
      cfg.ca.length>32768 || typeof password !== 'string' || password.length === 0 || password.length>2048) {
    return block('CONNECTION_NOT_PROVISIONED');
  }
  const { host, ca } = cfg;
  const queryArgs = [input.matchId, ...input.seats, new Date(input.startMs).toISOString(), new Date(stamp).toISOString()];
  let client, inTx = false;
  let result = block('DATABASE_UNAVAILABLE');
  try {
    const Driver = Client || require('pg').Client;
    client = new Driver({ host, port:5432, database:'postgres', user:direct ? ROLE : POOL_USER, password,
      ssl:{ ca, servername:host, rejectUnauthorized:true,
        checkServerIdentity:(_name,cert)=>checkServerIdentity(host,cert) },
      application_name:'cv-nightly-readonly', connectionTimeoutMillis:5000,
      statement_timeout:4000, query_timeout:5000 });
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    inTx = true;
    const { rows: sessions } = await client.query(SESSION);
    const state = sessions?.length === 1 ? sessions[0] : null;
    if (state?.role !== ROLE || state?.login !== ROLE || state?.readonly !== 'on' || state?.privileged !== false) {
      result = block('UNTRUSTED_SESSION_ROLE');
    } else {
      const { rows } = await client.query(RANK,queryArgs);
      const record = rows?.length === 1 && snapshot(rows[0]);
      result = record ? { status:'OBSERVED', source:'STAGING_POSTGRES', rank:record } : block('MATCH_EVIDENCE');
    }
  } catch { /* Never serialize driver errors, identifiers, or settings. */ }
  finally {
    if (inTx) {
      try { await client.query('ROLLBACK'); } catch { result=block('DATABASE_CLOSE_FAILED'); }
    }
    if (client) {
      try { await client.end(); } catch { result=block('DATABASE_CLOSE_FAILED'); }
    }
  }
  return result;
}
module.exports = { collectRank, SESSION, RANK };
