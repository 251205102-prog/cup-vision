'use strict';
// Disposable GoTrue users only. Keep enrollment responses and tokens in memory.
const {createHmac,randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
function current(secret){
 const bits=[...secret.replace(/=+$/,'')].map(c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
 const key=Buffer.from(bits.match(/.{8}/g).map(x=>parseInt(x,2)));
 const counter=Buffer.alloc(8);
 counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
 const hash=createHmac('sha1',key).update(counter).digest();
 return String((hash.readUInt32BE(hash.at(-1)&15)&0x7fffffff)%1000000).padStart(6,'0');
}
function factors(auth,request){
 const enroll=s=>request(auth+'/factors',s.access_token,{factor_type:'totp',friendly_name:randomUUID(),issuer:'CUP VISION'});
 const verify=async(s,f,bad=false)=>{
   const endpoint=auth+'/factors/'+f.id;
   const {id}=await request(endpoint+'/challenge',s.access_token,{});
   const code=current(f.totp.secret);
   const result=await request(endpoint+'/verify',s.access_token,{challenge_id:id,code:bad?String((+code+1)%1000000).padStart(6,'0'):code},bad);
   if(!bad){
     assert.ok(JSON.parse(Buffer.from(result.access_token.split('.')[1],'base64url')).aal==='aal2');
     return result;
   }
 };
 return {enroll,verify};
}
module.exports={factors,current};
