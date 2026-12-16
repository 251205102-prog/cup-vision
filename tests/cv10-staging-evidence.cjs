'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('../tools/cv10-staging-evidence.cjs');

const NOW = Date.parse('2026-12-17T06:00:00.000Z');
const SHA = 'a'.repeat(40);
function fixture() {
  return {
    schema: 1, host: 'cup-vision-staging.unkn0wn-games.workers.dev',
    ref: 'ogoisztrzwhmkqdzoczg', branch: 'feature/controlled-erasure',
    sha: SHA, observedAt: new Date(NOW - 1000).toISOString(),
    activeVersionId: 'aaaaaaaa-0000-0000-0000-000000000000',
    rollback: { versionId: 'bbbbbbbb-0000-0000-0000-000000000000',
      scopeAndProtectionReviewed: true, deployable: true },
    policy: { allTraffic: true, individualAllowlist: true, noBypass: true, sessionSeconds: 3600,
      workerFirst: true, noPreview: true, stagingOnlyRoute: true,
      secretNames: ['CV_ACCESS_AUD', 'CV_ACCESS_EMAILS', 'CV_ACCESS_TEAM'] },
    routes: ['/', '/account.js', '/privacy.html'].map(path => ({
      path, status: 302, accessRedirectHost: 'fragrant-snowflake-b0d7.cloudflareaccess.com', exactAccessLogin: true
    })),
    auth: { allowedLoginAndGame: true, signedInStageOnly: true, turnstileGuest: true }
  };
}
test('accepts the complete synthetic evidence shape; checks the expected SHA independently', () => {
  assert.equal(validate(fixture(), SHA, NOW), null);
  assert.equal(validate(fixture(), 'b'.repeat(40), NOW), 'scope');
  assert.equal(validate(fixture(), 'abcdef', NOW), 'reviewed-sha');
});
const failures = [
  ['scope', e => { e.host += '.example.com'; }],
  ['scope', e => { e.ref = 'another-project'; }],
  ['scope', e => { e.token = 'should not be present'; }],
  ['freshness', e => { e.observedAt = new Date(NOW + 1).toISOString(); }],
  ['freshness', e => { e.observedAt = new Date(NOW - 1_800_001).toISOString(); }],
  ['rollback', e => { e.rollback.versionId = e.activeVersionId; }],
  ['rollback', e => { e.rollback.scopeAndProtectionReviewed = false; }],
  ['access-policy', e => { e.policy.noPreview = false; }],
  ['access-policy', e => { e.policy.sessionSeconds = 3601; }],
  ['access-policy', e => { e.policy.secretNames.pop(); }],
  ['anonymous-routes', e => { e.routes[1].status = 200; }],
  ['anonymous-routes', e => { e.routes[2].exactAccessLogin = false; }],
  ['authorized-smoke', e => { e.auth.turnstileGuest = false; }]
];
for (const [code, mutate] of failures) {
  test('rejects ' + code + ' evidence #' + failures.indexOf(failures.find(x => x[1] === mutate)), () => {
    const e = fixture();
    mutate(e);
    assert.equal(validate(e, SHA, NOW), code);
  });
}
