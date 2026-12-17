'use strict';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const iso=t=>typeof t==='string' && Number.isFinite(Date.parse(t)) && new Date(t).toISOString()===t;
function validate(p){
  if(p.project!=='ogoisztrzwhmkqdzoczg'||!UUID.test(p.game)||!Array.isArray(p.players)||
     p.players.length!==2||p.players.some(v=>typeof v!=='string'||!UUID.test(v))||p.players[0]===p.players[1]||
     !iso(p.from)||!iso(p.to)||Date.parse(p.to)<=Date.parse(p.from)||
     Date.parse(p.to)-Date.parse(p.from)>20*60_000 ||
     !Array.isArray(p.baseline)||p.baseline.length!==2 ||
     p.baseline.some(v=>!Number.isSafeInteger(v)||v<0||v>2147483647))
    throw Error('MATCH_INPUT_REJECTED');
}
function friendSQL(p){
  validate(p);
  const [a,b]=p.players, [rpA,rpB]=p.baseline;
  // Canonical ASCII UUIDs, UTC ISO timestamps and bounded integers only.
  return `WITH finishes AS (
    SELECT player, opponent, finished, retired_finish
    FROM public.cv_friend_finishes WHERE game='${p.game}'::uuid
  ) SELECT
    (SELECT count(*)=2 AND
      count(*) FILTER (WHERE player='${a}'::uuid AND opponent='${b}'::uuid)=1 AND
      count(*) FILTER (WHERE player='${b}'::uuid AND opponent='${a}'::uuid)=1 AND
      count(*) FILTER (WHERE finished >= '${p.from}'::timestamptz AND finished <= '${p.to}'::timestamptz
          AND retired_finish IS NULL)=2 FROM finishes) AS reciprocal_friend_finishes,
    NOT EXISTS (SELECT 1 FROM public.cup_vision_matches WHERE id='${p.game}'::uuid) AS no_ranked_match,
    EXISTS (SELECT 1 FROM public.cup_vision_profiles WHERE user_id='${a}'::uuid AND rating=${rpA}
         AND active_match_id IS NULL)
      AND EXISTS (SELECT 1 FROM public.cup_vision_profiles WHERE user_id='${b}'::uuid AND rating=${rpB}
         AND active_match_id IS NULL) AS rp_unchanged_and_no_active_match;`;
}
const KEYS=['reciprocal_friend_finishes','no_ranked_match','rp_unchanged_and_no_active_match'];
function verdict(rows){
  if(!Array.isArray(rows)||rows.length!==1||!rows[0]||
    Object.keys(rows[0]).length!==KEYS.length||!KEYS.every(k=>Object.hasOwn(rows[0],k)&&rows[0][k]===true))
    throw Error('MATCH_DB_RECONCILIATION_NOT_PROVEN');
  return 'MATCH_DB_RECONCILED';
}
module.exports={friendSQL,verdict};
