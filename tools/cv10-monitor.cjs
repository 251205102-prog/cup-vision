'use strict';

const fs = require('node:fs');
const REF = 'ogoisztrzwhmkqdzoczg';
const WORKER = 'cup-vision-staging';
const CHECKS = ['access', 'db', 'realtimeStructure', 'cron'];
const STATES = new Set(['pass', 'fail', 'unverified']);
const START = Date.parse('2026-12-17T04:25:00.000Z'); // 13:25 JST
const PERIOD = 86400000;
const GRACE = 50 * 60000;
const DAYS = 7;
const MAX_INPUT = 4096;

function exact(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
function result(code, ...reasons) {
  return {status: ['pass', 'review', 'alert'][code], code, reasons};
}
function evaluate(value, now = Date.now()) {
  if (!exact(value, ['version', 'projectRef', 'worker', 'checkedAt', 'checks']) ||
      value.version !== 1 || value.projectRef !== REF || value.worker !== WORKER ||
      typeof value.checkedAt !== 'string' || !exact(value.checks, CHECKS) ||
      !CHECKS.every(k => STATES.has(value.checks[k]))) return result(2, 'invalid_attestation');
  const checked = Date.parse(value.checkedAt);
  if (!Number.isFinite(now) || !Number.isFinite(checked) ||
      new Date(checked).toISOString() !== value.checkedAt || checked > now + 5 * 60000 ||
      checked < START || checked >= START + DAYS * PERIOD) return result(2, 'invalid_checked_at');

  // Require yesterday's run before today's grace expires; a preflight cannot
  // accidentally pass for today. The final run stays required after the window.
  const dueIndex = Math.min(DAYS - 1, Math.floor((now - START - GRACE) / PERIOD));
  if (dueIndex >= 0 && checked < START + PERIOD * dueIndex) return result(2, 'missing_due_heartbeat');
  const failed = CHECKS.filter(k => value.checks[k] === 'fail');
  if (failed.length) return result(2, ...failed.map(k => k + '_failed'));
  const unknown = CHECKS.filter(k => value.checks[k] === 'unverified');
  if (unknown.length) return result(1, ...unknown.map(k => k + '_unverified'));
  return result(0);
}

function readInput() {
  const buf = Buffer.alloc(MAX_INPUT + 1);
  let i = 0, n;
  while (i <= MAX_INPUT && (n = fs.readSync(0, buf, i, buf.length - i, null)) > 0) i += n;
  if (i > MAX_INPUT) throw new Error();
  return JSON.parse(buf.toString('utf8', 0, i));
}
if (require.main === module) {
  if (process.argv.length === 2) {
    console.log('SKIP: explicitly use --verify with a redacted operator attestation');
  } else {
    let response;
    try {
      response = process.argv.length === 3 && process.argv[2] === '--verify'
        ? evaluate(readInput()) : result(2, 'invalid_option');
    } catch {
      response = result(2, 'invalid_input_or_missing_heartbeat');
    }
    console.log(JSON.stringify(response));
    process.exitCode = response.code;
  }
}
module.exports = {evaluate, START, PERIOD, GRACE, DAYS};
