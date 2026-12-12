// Publish only the game. Fail the build on a missing local resource.
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync('index.html','utf8');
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
  fs.copyFileSync(file,dest);
}
console.log('Published',...files);
