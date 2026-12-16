'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {spawnSync} = require('node:child_process');
const {join} = require('node:path');
const {evaluate, START:s, PERIOD:p, GRACE:g, DAYS} = require('../tools/cv10-monitor.cjs');
const at = t => new Date(t).toISOString();
const a = (time=s) => ({version:1,projectRef:'ogoisztrzwhmkqdzoczg',worker:'cup-vision-staging',
  checkedAt:at(time),checks:{access:'pass',db:'pass',realtimeStructure:'pass',cron:'pass'}});
const cli = join(__dirname, '../tools/cv10-monitor.cjs');
test('valid redacted attestation', () => assert.deepEqual(evaluate(a(),s+1000),{status:'pass',code:0,reasons:[]}));
test('reject wrong targets and extra payloads', () => {
  for (const x of [{worker:'cup-vision'},{projectRef:'other'},{apiKey:'LEAK-ME'},{version:2}])
    assert.deepEqual(evaluate({...a(),...x},s).reasons,['invalid_attestation']);
});
test('unverified is review; any failure is alert', () => {
  const x=a(); x.checks.db='unverified';
  assert.deepEqual(evaluate(x,s).reasons,['db_unverified']);
  x.checks.access='fail';
  assert.deepEqual(evaluate(x,s).reasons,['access_failed']);
});
test('requires operator cadence and independently detects stale heartbeat after grace', () => {
  assert.equal(evaluate(a(),s+p+g-1).code,0);
  assert.deepEqual(evaluate(a(),s+p+g).reasons,['missing_due_heartbeat']);
  assert.equal(evaluate(a(s+p),s+p+g).code,0);
});
test('future and pre-window heartbeats cannot suppress a missing run', () => {
  for (const x of [a(s+3600000),a(s-p),{...a(),checkedAt:'2026-12-17T13:25:00+09:00'}])
    assert.deepEqual(evaluate(x,s).reasons,['invalid_checked_at']);
});
test('must complete day seven; eight-day input is not accepted', () => {
  assert.equal(evaluate(a(s+(DAYS-1)*p),s+(DAYS+1)*p).code,0);
  assert.deepEqual(evaluate(a(s+(DAYS-2)*p),s+(DAYS+1)*p).reasons,['missing_due_heartbeat']);
  assert.deepEqual(evaluate(a(s+DAYS*p),s+DAYS*p).reasons,['invalid_checked_at']);
});
test('CLI default is skipped; missing, malformed and oversized data fail closed without echo', () => {
  const run = (args,input) => spawnSync(process.execPath,[cli,...args],{encoding:'utf8',input});
  const skip=run([],'LEAK-ME'); assert.equal(skip.status,0); assert.match(skip.stdout,/SKIP/);
  for (const x of ['', 'LEAK-ME', 'LEAK-ME'.repeat(1000)]) {
    const f=run(['--verify'],x);
    assert.equal(f.status,2); assert.match(f.stdout,/invalid_input_or_missing_heartbeat/);
    assert.doesNotMatch(f.stdout+f.stderr,/LEAK-ME/);
  }
});
