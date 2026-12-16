'use strict';

// Sanitized evidence only; no network, credentials, identity lookups, or release authorization.
const { readSync } = require('node:fs');
const STAGE = 'ogoisztrzwhmkqdzoczg';
const WINDOW = 60 * 60 * 1000;
const LIMIT = 32768;
const KINDS = new Set(['friend', 'normal', 'reconnect', 'forfeit']);
const KEYS = ['schema','mode','project','run','sha','kind','from','until','db','ui'];
const COMMON_DB = ['at','project','mode','run','sha','slot','matches','before','after'];
const KIND_DB = {
  friend: ['finishes','chatSent','chatSeen'],
  normal: ['status','rounds','receipts','score','delta','order'],
  reconnect: ['status','rounds','receipts','score','delta','graceConsumed','order'],
  forfeit: ['status','rounds','receipts','delta','loser','order'],
};
const KIND_UI = {
  friend: ['completed','chatArrivedWithoutReload','chatRead'],
  normal: ['completed','score'],
  reconnect: ['completed','score','paused','resumed'],
  forfeit: ['completed','confirmedExit'],
};
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const only = (x, keys) => obj(x) && Object.keys(x).every(k => keys.includes(k));
const key = (x, k) => Object.hasOwn(x,k);
const date = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s)) return NaN;
  const t = Date.parse(s);
  return Number.isFinite(t) && new Date(t).toISOString().replace('.000','') === s ? t : NaN;
};
const pair = (x, f) => Array.isArray(x) && x.length === 2 && x.every(f);
const integer = Number.isSafeInteger;
const nonnegative = x => integer(x) && x >= 0;
const rating = x => integer(x) && x >= 100 && x <= 4000;
const equal = (x, y) => x.every((v,i) => v === y[i]);
const clampRP = n => Math.max(100,Math.min(4000,n));
const pgRound = n => Math.sign(n) * Math.round(Math.abs(n));

// Corresponds to supabase_setup.sql cv_calc_elo_delta and
// supabase_rank_balance.sql cv_match_delta. The RP calculation uses database seat order.
function normalDelta([a,b], [sa,sb]) {
  const actual = sa === sb ? .5 : sa > sb ? 1 : 0;
  const expected = 1 / (1 + 10 ** ((b-a)/400));
  let delta = pgRound(32*(actual-expected));
  if (actual === 1) delta = Math.max(1,delta);
  if (actual === 0) delta = Math.min(-1,delta);
  if (actual !== .5) delta = Math.sign(delta)*Math.max(1,pgRound(Math.abs(delta)*(.75+.75*Math.min(400,Math.abs(sa-sb))/400)));
  delta = Math.max(-48,100-a,b-4000,Math.min(48,4000-a,b-100,delta));
  return [delta,-delta];
}

function evaluate(e) {
  const lab = e?.mode === 'synthetic';
  const evidenceClass = lab ? 'SYNTHETIC' : 'UNATTESTED_STAGING';
  const result = (status, reason) => ({status,reason,evidenceClass,releaseApproved:false});
  const fail = s => result('FAIL',s), blocked = s => result('BLOCKED',s);
  if (!only(e,KEYS) || e.schema !== 1 || !KINDS.has(e.kind) ||
      !(lab || e.mode === 'staging') || e.project !== (lab ? 'local' : STAGE) ||
      !(lab ? /^LAB-[A-F0-9]{8}$/ : /^STG-[A-F0-9]{8}$/).test(e.run ?? '') ||
      typeof e.sha !== 'string' || !/^[a-f0-9]{40}$/.test(e.sha)) return fail('scope');
  const from = date(e.from), until = date(e.until);
  if (!(from < until && until-from <= WINDOW)) return fail('window');
  if (lab && e.db == null && e.ui == null) return result('NOT_RUN','no_evidence');
  if (e.db == null || e.ui == null) return blocked('missing_source');
  const d = e.db, u = e.ui;
  if (!only(d,[...COMMON_DB,...KIND_DB[e.kind]]) ||
      !only(u,['at','run','mode','sha',...KIND_UI[e.kind]])) return fail('shape');
  for (const record of [d,u]) {
    const time = date(record.at);
    if (record.mode !== e.mode || record.run !== e.run || record.sha !== e.sha ||
        !(time >= from && time < until)) return fail('record_scope');
  }
  if (d.project !== e.project || d.slot !== e.kind) return fail('db_scope');
  if (!key(d,'matches') || d.matches === 0) return blocked('no_match');
  if (d.matches !== 1) return fail('nonunique_match');
  if ([...COMMON_DB,...KIND_DB[e.kind]].some(k=>!key(d,k)) || KIND_UI[e.kind].some(k=>!key(u,k))) return blocked('missing_fields');
  if (!pair(d.before,rating) || !pair(d.after,rating) || u.completed !== true) return fail('game_result');
  if (e.kind === 'friend') {
    if (d.finishes !== 2 || !equal(d.before,d.after)) return fail('friend_settlement');
    if (d.chatSent !== 1 || d.chatSeen !== 1 || u.chatArrivedWithoutReload !== true || u.chatRead !== true) return fail('chat_delivery');
  } else {
    // order maps each database seat to its previously bound client index.
    if (!pair(d.order,v=>v===0||v===1)||d.order[0]===d.order[1]) return fail('seat_order');
    if (!pair(d.delta,integer) || !equal(d.delta,d.after.map((n,i)=>n-d.before[i]))) return fail('delta_arithmetic');
    if (e.kind === 'forfeit') {
      if (d.status !== 'forfeited' || ![0,1].includes(d.loser) || u.confirmedExit !== d.order[d.loser] ||
          !nonnegative(d.rounds) || d.rounds >= 4 || !nonnegative(d.receipts) ||
          d.receipts < 2*d.rounds || d.receipts > 2*d.rounds+1 ||
          !equal(d.after,d.before.map((n,i)=>clampRP(n+(i===d.loser?-48:16))))) return fail('forfeit_settlement');
    } else {
      if (d.status !== 'completed' || d.rounds !== 4 || d.receipts !== 8 ||
          !pair(d.score,nonnegative) || !pair(u.score,nonnegative) ||
          !equal(d.score,d.order.map(i=>u.score[i])) || !equal(d.delta,normalDelta(d.before,d.score))) return fail('rank_settlement');
      if (e.kind === 'reconnect' &&
          (!pair(d.graceConsumed,v=>typeof v === 'boolean') ||
           ![0,1].includes(u.paused) || u.resumed !== u.paused ||
           !d.graceConsumed[d.order.indexOf(u.paused)] || d.graceConsumed[1-d.order.indexOf(u.paused)])) return fail('resume_evidence');
    }
  }
  // JSON can describe a staging observation but cannot authenticate the observation.
  return lab ? result('PASS','synthetic_consistent') : blocked('staging_consistent_not_attested');
}

if (require.main === module) {
  let response = {status:'FAIL',reason:'input',evidenceClass:'NONE',releaseApproved:false};
  try {
    const buffer = Buffer.alloc(LIMIT+1);
    let total = 0;
    for (let n; total <= LIMIT && (n=readSync(0,buffer,total,LIMIT+1-total,null));) total += n;
    if (total <= LIMIT) response = evaluate(JSON.parse(buffer.toString('utf8',0,total)));
  } catch { /* never echo malformed input or other data */ }
  process.stdout.write(JSON.stringify(response)+'\n');
  process.exitCode = response.status === 'PASS' ? 0 : response.status === 'FAIL' ? 1 : 2;
}
module.exports = { evaluate, normalDelta };
