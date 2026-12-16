'use strict';
const {check}=require('./overnight-preflight.cjs');
const {decide}=require('./cv14-rollback-policy.cjs');
const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId=value=>typeof value==='string'&&id.test(value);
const worker='cup-vision-staging';
// Injected methods are a contract for a future trusted default-branch adapter.
// Every write MUST be atomic against its supplied expectation and target, with
// sole-writer enforcement and an independently durable run/pin record.
// No live adapter is included; never implement this with a read-then-blind-write.
async function run(plan, trusted, io, now=Date.now){
  const stop=reason=>({action:'STOP',reason});
  const {approval:inputApproval,observed:inputObserved,bytes:inputBytes,bridge,bridgeDeployment,runId,
    bridgeApproved,bridgeCompatibleWithBothAssetGenerations}=plan??{};
  const approval={...inputApproval}, observed={...inputObserved};
  const bytes=Buffer.isBuffer(inputBytes)?Buffer.from(inputBytes):null;
  if(check(approval,observed,bytes)!=='PREFLIGHT_ONLY')return stop('ADMISSION');
  const {accountId,soleWriterBoundary,conditionalWrites}=trusted??{};
  if(soleWriterBoundary!==true||conditionalWrites!==true||
    typeof accountId!=='string'||!/^[a-f0-9]{32}$/.test(accountId)||!isId(bridge)||!isId(bridgeDeployment)||
    typeof runId!=='string'||!/^\d{1,20}:\d{1,6}$/.test(runId)||
    bridgeApproved!==true||bridgeCompatibleWithBothAssetGenerations!==true)
    return stop('BOUNDARY');
  const policyBoundary={accountId};
  const {sha}=approval, digest=approval.digest.slice(7);
  function clock(){
    const time=now();
    if(!Number.isSafeInteger(time)||time<0)throw Error('INVALID_CLOCK');
    return time;
  }
  const scope={accountId,worker,runId,digest,sha};
  function active(o,version,deployment){
    const t=clock();
    return o?.accountId===accountId&&o.worker===worker&&o.soleWriterHeld===true&&
      o.previewsDisabled===true&&o.accessUnchanged===true&&o.secretNamesUnchanged===true&&
      o.dbCompatible===true&&Number.isSafeInteger(o.atMs)&&o.atMs<=t&&t-o.atMs<=20000&&
      o.deployment===deployment&&Array.isArray(o.versions)&&o.versions.length===1&&
      o.versions[0]?.id===version&&o.versions[0]?.percentage===100;
  }
  let step='BRIDGE';
  try{
    if(!active(await io.observe({...scope}),bridge,bridgeDeployment))return stop('BRIDGE_DRIFT');
    step='UPLOAD';
    const candidate=await io.uploadUnserved({...scope,expectedDeployment:bridgeDeployment,bytes:Buffer.from(bytes)});
    if(!isId(candidate?.version)||candidate.version===bridge)return stop('UPLOAD_EVIDENCE');
    const version=candidate.version;
    step='VALIDATE';
    const evidence=await io.validateUnserved({...scope,version});
    if(evidence?.version!==version||evidence.digest!==digest||evidence.accountId!==accountId||
      evidence.worker!==worker||evidence.runId!==runId||evidence.sha!==sha||
      evidence.unserved!==true||evidence.result!=='PASS')return stop('VALIDATION');
    if(!active(await io.observe({...scope}),bridge,bridgeDeployment))return stop('PRE_ACTIVATION_DRIFT');
    step='ACTIVATE';
    const activationStart=clock();
    const activation=await io.activate({...scope,version,expectedDeployment:bridgeDeployment});
    if(!isId(activation?.deployment)||activation.deployment===bridgeDeployment||activation.version!==version||
      !Number.isSafeInteger(activation.atMs)||activation.atMs<activationStart||activation.atMs>clock())
      return stop('ACTIVATION_EVIDENCE');
    const deployment=activation.deployment;
    step='SMOKE';
    if(!active(await io.observe({...scope}),version,deployment))return stop('ACTIVATION_DRIFT');
    const smoke=await io.smoke({...scope,version,deployment});
    const observation=await io.observe({...scope});
    const decision=decide({plan:{accountId,worker,bridge,bridgeDeployment,candidate:version,
      candidateDeployment:deployment,runId,artifactDigest:digest,candidateActivatedAtMs:activation.atMs,
      bridgeCompatibleWithBothAssetGenerations:true},observation,smoke,nowMs:clock()},policyBoundary);
    if(decision.reason==='CANDIDATE_PASSED')return {action:'PASS',deployment};
    if(decision.action!=='ROLLBACK_ELIGIBLE')return stop(decision.reason);
    step='ROLLBACK';
    const reversal=await io.rollback({...scope,version:bridge,expectedDeployment:deployment});
    if(!isId(reversal?.deployment)||reversal.deployment===deployment||reversal.version!==bridge||
      !active(await io.observe({...scope}),bridge,reversal.deployment))return stop('ROLLBACK_UNCONFIRMED');
    return {action:'ROLLED_BACK',deployment:reversal.deployment};
  }catch{
    // Ambiguous/failed writes, runtime errors and transport failures require
    // reconciliation. No retries, rollback-on-exception or additional writes.
    return stop(step+'_UNCONFIRMED');
  }
}
module.exports={run};
