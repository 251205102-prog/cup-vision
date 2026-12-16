'use strict';
const { constants, createPublicKey, publicEncrypt }=require('node:crypto');
function sealFingerprint(fingerprint, pem){
  if(typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint)||
      typeof pem!=='string'||pem.length>4096||!pem.startsWith('-----BEGIN PUBLIC KEY-----\n')||
      !pem.trimEnd().endsWith('-----END PUBLIC KEY-----'))throw Error('attestation config');
  const key=createPublicKey(pem);
  const bits=key.asymmetricKeyDetails?.modulusLength;
  if(key.asymmetricKeyType!=='rsa'||!Number.isInteger(bits)||bits<2048||bits>4096)throw Error('attestation key');
  return publicEncrypt({key,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},
    Buffer.from('cv14-readonly:v1:'+fingerprint,'ascii')).toString('base64url');
}
module.exports={sealFingerprint};
