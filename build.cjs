// Publish only the game. Fail the build on a missing local resource.
const fs = require('node:fs');
const path = require('node:path');
let html = fs.readFileSync('index.html','utf8');
if (process.env.CV_TEST_TOOLS === '1') {
  html = html.replace('<!-- TEST_TOOLS_SCRIPT -->','<script src="test-tools.js"></script>')
    .replace('// TEST_TOOLS_INIT',`rankReady.then(() => {
        if (RankedService.backend !== 'supabase') return;
        return initTestTools({
          uid:RankedService.profile.userId, rpc:chatRpc, openPanel, byId, solo, updateBestBadges,
          primary:!IS_AUTOSEARCH_TAB, rankStorage, keys:{
            cpu:[cpuRecordKey], vision:[HS_NORMAL_KEY,HS_HAZARD_KEY,LEGACY_HS_KEY],
            ranked:[RANK_PROFILE_KEY,RANK_SETTLED_KEY,RANK_ACTIVE_KEY]
          }
        });
      }).catch(()=>console.warn('テスト機能を初期化できませんでした。'));`);
} else {
  // Do not leave a previous test build's script in the Worker assets.
  fs.rmSync(path.join('dist','test-tools.js'),{force:true});
}
const files = new Set(['index.html']);
for (const [,src] of html.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)="([^"]+)"/gi)) {
  if (/^(?:https?:|data:)/i.test(src)) continue;
  if (!/^(?:assets\/[\w.-]+\.webp|[\w.-]+\.(?:js|css))$/.test(src))
    throw Error('Unexpected static resource: '+src);
  files.add(src);
}
for (const file of files) {
  const dest = path.join('dist',file);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  if (file==='index.html') fs.writeFileSync(dest,html);
  else fs.copyFileSync(file,dest);
}
console.log('Published',...files);
