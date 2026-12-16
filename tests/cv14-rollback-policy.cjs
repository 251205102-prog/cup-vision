'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { decide } = require('../tools/cv14-rollback-policy.cjs');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const nowMs = 100_000;
const plan = {
  worker: 'cup-vision-staging', accountId: 'a'.repeat(32),
  candidate: id(1), bridge: id(2), candidateDeployment: id(3), bridgeDeployment: id(4),
  bridgeCompatibleWithBothAssetGenerations: true, runId: '12345:1', artifactDigest: 'c'.repeat(64),
  candidateActivatedAtMs: nowMs - 4_000
};
const observation = {
  worker: plan.worker, accountId: plan.accountId, atMs: nowMs, soleWriterHeld: true,
  accessUnchanged: true, previewsDisabled: true, secretNamesUnchanged: true, dbCompatible: true,
  deployment: id(3), versions: [{ id: id(1), percentage: 100 }]
};
const smoke = { result: 'TERMINAL_FAIL', deployment: id(3), version: id(1), runId: plan.runId,
  artifactDigest: plan.artifactDigest, atMs: nowMs - 1_000 };
const trusted = { accountId: plan.accountId };
const check = (change = {}, config = trusted) => decide({ plan, observation, smoke, nowMs, ...change }, config);

test('only a terminal failure of our exact active candidate makes the bridge eligible', () => {
  assert.deepEqual(check(), { action: 'ROLLBACK_ELIGIBLE', expectedDeployment: id(3), targetVersion: id(2) });
});
test('successful smoke leaves candidate active', () => assert.equal(check({ smoke: { ...smoke, result: 'PASS' } }).action, 'NOOP'));
test('incomplete smoke stops without writes', () => assert.equal(check({ smoke: { ...smoke, result: 'BLOCKED' } }).reason, 'SMOKE_UNRESOLVED'));
test('unrelated deployment of the same version is drift', () => {
  assert.equal(check({ observation: { ...observation, deployment: id(99) } }).reason, 'DEPLOYMENT_DRIFT');
});
test('partially shifted traffic is drift', () => {
  assert.equal(check({ observation: { ...observation, versions: [{ id: id(1), percentage: 90 }] } }).reason, 'TRAFFIC_DRIFT');
});
test('known bridge already serving is a no-op', () => {
  assert.equal(check({ observation: { ...observation, deployment: id(4), versions: [{ id: id(2), percentage: 100 }] } }).reason, 'BRIDGE_ALREADY_ACTIVE');
});
test('stale evidence is not sufficient', () => {
  assert.equal(check({ observation: { ...observation, atMs: nowMs - 20_001 } }).reason, 'EVIDENCE_STALE');
});
test('unknown safety state or wrong target must stop', () => {
  for (const field of ['soleWriterHeld', 'accessUnchanged', 'previewsDisabled', 'secretNamesUnchanged', 'dbCompatible']) {
    assert.equal(check({ observation: { ...observation, [field]: undefined } }).reason, 'SAFETY_UNKNOWN', field);
  }
  assert.equal(check({ observation: { ...observation, worker: 'other' } }).reason, 'TARGET_MISMATCH');
  assert.equal(check({ observation: { ...observation, accountId: 'b'.repeat(32) } }).reason, 'TARGET_MISMATCH');
  assert.equal(check({ plan: { ...plan, bridgeCompatibleWithBothAssetGenerations: false } }).reason, 'SAFETY_UNKNOWN');
});

test('failure from any other run, version, deployment or artifact cannot authorize rollback', () => {
  for (const [key, value] of [['runId', '12345:2'], ['version', id(2)], ['deployment', id(4)], ['artifactDigest', 'b'.repeat(64)]]) {
    assert.equal(check({ smoke: { ...smoke, [key]: value } }).reason, 'SMOKE_EVIDENCE_INVALID', key);
  }
});
test('smoke predating activation or newer than live snapshot is invalid', () => {
  for (const atMs of [plan.candidateActivatedAtMs - 1, nowMs + 1]) {
    assert.equal(check({ smoke: { ...smoke, atMs } }).reason, 'SMOKE_EVIDENCE_INVALID');
  }
});
test('malformed invocation or missing independent expected account stops', () => {
  assert.equal(decide(null).reason, 'TARGET_MISMATCH');
  assert.equal(check({}, {}).reason, 'TARGET_MISMATCH');
});
test('unknown new deployment of the bridge is not called a verified rollback', () => {
  assert.equal(check({ observation: { ...observation, deployment: id(99), versions: [{ id: id(2), percentage: 100 }] } }).reason, 'DEPLOYMENT_DRIFT');
});
