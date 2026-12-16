'use strict';
// Pure journal. Persist and compare-and-swap the entire record in trusted storage
// before acting on its returned state. No writer/transport is provided here.
const limit=3;
const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const text=(x,r)=>typeof x==='string'&&r.test(x);
const phases=['READY','UPLOAD_INTENT','UPLOADED','VALIDATED','ACTIVATE_INTENT',
  'ACTIVE','PASSED','TERMINAL_FAIL','ROLLBACK_INTENT','ROLLED_BACK','STOPPED'];
const intent=new Set(['UPLOAD_INTENT','ACTIVATE_INTENT','ROLLBACK_INTENT']);
const nullable=(v,r)=>v===null||text(v,r);
const keys=['run','sha','digest','account','bridge','bridgeDeployment','worker'];
const target=p=>p?.worker==='cup-vision-staging'&&text(p.run,/^[0-9]{1,20}:[0-9]{1,6}$/)&&
  text(p.sha,/^[a-f0-9]{40}$/)&&text(p.digest,/^[a-f0-9]{64}$/)&&text(p.account,/^[a-f0-9]{32}$/)&&
  text(p.bridge,id)&&text(p.bridgeDeployment,id);
function start(p){
  if(!target(p))return null;
  return {...Object.fromEntries(keys.map(k=>[k,p[k]])),phase:'READY',candidate:null,
    deployment:null,recoveryDeployment:null,attempts:0,revision:0};
}
function valid(s){
  if(!start(s)||!phases.includes(s.phase)||!Number.isSafeInteger(s.revision)||s.revision<0||
    !Number.isSafeInteger(s.attempts)||s.attempts<0||s.attempts>limit||
    !nullable(s.candidate,id)||!nullable(s.deployment,id)||!nullable(s.recoveryDeployment,id)||
    s.candidate===s.bridge||s.deployment===s.bridgeDeployment||
    (s.recoveryDeployment!==null&&(s.recoveryDeployment===s.deployment||s.recoveryDeployment===s.bridgeDeployment)))return false;
  if(s.phase==='STOPPED')return true;
  const n=phases.indexOf(s.phase);
  return (s.candidate!==null)===(n>=2)&&(s.deployment!==null)===(n>=5)&&
    (s.recoveryDeployment!==null)===(n===9)&&s.attempts<=s.revision;
}
const same=(a,b)=>keys.every(k=>a[k]===b[k]);
function resume(s,p){
  if(!valid(s)||!target(p)||!same(s,p))return 'STOP_IDENTITY';
  if(intent.has(s.phase))return 'RECONCILE_ONLY';
  if(s.phase==='PASSED')return 'RUN_VERIFIED';
  if(s.phase==='ROLLED_BACK')return 'RECOVERED_NOT_RELEASED';
  if(s.phase==='STOPPED')return 'STOPPED_UNFINISHED';
  return s.attempts>=limit?'STOP_LIMIT':'READ_ONLY_RECHECK';
}
function next(s,p,e){
  if(!valid(s)||!target(p)||!same(s,p)||!target(e)||!same(s,e)||e.revision!==s.revision||
    s.revision>=Number.MAX_SAFE_INTEGER||['PASSED','ROLLED_BACK','STOPPED'].includes(s.phase))return null;
  let phase, candidate=s.candidate, deployment=s.deployment,
    recoveryDeployment=s.recoveryDeployment, attempts=s.attempts;
  switch(e.kind){
    case 'RETRY_READ':
      if(resume(s,p)!=='READ_ONLY_RECHECK'||e.candidate!==candidate||e.deployment!==deployment)return null;
      phase=s.phase; attempts++; break;
    case 'STOP':
      phase='STOPPED'; break;
    case 'UPLOAD_INTENT':
      if(s.phase!=='READY'||attempts>=limit)return null;
      phase=e.kind; break;
    case 'UPLOAD_CONFIRMED':
      if(s.phase!=='UPLOAD_INTENT'||!text(e.candidate,id)||e.candidate===s.bridge||e.unserved!==true)return null;
      candidate=e.candidate;phase='UPLOADED';break;
    case 'VALIDATE_PASS':
      if(s.phase!=='UPLOADED'||e.candidate!==candidate||e.unserved!==true)return null;
      phase='VALIDATED';break;
    case 'ACTIVATE_INTENT':
      if(s.phase!=='VALIDATED'||e.candidate!==candidate||attempts>=limit)return null;
      phase=e.kind;break;
    case 'ACTIVATE_CONFIRMED':
      if(s.phase!=='ACTIVATE_INTENT'||e.candidate!==candidate||!text(e.deployment,id)||e.deployment===s.bridgeDeployment)return null;
      deployment=e.deployment;phase='ACTIVE';break;
    case 'SMOKE_PASS':
    case 'SMOKE_TERMINAL_FAIL':
      if(s.phase!=='ACTIVE'||e.candidate!==candidate||e.deployment!==deployment)return null;
      phase=e.kind==='SMOKE_PASS'?'PASSED':'TERMINAL_FAIL';break;
    case 'ROLLBACK_INTENT':
      if(s.phase!=='TERMINAL_FAIL'||e.candidate!==candidate||e.deployment!==deployment||e.policy!=='ROLLBACK_ELIGIBLE'||attempts>=limit)return null;
      phase=e.kind;break;
    case 'ROLLBACK_CONFIRMED':
      if(s.phase!=='ROLLBACK_INTENT'||e.candidate!==candidate||e.deployment!==deployment||
        !text(e.recoveryDeployment,id)||e.recoveryDeployment===deployment||e.recoveryDeployment===s.bridgeDeployment||e.activeVersion!==s.bridge)return null;
      recoveryDeployment=e.recoveryDeployment;phase='ROLLED_BACK';break;
    default:return null;
  }
  return {...start(s),phase,candidate,deployment,recoveryDeployment,attempts,revision:s.revision+1};
}
module.exports={start,resume,next};
