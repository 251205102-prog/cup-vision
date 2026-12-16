'use strict';

// Decision only. This module makes no API calls and does not grant write access.
// The trusted controller must obtain fresh provider evidence, hold the sole
// writer lock, and record/re-read it across process restarts.
const digest = /^[a-f0-9]{64}$/;
const cfAccountId = /^[a-f0-9]{32}$/;
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const stageWorker = 'cup-vision-staging';

function decide(input, trusted = {}) {
  const { plan, observation, smoke, nowMs = Date.now() } = input || {};
  const stop = reason => ({ action: 'STOP', reason });
  if (!plan || !observation || plan.worker !== stageWorker ||
      observation.worker !== stageWorker ||
      typeof trusted?.accountId !== 'string' || !cfAccountId.test(trusted.accountId) ||
      plan.accountId !== trusted.accountId || observation.accountId !== trusted.accountId) {
    return stop('TARGET_MISMATCH');
  }
  if (![plan.candidate, plan.bridge, plan.candidateDeployment, plan.bridgeDeployment]
      .every(v => typeof v === 'string' && guid.test(v)) ||
      plan.candidate === plan.bridge || plan.candidateDeployment === plan.bridgeDeployment ||
      typeof plan.runId !== 'string' || !/^[0-9]{1,20}:[0-9]{1,6}$/.test(plan.runId) ||
      typeof plan.artifactDigest !== 'string' || !digest.test(plan.artifactDigest) ||
      !Number.isSafeInteger(plan.candidateActivatedAtMs)) {
    return stop('PLAN_INVALID');
  }
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(observation.atMs) ||
      observation.atMs > nowMs || nowMs - observation.atMs > 20_000) {
    return stop('EVIDENCE_STALE');
  }
  if (observation.soleWriterHeld !== true ||
      observation.accessUnchanged !== true || observation.previewsDisabled !== true ||
      observation.secretNamesUnchanged !== true || observation.dbCompatible !== true ||
      plan.bridgeCompatibleWithBothAssetGenerations !== true) return stop('SAFETY_UNKNOWN');
  const { versions, deployment } = observation;
  if (!Array.isArray(versions) || versions.length !== 1 || versions[0]?.percentage !== 100) {
    return stop('TRAFFIC_DRIFT');
  }
  if (versions[0].id === plan.bridge && deployment === plan.bridgeDeployment) {
    return { action: 'NOOP', reason: 'BRIDGE_ALREADY_ACTIVE' };
  }
  if (versions[0].id !== plan.candidate || deployment !== plan.candidateDeployment) {
    return stop('DEPLOYMENT_DRIFT');
  }
  if (!smoke || smoke.deployment !== deployment || smoke.version !== plan.candidate ||
      smoke.runId !== plan.runId || smoke.artifactDigest !== plan.artifactDigest ||
      !Number.isSafeInteger(smoke.atMs) || smoke.atMs < plan.candidateActivatedAtMs ||
      smoke.atMs > observation.atMs || nowMs - smoke.atMs > 120_000) {
    return stop('SMOKE_EVIDENCE_INVALID');
  }
  if (smoke.result === 'PASS') return { action: 'NOOP', reason: 'CANDIDATE_PASSED' };
  if (smoke.result !== 'TERMINAL_FAIL') return stop('SMOKE_UNRESOLVED');
  return { action: 'ROLLBACK_ELIGIBLE', expectedDeployment: deployment, targetVersion: plan.bridge };
}

module.exports = { decide };
