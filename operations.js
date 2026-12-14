// Loaded on demand. All access decisions, filters and limits are enforced by RPCs.
const tabs={overview:'概要',people:'ユーザー',reports:'通報',signals:'不正検知',deletions:'削除申請',analytics:'利用分析',audit:'操作履歴'};
const states={new:'未対応',checking:'確認中',resolved:'対応済み',clear:'問題なし'};
const deletionStates={pending:'受付済み',checking:'確認中',held:'保留中',ready:'消去準備完了',processing:'消去処理中',failed:'処理失敗',complete:'消去完了',cancelled:'本人取消',withdrawn:'運営取消'};
const terms={recovery_withdraw:'消去前の取消・凍結解除',recovery_reassign:'担当者の再承認',
  proposed:'第一承認済み',reapproved:'担当者変更済み',worker_dispatch:'認証消去の実行前確認',dispatch:'認証の消去確認待ち',erase_queue:'消去受付',erase_preview:'影響確認',erase_hold:'消去保留',deletion_consent:'本人の意思再確認',
  worker_claim:'作業開始',worker_purge:'戦績の切り離し',worker_verify:'消去検証',worker_fail:'作業中断',
  queued:'実行待ち',detached:'認証の消去待ち',interrupted:'中断',verified:'検証済み',busy:'対戦・精算待ち',
  protected:'権限・担当あり',storage:'保存ファイルあり',inventory:'構成未確認',preservation:'保全中',read_deletions:'削除申請の閲覧',review_deletion:'削除申請の対応',
  deletion_submit:'本人の削除申請',deletion_cancel:'本人の申請取消',repeated_exit:'退出の繰り返し',frequent_pair:'同じ相手との連戦',rapid_rp:'短時間のRP増加',
  tower_fast_streak:'タワーの連続高速回答',daily_fast_streak:'デイリーの連続高速回答',round_disputed:'双方の報告不一致',
  pair_cooldown:'同一ペアの対戦上限',score_mismatch:'得点不一致',invalid_round:'ラウンド情報の矛盾',
  review:'要確認',void:'試合無効',rejected:'受付拒否',completed:'通常決着',forfeited:'退出・切断',active:'進行中',expired:'無効',
  read_overview:'概要の閲覧',read_analytics:'利用分析の閲覧',read_people:'ユーザー一覧の閲覧',read_history:'対戦履歴の閲覧',
  read_reports:'通報の閲覧',read_signals:'検知情報の閲覧',read_audit:'操作履歴の閲覧',
  review_signals:'検知への対応',review_reports:'通報への対応',admin_insert:'管理者の登録',admin_delete:'管理者の解除',
  succeeded:'成功',failed:'失敗',running:'実行中',ok:'完了',conflict:'更新競合'};
const label=s=>terms[s] || s || '—';
const clock=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'medium'});
const time=t=>t?clock.format(new Date(t)):'—';
const num=n=>n==null?'—':Number(n).toLocaleString('ja-JP');
const paths={
  overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  people:'M15 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M3 21v-2q0-5 8-5t8 5v2 M18 5q6 4 0 7',
  reports:'M5 22V4q4-3 8 0t7 0v10q-3 3-7 0t-8 0',
  signals:'M12 2 3 6v5q0 7 9 11 9-4 9-11V6z M12 7v5m0 4v.1',
  analytics:'M3 3v18h18 M8 17v-6m5 6V5m5 12V8',
  deletions:'M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h3',
  audit:'M3 5v5h5 M3 10a9 9 0 1 1 1 7 M12 7v5l4 2',
  refresh:'M20 10a8 8 0 1 0-1 7 M20 4v6h-6',
  close:'M6 6l12 12M6 18 18 6',arrow:'M6 18 18 6 M7 6h11v11',
  live:'M2 12h5l3-8 4 16 3-8h5'
};
function icon(name){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',paths[name]);
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  svg.append(path);
  return svg;
}
function el(tag,cls,...children){
  const n=document.createElement(tag);
  if(cls) n.className=cls;
  n.append(...children.filter(child=>child!=null));
  return n;
}
const div=(cls,...kids)=>el('div',cls,...kids);
const small=s=>el('small','',s);
const card=(...kids)=>el('section','op-card',...kids);
const heading=t=>el('h3','',t);
function button(title,fn,cls='',symbol){
  const b=el('button',cls,symbol && icon(symbol),title);
  b.type='button'; b.onclick=fn;
  return b;
}
function select(title,options,value){
  const s=el('select');
  s.setAttribute('aria-label',title);
  for(const [k,t] of Object.entries(options))s.add(new Option(t,k));
  s.value=value || '';
  return s;
}
function bars(entries,max=Math.max(1,...entries.map(x=>x[1]))){
  return div('op-bars',...entries.map(([title,n])=>{
    const bar=el('span');
    bar.style.width=(100*n/max)+'%';
    return div('',title,div('op-track',bar),num(n));
  }));
}
function stats(title,entries){
  return card(heading(title),div('op-stats',...entries.map(([t,n])=>div('',small(t),el('strong','',num(n))))));
}
function table(titles,rows){
  const tr=(tag,values)=>el('tr','',...values.map(v=>el(tag,'',v??'—')));
  return div('op-scroll',el('table','',el('thead','',tr('th',titles)),el('tbody','',...rows.map(r=>tr('td',r)))));
}
function dashboard(d,go){
  const m=d.matches;
  const tiles=[
    ['people','本日の利用者',d.usage.day,'新規登録 '+num(d.new_users)+' 件','analytics'],
    ['live','本日のランク戦',m.today,'進行中 '+num(d.active.games)+' 試合','analytics'],
    ['reports','未完了の通報',d.reports.open,'確認中を含む','reports'],
    ['signals','不正検知',d.events,'保存中の延べ回数','signals']
  ];
  const jobs=card(heading('Cron 稼働状況'));
  if(!d.jobs) jobs.append(small('実行履歴を参照できません。SQL Editor で所有者と権限を確認してください。'));
  for(const j of d.jobs||[]){
    const state=j.active==null?'取得不可':j.active?'有効':'無効';
    jobs.append(div('op-line',div('',el('b','',j.name),small(state+' ・ '+(j.schedule||'—')+' ・ '+time(j.last))),
      div('op-right',el('span','op-tag '+(j.status==='succeeded'&&j.active?'ok':j.status==='failed'?'bad':''),label(j.status)),
        small(j.runs?'成功 '+j.ok+' / '+j.runs:'未集計'))));
  }
  jobs.append(small('最新20件のうち成功・失敗が確定した実行を集計'));
  const recent=card(heading('直近の不正検知'));
  for(const x of d.recent)recent.append(div('op-line',div('',el('b','',label(x.reason)),small(x.nickname||'未登録')),
    div('op-right',num(x.occurrences)+' 回',small(time(x.event_at)))));
  recent.append(small(d.recent.length?'検知は不正の確証ではありません。':'検知記録はありません。'));
  return div('op-stack',div('op-tiles',...tiles.map(([i,title,n,sub,key])=>{
    const b=button('',()=>go(key),'op-tile');
    b.append(div('op-label',icon(i),title),el('strong','',num(n)),small(sub));
    return b;
  })),
  stats('アカウント',[
    ['登録総数',d.accounts],['プロフィール',d.profiles],['直近7日',d.usage.week],['直近30日',d.usage.month],
    ['ランク戦参加中',d.active.players],
  ]),
  stats('ランク戦・対応実績',[
    ['累計試合',m.total],['通常決着',m.complete],['退出・切断',m.exits],['無効試合',m.void],
    ['新方式で完了',m.verified],['通報完了',d.reports.done]]),
  div('op-grid',jobs,recent),
  small('利用者は計測した認証IDの実数です。計測開始 '+time(d.started)+' 以降、当日を含む各期間で重複を除きます。参加中は進行中のランク戦に登録されたID数で、復帰待ちを含みます。オンライン人数は未計測です。'));
}
function analytics(d){
  const days=d.days;
  const weekday=Array(7).fill(0);
  const widths=days.slice(0,14).reverse(), max=Math.max(1,...widths.map(x=>x.visitors||0));
  for(const x of days) weekday[new Date(x.day+'T00:00:00Z').getUTCDay()]+=x.visitors||0;
  const graph=div('op-graph',...widths.map(x=>{
    const bar=el('span');
    bar.style.height=(100*(x.visitors||0)/max)+'%';
    return div('',num(x.visitors),div('',bar),x.day.slice(8)+'日');
  }));
  const devices=[['pc','PC'],['phone','スマートフォン'],['tablet','タブレット'],['unknown','不明']];
  return div('op-stack',
    card(heading('日別利用者数 ・ 直近14日'),graph),
    small('計測開始 '+time(d.started)+'。認証済みIDの1日ごとの重複を除いた件数です。実人数や同時接続数ではありません。未計測は「—」です。'),
    div('op-grid',card(heading('曜日別 ・ 延べ利用日数'),bars([...('日月火水木金土')].map((t,i)=>[t+'曜日',weekday[i]]))),
      card(heading('端末区分 ・ 延べ利用日数'),bars(devices.map(([key,t])=>[t,d.devices[key]||0])),
        small('過去30日の各日の初回申告。端末とCPU利用はクライアント申告の参考値です。'))),
    card(heading('初回利用の時間帯 ・ 延べ利用日数'),div('op-hours',...Array.from({length:4},(_,i)=>
      bars(Array.from({length:6},(_,j)=>[i*6+j+'時',d.hours[i*6+j]||0]),Math.max(1,...Object.values(d.hours)))))),
    card(heading('日別の利用状況 ・ 30日間'),
      table(['日付','利用者','新規','ランク','フレンド','CPU','Tower','デイリー'],
        days.map(x=>[x.day,...['visitors','registrations','ranked','friends','cpu','tower','daily'].map(k=>num(x[k]))])),
      small('新規は認証の作成数。ランクは登録試合、フレンドは双方の完了報告が揃った試合、CPUは開始したID数、Towerは直近7日の挑戦開始、デイリーは再挑戦込みの回数です。')));
}

export function operations(sb,entry,owner){
  const css=document.createElement('link');
  css.rel='stylesheet'; css.href='./operations.css'; document.head.append(css);
  const panel=el('dialog');
  panel.id='cvOps';
  panel.setAttribute('aria-label','運営管理');
  const title=el('h2'),updated=small(''),info=div('op-info'),body=div('op-body');
  info.setAttribute('role','status');
  const nav=el('nav');
  nav.setAttribute('aria-label','運営メニュー');
  const cache=new Map();
  let page,options,request,session=0;
  const go=(key,params={})=>{page=key;options={...params};load();};
  for(const [id,t] of Object.entries(tabs)){
    const b=button(t,()=>go(id),'',id);
    b.dataset.view=id;
    nav.append(b);
  }
  const links=div('op-links',small('使用量を確認'));
  for(const [name,href] of [['Supabase','https://supabase.com/dashboard'],['Cloudflare','https://dash.cloudflare.com/']]){
    const a=el('a','',name,icon('arrow'));
    a.href=href; a.target='_blank'; a.rel='noopener noreferrer'; links.append(a);
  }
  const refresh=button('更新',()=>load(true),'','refresh');
  const close=button('閉じる',()=>panel.close(),'','close');
  const header=el('header','',div('op-logo','CUP ',el('em','','VISION')),el('span','','運営管理'),close);
  const main=div('op-main',div('op-heading',title,updated,refresh),info,body);
  panel.append(header,div('op-shell',el('aside','',nav,links),main));
  document.body.append(panel);
  function clear(){
    session++; request?.abort(); cache.clear(); body.replaceChildren(); info.textContent=''; updated.textContent='';
    options={};
  }
  panel.onclose=clear;
  window.addEventListener('pagehide',()=>{ if(panel.open){clear();panel.close();} });
  sb.auth.onAuthStateChange?.((event,auth)=>{
    if(event==='SIGNED_OUT'||(auth?.user && auth.user.id!==owner)){clear();panel.close();entry.hidden=true;}
  });
  async function rpc(name,args,controller){
    const call=sb.rpc(name,args);
    const {data,error}=await (call.abortSignal?call.abortSignal(controller.signal):call);
    if(error)throw error;
    return data;
  }
  function failure(error){
    if(error.code==='42501'||error.message==='ops_forbidden'){
      entry.hidden=true; clear(); panel.close();
      return;
    }
    info.textContent=error.code==='PT429'?'操作が集中しています。少し待って更新してください。':
      error.message==='invalid_dates'?'日付の範囲を確認してください。':
      error.message==='case_missing'?'元の記録がありません。一覧を更新してください。':'取得または保存に失敗しました。更新して状態を確認してください。';
  }
  async function load(force=false){
    const token=++session;
    request?.abort();
    request=new AbortController();
    const view=page, active=view==='history'?'people':view;
    for(const b of nav.children)b.setAttribute('aria-current',b.dataset.view===active?'page':'false');
    title.textContent=view==='history'?'対戦履歴':view==='overview'?'運営サマリー':tabs[view];
    updated.textContent='';
    body.replaceChildren();
    info.textContent='読み込み中…';
    main.scrollTop=0;
    try{
      const last=cache.get(view);
      const cached=!force && last && Date.now()-last.at<45000;
      const response=view==='deletions'
        ?await rpc('cv_ops_deletions',{p_page:options.page??0,p_filter:options.filter??'open'},request)
        :await rpc('cv_ops_read',{p_view:cached?'check':view,p_options:options},request);
      if(token!==session || !panel.open)return;
      if(cached && !response?.authorized)throw Error();
      const result=cached?last.value:response;
      if(!cached && ['overview','analytics'].includes(view))cache.set(view,{value:result,at:Date.now()});
      updated.textContent=time(result.time)+' JST';
      info.textContent='';
      if(view==='overview')body.append(dashboard(result.data,go));
      else if(view==='analytics')body.append(analytics(result.data));
      else listing(result.data);
    }catch(e){if(token===session)failure(e);}
  }
  function filters(data){
    const f=el('form','op-filters');
    function add(title,name,control){
      control.name=name;
      control.value=options[name]||'';
      f.append(el('label','',small(title),control));
    }
    const q=el('input'); q.type='search'; q.placeholder='ニックネーム / ID'; q.maxLength=64;
    add('検索','q',q);
    if(page==='people'){
      add('対象','filter',select('対象',{'':'全アカウント',played:'対戦済み',reports:'被通報あり',signals:'検知あり'}));
      add('並び順','sort',select('並び順',{'':'新規登録順',rating:'レート順',wins:'勝利数順',name:'名前順'}));
    }else add('対応状況','filter',select('対応状況',{'':'すべて',...states}));
    if(page==='signals'){
      for(const [name,t] of [['from','開始日'],['to','終了日']]){
        const date=el('input'); date.type='date'; add(t,name,date);
      }
      const choices={'':'全種類'};
      for(const key of Object.keys(data.totals))choices[key]=label(key);
      if(options.reason)choices[options.reason]=label(options.reason);
      add('検知理由','reason',select('検知理由',choices));
    }
    const apply=el('button','op-primary','絞り込む');
    apply.type='submit'; f.append(apply);
    f.onsubmit=e=>{
      e.preventDefault();
      const params=Object.fromEntries(new FormData(f));
      if(options.player)params.player=options.player;
      go(page,params);
    };
    body.append(f);
  }
  function user(x){
    const daily=x.daily;
    const summary=[['レート',x.rating==null?'—':num(x.rating)+' RP'],
      ['勝 / 敗 / 分',[x.wins,x.losses,x.draws].map(num).join(' / ')],
      ['連勝 / 最高',num(x.current_streak)+' / '+num(x.best_streak)],['Tower',num(x.tower)+'階'],
      ['スキン',num(x.skins)],['通報 / 検知',num(x.reports)+' / '+num(x.signals)]];
    const open=key=>()=>go(key,{player:x.id});
    return card(div('op-line',div('',heading(x.nickname||'プロフィール未登録'),small(x.id)),
      button('対戦履歴',open('history'))),
      div('op-stats',...summary.map(([k,v])=>div('',small(k),el('b','',v)))),
      small('登録 '+time(x.created_at)+'　最終利用の記録 '+(x.last_activity ? x.last_activity.slice(0,13).replace('T',' ')+'時台':'なし')),
      div('op-line',small('直近のデイリー　'+(daily?daily.day+' ・ '+daily.attempts+'回 ・ '+(daily.hits==null?'記録なし':daily.hits+'/10　'+(daily.ms/1000).toFixed(3)+'秒'):'なし')),
        div('op-actions',button('関連通報',open('reports')),button('検知',open('signals')))));
  }
  function review(x){
    const report=page==='reports';
    const head=div('op-line',div('',heading(report?'対象　'+(x.nickname||'未登録'):label(x.reason)),small(time(x.event_at))),
      el('span','op-tag '+(x.state==='new'?'warn':'ok'),states[x.state]));
    const c=card(head,small((report?'対象者':'対象　'+(x.nickname||'未登録'))+'　'+x.actor));
    if(report){
      c.append(div('op-message',x.body),small('通報者　'+(x.source_name||'未登録')+'　'+x.reporter),
        small('対象者の過去の被通報　'+x.prior+'件'));
    }else{
      if(x.changed && Date.parse(x.event_at)>Date.parse(x.changed))
        c.append(div('op-warning','前回の対応後にも検知されています。'));
      c.append(div('op-message',x.reason+'　× '+num(x.occurrences)+'　'+label(x.outcome)),
        small('初回 '+time(x.first_seen)+'　直近ID '+(x.latest_id||'なし')));
    }
    if(x.changed)c.append(small('最終対応 '+time(x.changed)+'　'+x.by_admin));
    const state=select('対応状況',states,x.state);
    const memo=el('textarea'); memo.maxLength=500; memo.rows=2; memo.value=x.memo||'';
    memo.setAttribute('aria-label','対応メモ');
    memo.placeholder='対応メモ（500文字以内・機密情報は記入しない）';
    const feedback=small('');
    feedback.setAttribute('role','status');
    const save=button('保存',async()=>{
      const token=session;
      save.disabled=state.disabled=memo.disabled=true;
      feedback.textContent='保存中…';
      try{
        const result=await rpc('cv_ops_review',{p_kind:page,p_ref:x.ref,p_state:state.value,p_memo:memo.value,
          p_revision:x.revision},request);
        if(token!==session)return;
        if(result.result==='conflict'){feedback.textContent='別の更新があります。再読み込みしてください。';return;}
        if(result.result!=='ok')throw Error();
        cache.clear(); await load(true);
        if(panel.open)info.textContent='対応を保存しました。';
      }catch(e){
        if(token!==session)return;
        feedback.textContent='保存できませんでした。更新して確認してください。';
        save.disabled=state.disabled=memo.disabled=false;
        failure(e);
      }
    },'op-primary');
    c.append(div('op-review',state,memo,save),feedback);
    return c;
  }
  function execution(x,c){
    const token=session,params={p_request:x.id,p_revision:x.revision};
    const preview=button('消去の影響を確認',async()=>{
      preview.disabled=true;
      try{
        const d=await rpc('cv_ops_erase',params,request);
        if(token!==session)return;
        if(d.result==='held')return load(true);
        if(d.result!=='preview'||d.request!==x.id||!d.nonce)throw Error();
        const phrase='消去 '+x.id;
        const a=el('input'),b=el('input'),text=el('input');
        a.type=b.type='checkbox';
        text.autocomplete='off';
        text.setAttribute('aria-label','消去確認文字列');
        const send=button('消去処理を確定する',async()=>{
          send.disabled=true;
          try{
            const result=await rpc('cv_ops_erase',{...params,p_nonce:d.nonce,p_phrase:text.value,p_intent:a.checked,p_scope:b.checked},request);
            if(token!==session)return;
            if(!['queued','held'].includes(result?.result))throw Error();
            await load(true);
          }catch(e){if(token===session)failure(e);}
        },'op-primary');
        const validate=()=>{send.disabled=!a.checked||!b.checked||text.value!==phrase;};
        a.onchange=b.onchange=text.oninput=validate;
        validate();
        c.replaceChildren(heading('最終確認　'+(d.nickname||'未登録')),small('申請番号　'+x.id),small('アカウント　'+x.player),
          div('','認証・プロフィール・戦績・スキン・タワー・デイリー（'+d.days+'日分）を消去します。'),
          div('','チャット '+d.messages+'件、関連通報 '+d.reports+'件を削除。対戦 '+d.matches+'件は残る相手に「退会済み」と表示されます。'),
          el('label','op-check',a,'本人の意思と申請番号を確認しました'),
          el('label','op-check',b,'保全の要否を確認し、データ消去開始後は取り消せないことを理解しました'),
          small('2分以内に次の文字列を入力してください'),el('code','',phrase),text,
          div('op-actions',button('戻る',()=>load(true)),send));
        c.scrollIntoView({block:'nearest'});
      }catch(e){if(token===session)failure(e);}
    },'op-primary');
    c.append(preview);
  }
  function recovery(x,c){
    const frozen=x.stage==='frozen';
    c.append(small(frozen?'データ消去前。本人の依頼を確認した場合のみ二者承認で凍結解除できます。':
      'データ切り離し済み。凍結解除できません。認証の状態と台帳を照合してください。'),
      small('凍結　'+time(x.frozen_at)+' JST　同意期限　'+(x.consent_until?time(x.consent_until)+' JST':'要確認')));
    if(x.needs_attention)c.append(div('op-warning','要確認　長期処理・失敗・承認期限を確認してください。'));
    if(x.proposal)c.append(small((x.proposal==='withdraw'?'取消':'担当変更')+'の再承認待ち。実行は停止中です。'));
    if(!x.recoverable)return;
    const token=session;
    function propose(action,title){
      const b=button(title,async()=>{
        const phrase=action+' '+x.id;
        const warning=action==='withdraw'?'本人の取消意思とデータ消去前であることを確認しましたか？':
          '実行端末の停止と本人の消去意思を確認しましたか？ 第一承認者が確認担当、第二承認者が実行担当になります。';
        if(!confirm(warning)||prompt('申請番号を照合し、次の文字列を入力してください。\n'+phrase)!==phrase)return;
        b.disabled=true;
        try{
          await rpc('cv_ops_recover',{p_request:x.id,p_revision:x.revision,p_action:action,p_phrase:phrase},request);
          if(token===session)await load(true);
        }catch(e){if(token===session)failure(e);}
      });
      c.append(b);
    }
    const prefix=x.second_review?'第二承認　':'承認申請　';
    if(!x.second_review||x.proposal==='reassign')propose('reassign',prefix+'担当者変更');
    if(frozen&&(!x.second_review||x.proposal==='withdraw'))propose('withdraw',prefix+'取消・凍結解除');
  }
  function deletion(x){
    const c=card(div('op-line',heading(x.state==='complete'?'退会済み':x.nickname||'未登録'),el('b','',deletionStates[x.state])),
      x.player?small('アカウント　'+x.player):null,small('申請番号　'+x.id),
      small('受付　'+time(x.requested_at)+' JST'),small('更新　'+time(x.changed_at)+' JST'));
    const notes={pending:'本人の申請を受け付けました。確認中に進めてください。',
      checking:x.verified?'本人の再確認済み。保全・権限・対戦状況を確認してください。':'本人の再確認待ち、または実消去が無効です。',
      held:'保留理由が解消したら、確認中からやり直してください。',
      ready:x.executable?'別担当者による確認済み。確定前に影響を確認してください。':'別の実行担当者と有効な認証・承認期限が必要です。',
      processing:'利用停止中。作業端末で進捗を確認してください。再申請は不要です。',
      failed:'利用停止中。原因を確認し、同じ申請番号で作業端末から再開してください。',
      complete:'認証・関連データの消去確認済み。再実行できません。'};
    if(notes[x.state])c.append(div('',notes[x.state]));
    if(x.result)c.append(small('処理結果　'+label(x.result)));
    if(['processing','failed'].includes(x.state))recovery(x,c);
    if(['cancelled','withdrawn','processing','failed','complete'].includes(x.state))return c;
    const choices={checking:'確認中',held:'保留中',withdrawn:'本人の依頼で取消'};
    if(x.verified||x.state==='ready')choices.ready='消去準備完了';
    const state=select('申請の対応状況',choices,x.state);
    const save=button('対応を保存',async()=>{
      if(!state.value||state.value===x.state)return;
      if(state.value==='ready'&&!confirm('対象者の意思と保全の要否を確認しましたか？ 実行には別の担当者が必要です。'))return;
      if(state.value==='withdrawn'&&!confirm('本人から取消の依頼があったことを確認しましたか？ この申請を取り消します。'))return;
      const token=session;
      save.disabled=state.disabled=true;
      try{
        const result=await rpc('cv_ops_deletion_review',{p_request:x.id,p_revision:x.revision,p_state:state.value},request);
        if(token!==session)return;
        if(!['ok','conflict'].includes(result?.result))throw Error();
        await load(true);
        if(session===token+1&&panel.open&&!info.textContent)info.textContent=result.result==='ok'?
          '申請の対応状況を保存しました。':'申請が既に更新されたか、保全・権限・対戦状況などの条件を満たしていません。';
      }catch(e){
        if(token!==session)return;
        state.disabled=false;save.disabled=state.value===x.state;
        failure(e);
      }
    },'op-primary');
    state.onchange=()=>{save.disabled=!state.value||state.value===x.state;};
    state.onchange();
    c.append(div('op-actions',state,save));
    if(x.executable)execution(x,c);
    return c;
  }
  function listing(data){
    const {rows,more}=data;
    if(options.player)body.append(div('op-line',small('ユーザー　'+options.player),button('一覧へ',()=>go('people'))));
    if(page==='deletions'){
      const filter=select('削除申請の絞り込み',{open:'受付中のみ','':'すべて',...deletionStates},options.filter??'open');
      filter.onchange=()=>go('deletions',{filter:filter.value});
      body.append(div('op-warning','本人の意思を確認してから対応してください。確定後は利用停止となり、消去開始後は取り消せません。'),
        div('op-actions',filter));
    }
    if(page==='signals')body.append(div('op-warning','検知は不正の確証ではありません。日時は最終検知、件数は集約した延べ回数です。'));
    if(['people','signals','reports'].includes(page))filters(data);
    if(page==='signals')body.append(div('op-actions',...Object.entries(data.totals).map(([key,n])=>
      button(label(key)+'　'+num(n),()=>go(page,{...options,page:0,reason:key})))));
    if(!rows.length)body.append(card('該当する記録はありません。'));
    else if(page==='history')body.append(...rows.map(x=>card(
      div('op-line',heading('対 '+(x.opponent||'退会済み')),el('b','',label(x.status)+(x.won==null?(x.status==='completed'?' ・ DRAW':''):x.won?' ・ WIN':' ・ LOSE'))),
      div('op-line',el('span','',num(x.mine)+' 対 '+num(x.theirs)),num(x.before_rp)+' → '+num(x.after_rp)+' RP'),
      small(time(x.created_at)+'　'+(x.modern?'新方式 ・ '+x.confirmed_round+'R 確認':'旧方式')),small(x.id))));
    else if(page==='deletions')body.append(...rows.map(deletion));
    else if(page==='audit')body.append(...rows.map(x=>card(div('op-line',heading(label(x.action)),label(x.result)),
      small(time(x.at_time)+'　'+(x.actor||x.db_actor||(x.action.startsWith('deletion_')?'申請者本人':'—'))),small('対象　'+(x.target||'一覧')),
      x.new_state?div('',(states[x.old_state]||deletionStates[x.old_state]||'—')+' → '+(states[x.new_state]||deletionStates[x.new_state])):null)));
    else body.append(...rows.map(page==='people'?user:review));
    const n=options.page||0;
    const prev=button('前へ',()=>go(page,{...options,page:n-1})),next=button('次へ',()=>go(page,{...options,page:n+1}));
    prev.disabled=!n;next.disabled=!more;
    body.append(div('op-pager',prev,(n+1)+' ページ',next));
  }
  return ()=>{if(!panel.open){panel.showModal();go('overview');}};
}
