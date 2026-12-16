'use strict';

const { verifyCloudflareStagingCredential } = require('./cloudflare-staging-auth.cjs');
const repo='251205102-prog/cup-vision';
const ref='refs/heads/staging-control';
const workflow=repo+'/.github/workflows/cv14-staging-control.yml@'+ref;

async function main(env, verify=verifyCloudflareStagingCredential) {
  if(env?.GITHUB_ACTIONS!=='true'||env.GITHUB_EVENT_NAME!=='push'||
      env.GITHUB_REPOSITORY!==repo||env.GITHUB_REF!==ref||env.GITHUB_REF_PROTECTED!=='true'||
      env.GITHUB_WORKFLOW_REF!==workflow||typeof env.GITHUB_SHA!=='string'||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA)||env.GITHUB_WORKFLOW_SHA!==env.GITHUB_SHA)
    return {stage:'config',code:'UNTRUSTED_WORKFLOW',ok:false};
  if(env.CV14_STAGING_AUTH_ENABLED!=='true')return {stage:'config',code:'ENABLED_FLAG_REQUIRED',ok:false};
  // The fixed verifier is read-only. No other build or dependencies consume this secret.
  const v=await verify({
    accountId:env.CV14_STAGING_CF_ACCOUNT_ID, token:env.CV14_STAGING_CF_TOKEN,
    expectedVersionId:env.CV14_STAGING_ACTIVE_VERSION, expectedDeploymentId:env.CV14_STAGING_ACTIVE_DEPLOYMENT
  });
  return v;
}
if(require.main===module) main(process.env).then(r=>{
  process.stdout.write(JSON.stringify(r)+'\n');process.exitCode=r.ok?0:2;
}).catch(()=>{
  process.stdout.write('{"stage":"internal","code":"CHECK_INCOMPLETE","ok":false}\n');process.exitCode=2;
});
module.exports={main};
