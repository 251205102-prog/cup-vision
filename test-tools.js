// Only included in explicit CV_TEST_TOOLS builds. Authorization is checked
// again inside every RPC, even after preview and first confirmation.
async function initTestTools({uid,rpc,openPanel,byId,solo,updateBestBadges,primary,rankStorage,keys,enableTrace}) {
  const status=await rpc('cv_test_status');
  // CPU and diagnosis originally used browser-wide keys. Bind them to the
  // primary account so an alternate test tab cannot erase another user's best.
  const ownerKey='cv_local_record_owner';
  if (primary && !localStorage.getItem(ownerKey)) localStorage.setItem(ownerKey,uid);
  const ownsLocal=primary && localStorage.getItem(ownerKey)===uid;
  const storageFor=kind=>kind==='ranked' ? rankStorage : ownsLocal ? localStorage : null;
  for (const [kind,version] of Object.entries(status.versions || {})) {
    const storage=storageFor(kind);
    const stamp='cv_reset_'+uid+'_'+kind;
    if (!version || !storage || storage.getItem(stamp)===version) continue;
    for (const key of keys[kind]) storage.removeItem(key);
    storage.setItem(stamp,version);
    if (kind==='vision') {
      solo.highScoreNormal=solo.highScoreHazard=0;
      updateBestBadges();
    }
  }
  if (!status.developer) return;
  if (sessionStorage.getItem('cv_net_debug')==='1') enableTrace(createPacketTrace());

  const names={
    ranked:'ランク戦のレート・戦績',history:'対戦履歴',boards:'ランキングと集計元',
    tower:'VISION TOWER の記録',daily:'デイリーの記録・挑戦回数',skins:'スキンコレクション',
    cpu:'CPU戦績',vision:'視覚診断の記録',chat:'チャット・未読情報',all:'全テストデータの一括リセット'
  };
  const units={
    ranked:'戦績を初期化するプロフィール',rank_entries:'ランク戦の掲載者',
    history:'非表示にする履歴（各人分）',tower:'タワー記録（全世代）',tower_entries:'現行タワーの掲載者',
    daily:'削除する日別記録',attempts:'累計挑戦回数',daily_entries:'デイリー掲載件数',
    skins:'解除を取り消すスキン',cpu:'CPU端末記録の対象者',vision:'診断端末記録の対象者',
    matches:'削除するランク戦の原本',receipts:'削除するラウンド確認記録',
    friends:'削除するフレンド戦の完了記録',messages:'削除するメッセージ原本',
    chat:'非表示にするメッセージ（各人分）',unread:'うち未読'
  };
  const panel=document.createElement('dialog');
  panel.id='testPanel';
  panel.setAttribute('aria-labelledby','testTitle');
  panel.innerHTML=`
    <style>
      #testPanel { overflow-wrap:anywhere; padding:18px; width:min(94vw,36rem) }
      #testPanel button,#testPanel select,#testPanel input { min-height:44px; font-size:14px; white-space:normal }
      #testPanel select,#testPanel input { width:100%; min-width:0; margin:6px 0 14px; font-size:16px }
      #testPanel h2 { margin:10px 0 }
      #testPanel small { color:var(--accent); font-weight:bold }
      #testPanel [data-kind=all],#testPanel #testApply { grid-column:1/-1; border:1px solid var(--danger); color:var(--danger) }
      #testPanel #testActions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px }
      #testPanel [hidden] { display:none !important }
      #testPanel pre { white-space:pre-wrap; font:inherit; font-size:13px; line-height:1.75; padding:12px; border-radius:12px; background:var(--surface-soft) }
      #testPanel #testReview button { width:100%; margin-top:8px }
      #testError { color:var(--danger) }
    </style>
    <form method="dialog"><button class="btn-ghost">閉じる</button></form>
    <small>DEVELOPER ・ TEST ONLY</small>
    <h2 id="testTitle">テスト記録の管理</h2>
    <section id="testSelect">
      <p>自分の認証ID<br><span id="testUid"></span></p>
      <label>対象<select id="testScope">
        <option value="self">自分のテストデータ</option>
        <option value="one">指定したテストアカウント</option>
        <option value="all">全テストアカウント</option>
      </select></label>
      <label hidden id="testOne">対象の認証ID（UUID）<input id="testPlayer" autocomplete="off" spellcheck="false"></label>
      <p>項目を選ぶと、対象と件数を確認できます。この時点では変更されません。</p>
      <div id="testActions"></div>
    </section>
    <section id="testReview" hidden>
      <strong id="testKind"></strong>
      <pre id="testSummary"></pre>
      <p id="testImpact"></p>
      <label hidden id="testPhraseLabel">最終確認のため RESET TEST DATA と入力
        <input id="testPhrase" autocomplete="off" spellcheck="false">
      </label>
      <button class="btn-ghost" id="testApply"></button>
      <button class="btn-ghost" id="testBack">キャンセル</button>
    </section>
    <p role="status" id="testError"></p>`;
  document.body.append(panel);
  const entry=document.createElement('button');
  entry.className='btn-ghost';
  entry.id='testOpen';
  entry.textContent='開発者用 ・ テスト記録の管理';
  byId('settings').append(entry);
  const scope=byId('testScope'), player=byId('testPlayer'), error=byId('testError');
  const select=byId('testSelect'), review=byId('testReview'), apply=byId('testApply'), phrase=byId('testPhrase');
  byId('testUid').textContent=uid;
  scope.onchange=()=>{byId('testOne').hidden=scope.value!=='one';};
  let request,step;
  function back() {
    select.hidden=false;
    review.hidden=true;
    error.textContent='';
    request=null;
    panel.scrollTop=0;
  }
  byId('testBack').onclick=back;
  entry.onclick=()=>{
    if (byId('startScreen').classList.contains('hidden')) {
      entry.textContent='ホームの設定から開いてください';
      return;
    }
    entry.textContent='開発者用 ・ テスト記録の管理';
    scope.value='self';
    player.value='';
    scope.onchange();
    back();
    openPanel(panel);
  };
  function report(data) {
    const rows=[names[data.kind],scope.selectedOptions[0].textContent+'（'+data.targets.length+'人）'];
    for (const t of data.targets) rows.push(t.name+'\n'+t.id);
    rows.push('');
    for (const [key,n] of Object.entries(data.counts)) rows.push(units[key]+'　'+n);
    const notes=[];
    if ('ranked' in data.counts) notes.push('レート1000・戦績0に戻ります。');
    if ('tower' in data.counts) notes.push('旧ルールを含むタワー最高記録と進行中の挑戦を初期化します。');
    if ('daily' in data.counts) notes.push('全日付の結果と挑戦回数を削除します。');
    if ('skins' in data.counts) notes.push('DEFAULTのみ所持・装備になります。');
    if ('matches' in data.counts)
      notes.push('対象者同士の対戦・メッセージ原本も削除します。対象外の人との共有原本・通報済みメッセージ・ブロックは保持します。');
    else if ('history' in data.counts || 'chat' in data.counts)
      notes.push('対象者の表示をリセットします。共有原本・相手側の表示・通報・ブロック情報は保持します。');
    if ('cpu' in data.counts || 'vision' in data.counts)
      notes.push('別端末の保存件数は取得できません。各本人のテスト版再読み込み時に反映します。');
    if (data.targets.some(t=>t.id===uid)) {
      for (const [k,list] of Object.entries(keys)) {
        if (!(k in data.counts)) continue;
        const store=storageFor(k);
        rows.push(names[k]+'（この端末）　'+(store ? list.filter(key=>store.getItem(key)!==null).length+'件' : '主アカウントで確認'));
      }
    }
    select.hidden=true;
    review.hidden=false;
    byId('testSummary').textContent=rows.join('\n');
    byId('testImpact').textContent=notes.join(' ')+' 実行後は元に戻せません。';
    byId('testKind').textContent=step==='confirm' ? '確認 1 / 2' : data.bulk ? '最終確認 2 / 2' : '実行前の確認';
    byId('testPhraseLabel').hidden=!(step==='apply' && data.bulk);
    phrase.value='';
    apply.disabled=!byId('testPhraseLabel').hidden;
    apply.textContent=step==='confirm' ? '対象を確認して次へ' : 'リセットを実行';
    panel.scrollTop=0;
  }
  phrase.oninput=()=>{apply.disabled=phrase.value!=='RESET TEST DATA';};
  async function send() {
    error.textContent='';
    select.inert=review.inert=true;
    try {
      const data=await rpc('cv_test_reset',{...request,p_step:step,p_phrase:step==='apply'?phrase.value:null});
      if (data.applied) {
        select.hidden=review.hidden=true;
        error.textContent='リセットしました。記録を再読み込みします。';
        setTimeout(()=>location.reload(),800);
        return;
      }
      if (!panel.open) return;
      request.p_token=data.token;
      step=step==='preview' && data.bulk ? 'confirm' : 'apply';
      report(data);
    } catch (e) {
      back();
      error.textContent=e.message.includes('active_match') ? '対象者のランク戦終了後に再試行してください。'
        : e.message.includes('test_target_required') ? '対象がテストアカウントに登録されていません。'
        : '実行を確認できません。対象・権限・通信を確認し、最新の件数を再取得してください。';
      error.scrollIntoView({block:'nearest'});
    } finally {select.inert=review.inert=false;}
  }
  apply.onclick=send;
  for (const [kind,label] of Object.entries(names)) {
    const button=document.createElement('button');
    button.className='btn-ghost';
    button.dataset.kind=kind;
    button.textContent=label;
    button.onclick=()=>{
      request={p_scope:scope.value,p_kind:kind,p_player:scope.value==='one'?player.value.trim():null};
      step='preview';
      send();
    };
    byId('testActions').append(button);
  }
}

// Never pass a packet or a live state object to the console. Only fixed
// labels and counters are allowed, even when a peer sends arbitrary fields.
function createPacketTrace() {
  const known=new Set(['LINK','ROUND_START','NEXT_ROUND','SETUP_SYNC','HAZARD','FRAME',
    'MIX_END','GUESS','ANSWER_RESULT','WELCOME','HELLO','REMATCH_REQ','REMATCH_START','PEER_LEFT']);
  const number=n=>Number.isSafeInteger(n) ? n : null;
  let next=0;
  return (reason,msg,arena,link)=>{
    if (reason!=='applied' && performance.now()<next) return;
    next=performance.now()+250;
    console.debug('[CV network]',{
      reason, type:known.has(msg.t)?msg.t:'unknown', round:number(msg.round), seq:number(msg.seq),
      current:arena.live.roundIndex, host:arena.live.isHost, phase:arena.phase,
      received:link.received, applied:link.applied, pending:link.pending.size
    });
  };
}
