'use strict';

const fs = require('node:fs');
const HOST = 'cup-vision-staging.unkn0wn-games.workers.dev';
const TEAM = 'fragrant-snowflake-b0d7.cloudflareaccess.com';
const REF = 'ogoisztrzwhmkqdzoczg';
const PATHS = ['/', '/account.js', '/privacy.html'];
const SECRETS = ['CV_ACCESS_AUD', 'CV_ACCESS_EMAILS', 'CV_ACCESS_TEAM'];
const SHA = /^[0-9a-f]{40}$/;
const VERSION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const shape = (value, keys) => value && typeof value === 'object' &&
  !Array.isArray(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const exactArray = (value, expected) => Array.isArray(value) &&
  value.length === expected.length && value.every((entry, index) => entry === expected[index]);
const isId = value => typeof value === 'string' && VERSION.test(value);

function validate(e, expectedSha, now = Date.now()) {
  if (typeof expectedSha !== 'string' || !SHA.test(expectedSha)) return 'reviewed-sha';
  if (!shape(e, ['schema', 'host', 'ref', 'branch', 'sha', 'observedAt',
    'activeVersionId', 'rollback', 'policy', 'routes', 'auth']) ||
      e.schema !== 1 || e.host !== HOST || e.ref !== REF ||
      e.branch !== 'feature/controlled-erasure' || e.sha !== expectedSha) return 'scope';
  if (typeof e.observedAt !== 'string') return 'freshness';
  const observed = Date.parse(e.observedAt);
  if (!Number.isFinite(observed) || new Date(observed).toISOString() !== e.observedAt ||
      observed > now || now - observed > 30 * 60_000) return 'freshness';
  if (!isId(e.activeVersionId) ||
      !shape(e.rollback, ['versionId', 'scopeAndProtectionReviewed', 'deployable']) ||
      !isId(e.rollback.versionId) || e.rollback.versionId === e.activeVersionId ||
      e.rollback.scopeAndProtectionReviewed !== true || e.rollback.deployable !== true) return 'rollback';
  if (!shape(e.policy, ['allTraffic', 'individualAllowlist', 'noBypass', 'sessionSeconds',
    'workerFirst', 'noPreview', 'stagingOnlyRoute', 'secretNames']) ||
      e.policy.allTraffic !== true || e.policy.individualAllowlist !== true ||
      e.policy.noBypass !== true || e.policy.sessionSeconds !== 3600 ||
      e.policy.workerFirst !== true || e.policy.noPreview !== true ||
      e.policy.stagingOnlyRoute !== true ||
      !exactArray(e.policy.secretNames, SECRETS)) return 'access-policy';
  if (!Array.isArray(e.routes) || e.routes.length !== PATHS.length ||
      !e.routes.every((r, i) => shape(r, ['path', 'status', 'accessRedirectHost', 'exactAccessLogin']) &&
        r.path === PATHS[i] && r.status === 302 && r.accessRedirectHost === TEAM &&
        r.exactAccessLogin === true)) return 'anonymous-routes';
  if (!shape(e.auth, ['allowedLoginAndGame', 'signedInStageOnly', 'turnstileGuest']) ||
      !Object.values(e.auth).every(result => result === true)) return 'authorized-smoke';
  return null;
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw Error();
    const fd = fs.openSync(process.argv[2], fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    let evidence;
    try {
      if (!fs.fstatSync(fd).isFile()) throw Error();
      const data = Buffer.alloc(16_385);
      const length = fs.readSync(fd, data, 0, data.length);
      if (length === data.length) throw Error();
      evidence = JSON.parse(data.toString('utf8', 0, length));
    } finally {
      fs.closeSync(fd);
    }
    const blocker = validate(evidence, process.argv[3]);
    if (blocker) {
      console.error('STOP: ' + blocker);
      process.exitCode = 1;
    } else {
      console.log('PASS: offline evidence format and safety declarations only. No live verification or deploy approval.');
    }
  } catch {
    console.error('STOP: expected a regular evidence JSON file (up to 16 KiB) and reviewed full SHA.');
    process.exitCode = 1;
  }
}
module.exports = { validate };
