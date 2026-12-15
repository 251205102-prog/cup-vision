'use strict';
const {execFileSync}=require('node:child_process');
const {readFileSync,lstatSync}=require('node:fs');
const names=execFileSync('git',['ls-files','-z']).toString().split('\0').filter(Boolean);
const rules=[
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[a-zA-Z0-9]{36,}|github_pat_[a-zA-Z0-9_]{50,}|sb_secret_[a-zA-Z0-9_-]{24,})\b/,
  /\b(?:postgres(?:ql)?):\/\/[^\s/@]+:[^\s/@]+@[^\s/]+\.supabase\.co\b/i
];
let hits=0;
for(const name of names){
  if(/(?:^|\/)\.env(?:\.(?!example$|sample$|template$)[^/]+)?$|\.(?:pem|p12|pfx|backup|dump)$/i.test(name)){
    hits++;
    continue;
  }
  if(!lstatSync(name).isFile())continue;
  if(rules.some(r=>r.test(readFileSync(name,'utf8'))))hits++;
}
if(hits){
  console.error('Possible unsafe tracked credentials/backup files: '+hits+'. Investigate locally without copying findings.');
  process.exitCode=1;
}else console.log('Tracked-file credential patterns: none found.');
