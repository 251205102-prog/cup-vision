'use strict';

const host='cup-vision-staging.unkn0wn-games.workers.dev';
const access='fragrant-snowflake-b0d7.cloudflareaccess.com';
const paths=Object.freeze(['/','/account.js','/privacy.html']);

function classify(status,location) {
  if (status>=200 && status<300) return 'unexpected-public-response';
  if (status===401 || status===403) return 'denied-but-policy-unconfirmed';
  if (![302,303,307].includes(status)) return 'unexpected-status';
  try {
    const url=new URL(location);
    if (url.protocol==='https:' && url.hostname===access && !url.port &&
        !url.username && !url.password && url.pathname==='/cdn-cgi/access/login/'+host)
      return 'expected-access';
  } catch {}
  return 'unexpected-redirect';
}

async function inspect(fetcher=fetch) {
  const result=[];
  for (const path of paths) {
    try {
      const response=await fetcher('https://'+host+path,{
        method:'GET',redirect:'manual',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(12000)
      });
      result.push({path,status:response.status,result:classify(response.status,response.headers.get('location'))});
      if (response.body) await response.body.cancel().catch(()=>{});
    } catch {
      result.push({path,status:null,result:'connection-unverified'});
    }
  }
  return result;
}

if (require.main===module) {
  if (process.argv.length!==3 || process.argv[2]!=='--staging-only' || process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') {
    console.error('STOP: expected --staging-only with TLS verification enabled.');
    process.exitCode=1;
  } else inspect().then(result=>{
    for (const entry of result) console.log(entry.path,entry.status ?? 'n/a',entry.result);
    if (result.some(entry=>entry.result!=='expected-access')) process.exitCode=1;
  });
}
module.exports={classify,inspect};
