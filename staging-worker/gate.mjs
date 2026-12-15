import {createRemoteJWKSet,jwtVerify} from 'jose';

const origin='https://cup-vision-staging.unkn0wn-games.workers.dev';
const restrictions={'X-Robots-Tag':'noindex, nofollow, noarchive','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'};
const deny=()=>new Response('Access required',{status:403,headers:restrictions});

// The Static Assets router does not forward ctx.access. Validate the signed
// Access assertion, including for scripts, and pass no cookies or OAuth query to ASSETS.
export function gate(headers,keys=createRemoteJWKSet){
  let jwks,team;
  return async(request,env)=>{
    try{
      const url=new URL(request.url);
      if(url.origin!==origin||!['GET','HEAD'].includes(request.method))return deny();
      const {CV_ACCESS_TEAM:slug,CV_ACCESS_AUD:audience,CV_ACCESS_EMAILS:list}=env;
      const token=request.headers.get('Cf-Access-Jwt-Assertion');
      if(!token||!slug||!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)||!list||!audience||
         !/^[0-9a-f]{64}$/.test(audience))return deny();
      const issuer='https://'+slug+'.cloudflareaccess.com';
      if(team!==slug){
        jwks=keys(new URL(issuer+'/cdn-cgi/access/certs'));
        team=slug;
      }
      const {payload}=await jwtVerify(token,jwks,{issuer,audience,algorithms:['RS256'],
        requiredClaims:['exp','iat','sub','email'],maxTokenAge:'1h'});
      if(payload.type!=='app'||typeof payload.email!=='string'||!payload.email.includes('@')||
         !list.split(',').some(s=>s.trim().toLowerCase()===payload.email.toLowerCase()))return deny();
      const path=url.pathname==='/'?'/index.html':url.pathname;
      if(!/^\/[\w./-]+\.(?:js|css|webp|html)$/.test(path))return deny();
      const asset=await env.ASSETS.fetch(new Request(origin+path,{method:request.method,redirect:'manual'}));
      if(asset.status!==200)return new Response(null,{status:404,headers:restrictions});
      const safe=new Headers(asset.headers);
      for(const [key,value] of Object.entries({...headers,...restrictions}))safe.set(key,value);
      return new Response(asset.body,{status:200,headers:safe});
    }catch{return deny();}
  };
}
