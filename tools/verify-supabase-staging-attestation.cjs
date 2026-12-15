'use strict';
const fs = require('node:fs');
const flags = Object.freeze([
  'schemas', 'rls', 'table_acl', 'service_acl', 'rpc_acl',
  'chat', 'realtime', 'guard', 'jobs', 'safe_default'
]);
const ref = 'ogoisztrzwhmkqdzoczg';
function main(args) {
  if (!args.length) { console.log('SKIP: staging attestation is opt-in'); return 0; }
  if (args.length !== 1 || args[0] !== '--verify') {
    console.error('FAIL: expected --verify with the sanitized JSON on stdin'); return 1;
  }
  // Only consume an operator-provided, sanitized, single-row attestation.
  // This is an offline shape/boolean check, not authentication of the input.
  let attestation;
  try { attestation = JSON.parse(fs.readFileSync(0, 'utf8')); }
  catch { console.error('FAIL: invalid attestation JSON'); return 1; }
  const fieldSet = (value, fields) =>
    !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k));
  if (!fieldSet(attestation, ['project_ref', 'checks']) || attestation.project_ref !== ref ||
      !fieldSet(attestation.checks, flags)) {
    console.error('FAIL: incorrect staging project or attestation shape'); return 1;
  }
  const failed = flags.filter(name => attestation.checks[name] !== true);
  if (failed.length) { console.error('FAIL: ' + failed.join(', ')); return 1; }
  console.log('PASS: 10 staging metadata gates; not an end-to-end test');
  return 0;
}
process.exitCode = main(process.argv.slice(2));
