'use strict';

const { verifyCloudflareStagingCredential, discoverCloudflareStagingDeploymentFingerprint } = require('./cloudflare-staging-auth.cjs');
const repo='251205102-prog/cup-vision';
const ref='refs/heads/staging-control';
const workflow=repo+'/.github/workflows/cv14-staging-control.yml@'+ref;

async function main(env, verify=verifyCloudflareStagingCredential, discover=discoverCloudflareStagingDeploymentFingerprint) {
  if(env?.GITHUB_ACTIONS!=='true'||env.GITHUB_EVENT_NAME!=='push'||
      env.GITHUB_REPOSITORY!==repo||env.GITHUB_REF!==ref||env.GITHUB_REF_PROTECTED!=='true'||
      env.GITHUB_WORKFLOW_REF!==workflow||typeof env.GITHUB_SHA!=='string'||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA)||env.GITHUB_WORKFLOW_SHA!==env.GITHUB_SHA)
    return {stage:'config',code:'UNTRUSTED_WORKFLOW',ok:false};
  if(env.CV14_STAGING_AUTH_ENABLED!=='true')return {stage:'config',code:'ENABLED_FLAG_REQUIRED',ok:false};
  // The fixed verifier is read-only. No other build or dependencies consume this secret.
  const params={
    accountId:env.CV14_STAGING_CF_ACCOUNT_ID, token:env.CV14_STAGING_CF_TOKEN,
    expectedVersionId:env.CV14_STAGING_ACTIVE_VERSION, expectedDeploymentId:env.CV14_STAGING_ACTIVE_DEPLOYMENT
  };
  if (env.CV14_STAGING_MODE==='discover') {
    const r=await discover(params);
    if(r?.readOnly===true && r.code==='STAGING_DEPLOYMENT_FINGERPRINT_DISCOVERED' &&
        typeof r.fingerprint==='string' && /^[a-f0-9]{64}$/.test(r.fingerprint) && !Object.hasOwn(r,'ok')) {
      if(env.CV14_ATTESTATION_PUBLIC_KEY) {
        try {
          const {sealFingerprint}=require('./cv14-attestation-seal.cjs');
          const sealed=sealFingerprint(r.fingerprint,env.CV14_ATTESTATION_PUBLIC_KEY);
          return {stage:'deployment',code:'STAGING_ACTIVE_VERSION_DISCOVERED_READ_ONLY',readOnly:true,sealed};
        } catch {
          return {stage:'config',code:'ATTESTATION_RECIPIENT_INVALID',ok:false};
        }
      }
      return {stage:'deployment',code:'STAGING_ACTIVE_VERSION_DISCOVERED_READ_ONLY',readOnly:true};
    }
    if(r?.ok===false && ['config','token','deployment'].includes(r.stage) &&
        typeof r.code==='string' && /^[A-Z_]{1,50}$/.test(r.code)) return {stage:r.stage,code:r.code,ok:false};
    return {stage:'internal',code:'DISCOVERY_UNVERIFIED',ok:false};
  }
  if(env.CV14_STAGING_MODE!==undefined && env.CV14_STAGING_MODE!=='exact')
    return {stage:'config',code:'MODE_UNSUPPORTED',ok:false};
  return verify(params);
}
if(require.main===module) main(process.env).then(r=>{
  process.stdout.write(JSON.stringify(r)+'\n');process.exitCode=(r.ok===true || r.readOnly===true && r.code==='STAGING_ACTIVE_VERSION_DISCOVERED_READ_ONLY')?0:2;
}).catch(()=>{
  process.stdout.write('{"stage":"internal","code":"CHECK_INCOMPLETE","ok":false}\n');process.exitCode=2;
});
module.exports={main};
