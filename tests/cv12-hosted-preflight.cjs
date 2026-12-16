'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {PREFLIGHT, validate} = require('../tools/cv12-hosted-preflight.cjs');
test('accepts only the exact offline plan', () => assert.ok(validate({...PREFLIGHT})));
for (const [key, value] of Object.entries({
  mode: 'hosted', stage: PREFLIGHT.stage + '?x=1', supabase: 'https://example.com', access: 'https://example.com',
  contexts: 1, ephemeral: false, ownerHandoff: false, distinctGameAccounts: false,
  recordCredentialsOrSessions: true, performMatch: true, password: 'placeholder'
})) test('rejects altered plan field ' + key, () =>
  assert.equal(validate({...PREFLIGHT, [key]: value}), false));
