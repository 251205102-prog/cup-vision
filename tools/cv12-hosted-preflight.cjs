'use strict';
const STAGE = 'https://cup-vision-staging.unkn0wn-games.workers.dev/';
const PREFLIGHT = Object.freeze({
  mode: 'offline',
  stage: STAGE,
  access: 'https://fragrant-snowflake-b0d7.cloudflareaccess.com',
  supabase: 'https://ogoisztrzwhmkqdzoczg.supabase.co',
  contexts: 2,
  ephemeral: true,
  ownerHandoff: true,
  distinctGameAccounts: true,
  recordCredentialsOrSessions: false,
  performMatch: false
});
function validate(plan) {
  return plan !== null && typeof plan === 'object' && !Array.isArray(plan) &&
    Object.keys(plan).length === Object.keys(PREFLIGHT).length &&
    Object.entries(PREFLIGHT).every(([key, value]) => Object.hasOwn(plan, key) && plan[key] === value);
}
if (require.main === module) {
  if (process.argv.length === 3 && process.argv[2] === '--print-offline-manifest') {
    console.log(JSON.stringify(PREFLIGHT, null, 2));
  } else {
    console.error('STOP: No hosted runner attached. Use --print-offline-manifest for the offline plan only.');
    process.exitCode = 1;
  }
}
module.exports = { PREFLIGHT, validate };
