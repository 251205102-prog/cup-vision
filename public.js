// Static information pages do not load the game, auth SDK, or analytics.
(()=>{
  const root=document.documentElement;
  try { if(localStorage.getItem('cv_theme')==='light')root.dataset.theme='light'; } catch {}
  document.addEventListener('DOMContentLoaded',()=>{
    const button=document.getElementById('mode');
    const label=()=>button.textContent=root.dataset.theme==='light'?'ダークに切替':'ライトに切替';
    label();button.hidden=false;
    button.onclick=()=>{
      root.dataset.theme=root.dataset.theme==='light'?'dark':'light';
      try{localStorage.setItem('cv_theme',root.dataset.theme);}catch{}
      label();
    };
    if(matchMedia('(max-width: 800px)').matches){
      document.querySelector('aside details')?.removeAttribute('open');
    }
  });
})();
