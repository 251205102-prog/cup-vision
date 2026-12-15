import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair,SignJWT} from 'jose';
import {gate} from './gate.mjs';

test('deny unauthenticated access to every asset, including login and scripts',async()=>{
  const origin='https://cup-vision-staging.unkn0wn-games.workers.dev';
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const other=await generateKeyPair('RS256');
  const email='tester@example.invalid',issuer='https://example.cloudflareaccess.com',aud='a'.repeat(64);
  const sign=(fields={},key=privateKey)=>new SignJWT({email,type:'app',iss:issuer,sub:'test',aud:[aud],
      exp:Math.floor(Date.now()/1000)+90,...fields}).setProtectedHeader({alg:'RS256'}).setIssuedAt().sign(key);
  const handler=gate({'Content-Security-Policy':"default-src 'self'"},url=>{
    assert.equal(url.href,issuer+'/cdn-cgi/access/certs');
    return publicKey;
  });
  let hits=0;
  const env={CV_ACCESS_TEAM:'example',CV_ACCESS_AUD:aud,CV_ACCESS_EMAILS:email,ASSETS:{
    async fetch(req){
      hits++;
      assert.equal(req.url,origin+'/index.html');
      assert.equal([...req.headers].length,0);
      return new Response('ok');
    }
  }};
  const run=(jwt,path='/?code=synthetic',settings=env,host=origin)=>handler(new Request(host+path,
    {headers:{'Cf-Access-Jwt-Assertion':jwt,cookie:'test','Cf-Access-Authenticated-User-Email':email}}),settings);
  const valid=await sign();
  for(const path of ['/','/account.js','/about.html','/assets/tower.webp'])
    assert.equal((await run('',path)).status,403);
  for(const token of ['invalid',await sign({exp:1}),await sign({email:'other@example.invalid'}),
    await sign({iss:'https://another.invalid'}),await sign({aud:'b'.repeat(64)}),
    await sign({type:'service'}),await sign({},other.privateKey)])assert.equal((await run(token)).status,403);
  for(const key of ['CV_ACCESS_EMAILS','CV_ACCESS_AUD','CV_ACCESS_TEAM'])
    assert.equal((await run(valid,'/',{...env,[key]:undefined})).status,403);
  assert.equal((await run(valid,'/',env,'https://preview.example.invalid')).status,403);
  assert.equal((await run(valid,'/worker-headers.json')).status,403);
  assert.equal(hits,0);
  const ok=await run(valid);
  assert.equal(ok.status,200);
  assert.equal(hits,1);
  assert.match(ok.headers.get('x-robots-tag'),/noindex/);
  assert.match(ok.headers.get('cache-control'),/no-store/);
  assert.equal(ok.headers.get('content-security-policy'),"default-src 'self'");
});
