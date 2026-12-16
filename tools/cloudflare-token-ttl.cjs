'use strict';
const sevenDays=7*24*60*60*1000;
const failure='AUTH_FAILURE';
// Accept only Cloudflare's account-token verification response. Never infer
// expiry from an HTTP status, disabled token, unexpected body or request error.
function timestamp(value){
  if(typeof value!=='string')return NaN;
  value=value.replace(/\+00:00$/,'Z');
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))return NaN;
  const ms=Date.parse(value);
  return Number.isSafeInteger(ms)&&new Date(ms).toISOString().slice(0,19)===value.slice(0,19)?ms:NaN;
}
function classify(status,body,now){
  if(status!==200||body?.success!==true||!Number.isSafeInteger(now)||now<0)return failure;
  const result=body.result, ms=timestamp(result?.expires_on);
  const notBefore=result?.not_before==null ? 0 : timestamp(result.not_before);
  if(!Number.isFinite(ms)||!Number.isFinite(notBefore)||notBefore>now)return failure;
  if(result.status==='expired')return 'EXPIRED';
  if(result.status!=='active')return failure;
  if(ms<=now)return 'EXPIRED';
  return ms-now<=sevenDays?'EXPIRING_SOON':'AUTH_OK';
}
async function readBounded(res){
  const rdr=res.body?.getReader();
  if(!rdr)throw Error('body');
  let size=0; const parts=[];
  try {
    for(;;){
      const {value,done}=await rdr.read();if(done)break;
      size+=value.byteLength;if(size>65536)throw Error('limit');
      parts.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
  }catch(error){void rdr.cancel().catch(()=>{});throw error;}
  finally{rdr.releaseLock();}
}
async function verify(account,token,request=fetch,now=Date.now){
  if(typeof account!=='string'||!/^[0-9a-f]{32}$/.test(account)||
    typeof token!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(token))return failure;
  try{
    const res=await request('https://api.cloudflare.com/client/v4/accounts/'+account+'/tokens/verify',{
      method:'GET',redirect:'error',cache:'no-store',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)
    });
    if(res.status!==200)return failure;
    return classify(res.status,await readBounded(res),now());
  }catch{return failure;}
}
if(require.main===module){
  verify(process.env.CV_CF_ACCOUNT_ID,process.env.CV_CF_STAGING_TOKEN).then(status=>{
    console.log(status);
    if(status!=='AUTH_OK')process.exitCode=1;
  });
}
module.exports={classify,verify};
