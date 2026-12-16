'use strict';
// Pure offline comparison, not a signature verifier or a deploy command.
const {createHash}=require('node:crypto');
const target={
  repository:'251205102-prog/cup-vision',pr:20,branch:'feature/controlled-erasure',
  environment:'staging',worker:'cup-vision-staging',project:'ogoisztrzwhmkqdzoczg'
};
function exact(record,keys){
  return record!==null && typeof record==='object' && Object.getPrototypeOf(record)===Object.prototype &&
    Object.keys(record).length===keys.length && keys.every(k=>Object.hasOwn(record,k));
}
function classify(status){
  if(status===401)return 'HTTP_401_UNAUTHORIZED';
  if(status===403)return 'HTTP_403_FORBIDDEN';
  return 'NO_AUTH_CONCLUSION';
}
// approval: independently reviewed pin. observed: freshly verified control-plane
// metadata, NEVER a file from the PR. bytes: the exact immutable release archive.
function check(approval,observed,bytes){
  const keys=[...Object.keys(target),'sha','digest'];
  if(!exact(approval,keys)||!exact(observed,[...keys,'headSha','ciSha','ciResult','prState']))
    return 'STOP_SCHEMA';
  if(Object.keys(target).some(k=>approval[k]!==target[k]||observed[k]!==target[k]))
    return 'STOP_TARGET';
  if(typeof approval.sha!=='string'||!/^[a-f0-9]{40}$/.test(approval.sha)||/^0+$/.test(approval.sha)||
    [observed.sha,observed.headSha,observed.ciSha].some(s=>s!==approval.sha))
    return 'STOP_SHA';
  if(observed.prState!=='open'||observed.ciResult!=='success')return 'STOP_STATUS';
  if(typeof approval.digest!=='string'||!/^sha256:[a-f0-9]{64}$/.test(approval.digest)||
    observed.digest!==approval.digest||!Buffer.isBuffer(bytes)||!bytes.length||
    'sha256:'+createHash('sha256').update(bytes).digest('hex')!==approval.digest)
    return 'STOP_DIGEST';
  return 'PREFLIGHT_ONLY';
}
module.exports={check,classify};
