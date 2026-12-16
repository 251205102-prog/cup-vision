'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const { generateKeyPairSync,privateDecrypt,constants }=require('node:crypto');
const {sealFingerprint}=require('../tools/cv14-attestation-seal.cjs');
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const pin='a'.repeat(64);
test('only randomized ciphertext leaves the trusted reader, with scoped plaintext for its recipient',()=>{
  const pem=publicKey.export({type:'spki',format:'pem'});
  const a=sealFingerprint(pin,pem), b=sealFingerprint(pin,pem);
  assert.notEqual(a,b);
  assert.equal(a.includes(pin),false);
  assert.equal(privateDecrypt({key:privateKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(a,'base64url')).toString(),'cv14-readonly:v1:'+pin);
});
test('rejects invalid pin, unsupported recipient material, and private keys',()=>{
  const pem=publicKey.export({type:'spki',format:'pem'});
  assert.throws(()=>sealFingerprint('bad',pem),/config/);
  assert.throws(()=>sealFingerprint(pin,privateKey.export({type:'pkcs8',format:'pem'})),/config/);
  const ec=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({type:'spki',format:'pem'});
  assert.throws(()=>sealFingerprint(pin,ec),/key/);
});
