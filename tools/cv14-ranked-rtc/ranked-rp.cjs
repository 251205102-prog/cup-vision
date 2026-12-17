'use strict';
// Independent expected-value checker for an already-authorized isolated ranked pair.
// Formula is pinned to the currently reviewed staging SQL. Does not run matchmaking/RPCs.
const bounds=n=>Math.min(4000,Math.max(100,n));
const pgRound=n=>Math.sign(n)*Math.round(Math.abs(n));
const goodRP=n=>Number.isInteger(n)&&n>=100&&n<=4000;
const goodScore=n=>Number.isInteger(n)&&n>=0&&n<=100000;
function expectedRankedRP({before,scores,outcome}){
  if(!Array.isArray(before)||before.length!==2||!before.every(goodRP))
    throw Error('RANK_STATS_INVALID');
  const [a,b]=before;
  if(outcome==='a-forfeited'||outcome==='b-forfeited'){
    const after=[bounds(a+(outcome==='a-forfeited'?-48:16)),bounds(b+(outcome==='b-forfeited'?-48:16))];
    return {after,delta:after.map((n,i)=>n-before[i])};
  }
  if(outcome!=='completed'||!Array.isArray(scores)||scores.length!==2||!scores.every(goodScore))
    throw Error('RANK_STATS_INVALID');
  const [x,y]=scores, actual=x===y?0.5:x>y?1:0;
  const expectation=1/(1+10**((b-a)/400));
  let base=pgRound(32*(actual-expectation));
  if(actual===1)base=Math.max(1,base);
  if(actual===0)base=Math.min(-1,base);
  const weighted=actual===0.5?base:Math.sign(base)*Math.max(1,pgRound(Math.abs(base)*
    (0.75+0.75*Math.min(400,Math.abs(x-y))/400)));
  const deltaA=Math.max(-48,100-a,b-4000,Math.min(48,4000-a,b-100,weighted));
  return {after:[a+deltaA,b-deltaA],delta:[deltaA,deltaA ? -deltaA : 0]};
}
function verifyRecovery({kind,before,paused,resumed}){
  const good=v=>v&&typeof v.id==='string'&&v.id!==''&&Number.isInteger(v.round)&&v.round>=1&&v.round<=4&&
    Array.isArray(v.rp)&&v.rp.length===2&&v.rp.every(goodRP);
  if(kind!=='disconnect-and-return'||![before,paused,resumed].every(good)||
     [paused,resumed].some(v=>v.id!==before.id||v.round!==before.round||v.rp.some((n,i)=>n!==before.rp[i]))||
     before.status!=='active'||paused.status!=='active'||resumed.status!=='active'||
     paused.uiPaused!==true||resumed.uiPaused!==false||resumed.graceConsumed!==true)
     throw Error('RANK_RECONNECT_NOT_PROVEN');
  return true;
}
module.exports={expectedRankedRP,verifyRecovery};
