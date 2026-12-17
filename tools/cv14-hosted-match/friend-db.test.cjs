const test=require('node:test'), a=require('node:assert/strict');
const {friendSQL,verdict}=require('./friend-db.cjs');
const p={project:'ogoisztrzwhmkqdzoczg',game:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  players:['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
  from:'2026-12-17T13:00:00.000Z',to:'2026-12-17T13:10:00.000Z',baseline:[1000,1020]};
const all={reciprocal_friend_finishes:true,no_ranked_match:true,rp_unchanged_and_no_active_match:true};
test('query binds one game, two reciprocal ids, timestamps and exact RP; no sensitive projected fields',()=>{
 const s=friendSQL(p);
 for(const v of [...p.players,p.game,p.from,p.to,...p.baseline.map(String)]) a.ok(s.includes(v));
 a.match(s,/retired_finish IS NULL/);
 a.doesNotMatch(s,/(match_secret|token|cookie|display_name|SELECT \*)/i);
});
test('wrong project, SQL-like input, shared identity and loose date window stop before SQL',()=>{
 for(const bad of [{project:'prod'},{game:"uuid'; delete"},{players:[p.players[0],p.players[0]]},
  {from:'2026-12-17'},{to:'2026-12-17T13:25:00.000Z'},{baseline:[-1,1020]}])
   a.throws(()=>friendSQL({...p,...bad}),/MATCH_INPUT_REJECTED/);
});
test('every check is required, even if rank data is absent',()=>{
 a.equal(verdict([all]),'MATCH_DB_RECONCILED');
 for(const k of Object.keys(all)) a.throws(()=>verdict([{...all,[k]:false}]));
 for(const bad of [[],[{},all],[{...all,no_ranked_match:'true'}],[{...all,extra:true}]])a.throws(()=>verdict(bad));
});
