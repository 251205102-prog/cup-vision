// Only these public build settings may be interpolated into HTML.
const fs=require('node:fs');
const escapeText=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&#39;');
const info={
  about:['ゲーム紹介','ABOUT','コップを目で追い、ボールの行方を見抜く無料ブラウザゲーム。'],
  terms:['利用規約','TERMS','アカウントの管理、公平に遊ぶためのルール、サービス利用上の注意をまとめています。'],
  privacy:['プライバシーポリシー','PRIVACY','ゲームで扱う情報、保存期間、外部サービス、開示や削除の相談方法をご案内します。'],
  contact:['お問い合わせ','CONTACT','不具合やアカウントのお困りごと、個人情報に関するご相談はこちらから。']
};
module.exports=function pages(index){
  const edition=index.match(/id="termsGate" data-version="([0-9]+\.[0-9]+)"/)?.[1];
  if(!edition)throw Error('Missing terms version');
  const email=(process.env.CV_CONTACT_EMAIL||'').trim();
  if(email && (email.length>254 || !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(email)))
    throw Error('Invalid public CV_CONTACT_EMAIL');
  const fields=[['運営者','CV_OPERATOR_NAME'],['住所','CV_OPERATOR_ADDRESS'],['代表者','CV_OPERATOR_REPRESENTATIVE']];
  const operator=fields.map(([name,key])=>{
    const value=(process.env[key]||'').trim();
    return value?'<dt>'+name+'</dt><dd>'+escapeText(value)+'</dd>':'';
  }).join('');
  const contact=email?`<p>次のメールアドレスで受け付けます。リンクを押すとメールアプリが開きます。内容を確認し、ご自身で送信してください。</p>
    <a class="mail" href="mailto:${email}">${email} ↗</a>`:
    '<p class="notice"><strong>現在、窓口は準備中です。</strong> 送信先はまだ設定されていません。このページからメールの送信や請求の受付はできません。</p>';
  const logo='<a href="/about.html" class="brand"><svg viewBox="0 0 48 38" aria-hidden="true"><path d="M0 19 12 5 21 2 11 16 24 30 40 12 46 19 35 32Z M9 15 23 2 34 5 40 11 35 17 29 10 22 9 14 20Z"/><circle cx="24" cy="18" r="6"/></svg>CUP <em>VISION</em></a>';
  const result=new Map();
  for(const [key,[title,label,summary]] of Object.entries(info)){
    const file=key+'.html';
    const links=Object.entries(info).map(([id,[name]])=>
      `<a href="/${id}.html"${key===id?' aria-current="page"':''}>${name}</a>`).join('');
    const content=fs.readFileSync(file,'utf8').replace('<!-- CONTACT -->',()=>contact)
      .replace('<!-- OPERATOR -->',()=>operator?`<dl>${operator}</dl>`:'<p>運営者の氏名または名称・住所などの公開情報は準備中です。</p>');
    const sections=Array.from(content.matchAll(/<section id="([a-z-]+)">\s*<h2>([^<]+)<\/h2>/g));
    const toc=sections.map(([,id,t],i)=>`<a href="#${id}"><span>${String(i+1).padStart(2,'0')}</span>${t}</a>`).join('');
    const main=key==='about'?content:`<div class="intro"><small>${label}${key==='terms'?'　/　Ver. '+edition:''}</small>
      <h1>${title}</h1><p>${summary}</p></div>
      <div class="layout"><aside><details open><summary>このページの内容</summary>${toc}</details></aside>
      <article>${content}</article></div>`;
    result.set(file,`<!doctype html>
<html lang="ja"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} | CUP VISION</title><meta name="description" content="${summary}">
<script src="/public.js"></script><link rel="stylesheet" href="/public.css">
</head><body id="top">
<a class="skip" href="#main">本文へ</a>
<header><div class="wrap"><div class="bar">${logo}
<button id="mode" hidden type="button"></button><a class="play" href="/">ゲームへ <span aria-hidden="true">↗</span></a></div>
<nav aria-label="公開情報">${links}</nav></div></header>
<main class="wrap ${key}" id="main">${main}</main>
<footer><div class="wrap"><a href="#top">ページ上部へ ↑</a><nav aria-label="関連ページ">${links}</nav></div></footer>
</body></html>`);
  }
  return result;
};
