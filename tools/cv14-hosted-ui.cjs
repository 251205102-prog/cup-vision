'use strict';
// Authenticated staging readiness only. No credentials, input automation, gameplay,
// DB access, persistent profiles, session export, or release authorization. Displays labels,
// not verified stable identities. Route filtering is not an egress/redirect security boundary.
const STAGE = 'https://cup-vision-staging.unkn0wn-games.workers.dev';
const DB = 'https://ogoisztrzwhmkqdzoczg.supabase.co';
const IDP = 'https://accounts.google.com';
const ORIGINS = new Set([STAGE,DB,IDP,'https://challenges.cloudflare.com','https://www.gstatic.com','https://ssl.gstatic.com']);
function permitted(raw, accessOrigin) {
  try { const u = new URL(raw); return !u.username && !u.password && (ORIGINS.has(u.origin) || u.origin === accessOrigin && /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(accessOrigin)); }
  catch { return false; }
}
function atStageRoot(raw) {
  try { const u = new URL(raw); return permitted(raw) && u.origin === STAGE && u.pathname === '/' && !u.search && !u.hash; }
  catch { return false; }
}
async function readiness(browser,{handoff,expectedHtmlSha256,expectedIdentityLabels,accessOrigin}={}) {
  const validLabel = x => typeof x === 'string' && /^CV[A-Z0-9_-]{3,24}$/.test(x);
  if (typeof handoff !== 'function' || !/^[a-f0-9]{64}$/.test(expectedHtmlSha256 ?? '') ||
      !Array.isArray(expectedIdentityLabels) || expectedIdentityLabels.length !== 2 ||
      !expectedIdentityLabels.every(validLabel) || new Set(expectedIdentityLabels).size !== 2)
    return {status:'BLOCKED',reason:'INVALID_PLAN'};
  const {createHash}=require('node:crypto');
  const contexts=[];
  try {
    for (const [i,viewport] of [{width:1280,height:840},{width:390,height:844}].entries()) {
      const context = await browser.newContext({viewport,hasTouch:i===1,isMobile:i===1,serviceWorkers:'block',acceptDownloads:false});
      contexts.push(context);
      await context.route('**/*',route=>permitted(route.request().url(),accessOrigin) ? route.continue() : route.abort());
      await context.routeWebSocket('**/*',ws=>{
        try {
          if(new URL(ws.url()).origin === DB.replace('https:', 'wss:')) { ws.connectToServer(); return; }
        } catch {}
        ws.close();
      });
      const p=await context.newPage();
      await p.goto(STAGE+'/',{waitUntil:'domcontentloaded',timeout:20000});
      // Caller pauses for owner-operated regular login, not supplying credentials to code.
      await handoff(p,i);
      if(!atStageRoot(p.url())) return {status:'BLOCKED',reason:'WRONG_PAGE_OR_AUTH_PENDING'};
      const r=await p.reload({waitUntil:'domcontentloaded',timeout:20000});
      if(!r || !r.ok() || !atStageRoot(r.url()) || !atStageRoot(p.url()))
        return {status:'BLOCKED',reason:'STAGE_RELOAD_NOT_VERIFIED'};
      if(createHash('sha256').update(await r.body()).digest('hex')!==expectedHtmlSha256)
        return {status:'BLOCKED',reason:'HTML_DIGEST_MISMATCH'};
      const profile=p.locator('#accountOpen:not([disabled]) #playerName');
      await profile.waitFor({state:'visible',timeout:8000});
      if (await profile.count() !== 1 || (await profile.textContent({timeout:8000}))?.trim() !== expectedIdentityLabels[i]) {
        return {status:'BLOCKED',reason:'ACCOUNT_LABEL_MISMATCH'};
      }
      if(!atStageRoot(p.url())) return {status:'BLOCKED',reason:'WRONG_PAGE_OR_AUTH_PENDING'};
    }
    return {status:'OBSERVED',scope:'TWO_STAGE_UI_ACCOUNT_LABELS_AND_HTML_ONLY',dbVerified:false,gameplayVerified:false,releaseApproved:false};
  } catch { return {status:'BLOCKED',reason:'BROWSER_OR_IDENTITY_CHECK_FAILED'}; }
  finally { await Promise.allSettled(contexts.map(c=>c.close())); }
}
module.exports={readiness,permitted,atStageRoot};
