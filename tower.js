function initTower({ready,arena,el,byId,showOnlyScreen,prepareChallengeRound,buildArenaCups,
  updateArenaControlsUI,playPattern,clearArenaPhaseTimers,makeRandomUuid,createBallSVG,
  createCupSVG,buildXIntentUrl,gameNow,wait,SFX,chatNode,rpc}) {
  const fair = byId('standardCups');
  const dailyStandard = byId('standardDaily');
  const previous = localStorage.getItem('cv_standard_cups');
  fair.checked = (localStorage.getItem('cv_standard_online') ?? previous) === 'true';
  dailyStandard.checked = (localStorage.getItem('cv_standard_daily') ?? previous) !== 'false';
  dailyStandard.onchange = () => localStorage.setItem('cv_standard_daily',String(dailyStandard.checked));
  fair.onchange = () => localStorage.setItem('cv_standard_online',String(fair.checked));
  const equip = byId('equipSkin');
  const grid = byId('skinGrid');
  const info = byId('skinInfo');
  const retry = byId('towerRetry');
  const banner = byId('towerBanner');
  const notice = byId('towerNotice');
  const start = byId('towerStart');
  let collection, state, loading;

  function finish(solo) {
    if (!solo && arena.context==='daily' && dailyStandard.checked) return 'DEFAULT';
    if (!solo && arena.context==='live') {
      if (fair.checked) return 'DEFAULT';
      const key = arena.role==='shuffler' ? 'mine' : 'peer';
      return arena.live.finishes?.[key] || 'DEFAULT';
    }
    return collection?.equipped || 'DEFAULT';
  }

  async function load() {
    await ready();
    if (!loading) {
      loading = rpc('cv_collection').then(data => collection=data)
        .catch(()=>null).finally(()=>{loading=null;});
    }
    return loading;
  }

  function preview(id) {
    const skin = collection.skins.find(s=>s.id===id);
    const wearing = collection.equipped===id;
    const progress = Math.min(skin.goal,Math.max(0,collection.best-1));
    byId('skinPreview').innerHTML = createCupSVG('preview',id);
    info.textContent = id + '　' + (wearing ? '装備中' : skin.owned ? '所持済み' :
      'ステージ'+skin.goal+'クリアで解放（'+progress+' / '+skin.goal+'）');
    equip.disabled = !skin.owned || wearing;
    equip.textContent = wearing ? '装備中' : skin.owned ? 'このスキンを装備' : '未解放';
    for (const button of grid.children) button.setAttribute('aria-pressed',String(button.dataset.id===id));
    equip.onclick = async () => {
      equip.disabled = true;
      grid.inert = true;
      try {
        collection = await rpc('cv_collection',{p_equip:id});
        drawGrid();
      } catch {
        info.textContent = '装備できませんでした。再試行してください。';
        equip.disabled = false;
      } finally {
        grid.inert = false;
      }
    };
  }

  function drawGrid() {
    grid.replaceChildren();
    for (const skin of collection.skins) {
      const button = document.createElement('button');
      button.dataset.id = skin.id;
      button.className = skin.owned ? 'owned' : 'locked';
      button.innerHTML = createCupSVG('card_'+skin.id,skin.id);
      const label = skin.id===collection.equipped ? '装備中' : skin.owned ? '所持済み' :
        Math.max(0,collection.best-1)+' / '+skin.goal+'階クリア';
      button.append(chatNode('strong',skin.id),chatNode('small',label));
      button.onclick = () => preview(skin.id);
      grid.append(button);
    }
    preview(collection.equipped);
  }

  byId('collectionOpen').onclick = async () => {
    showOnlyScreen(byId('collectionMenu'));
    grid.replaceChildren();
    byId('skinPreview').replaceChildren();
    equip.disabled=true;
    info.textContent='コレクションを確認中…';
    if (await load()) drawGrid();
    else info.textContent='接続を確認して、もう一度開いてください。';
  };

  async function menu() {
    showOnlyScreen(byId('towerMenu'));
    const place=byId('towerPlace');
    byId('towerBoard').replaceChildren();
    const next=byId('towerNext');
    next.hidden=true;
    start.disabled=true;
    place.textContent='';
    byId('towerBest').textContent='記録を確認中…';
    const data = await load();
    if (!data) {
      byId('towerBest').textContent='接続を確認し「更新」を押してください。';
      return;
    }
    const reward=data.skins.find(s=>!s.owned);
    if (reward) {
      next.innerHTML=createCupSVG('nextReward',reward.id);
      const text=chatNode('span','');
      text.append(chatNode('small','次の報酬 ・ '+reward.goal+'階クリア'),chatNode('strong',reward.id));
      next.append(text);
      next.hidden=false;
    }
    start.disabled=false;
    byId('towerBest').textContent='通算最高 '+data.best+'階　最高 '+data.record+'連続正解';
    loadBoard();
  }

  let boardVersion=0;
  const rules=byId('towerRules');
  rules.onchange=loadBoard;
  async function loadBoard() {
    const version=++boardVersion;
    const list=byId('towerBoard'), place=byId('towerPlace');
    list.replaceChildren();
    place.textContent='ランキングを取得中…';
    try {
      const boards = {iris:'cv_tower_iris_board',current:'cv_tower_current_board',legacy:'cv_tower_board'};
      const board = await rpc(boards[rules.value]);
      if (version!==boardVersion) return;
      place.textContent='参加 '+board.participants+'人　あなたの順位 '+(board.mine ? board.mine+'位' : '—');
      list.replaceChildren();
      for(const row of board.scores) {
        const li=chatNode('li','',row.me?'mine':'');
        li.append(chatNode('b',row.place+'位'),chatNode('span',row.name),
          chatNode('strong',row.stage+'階'),chatNode('span','♥ '+row.lives),
          chatNode('span',(row.ms/1000).toFixed(3)+'秒'));
        list.append(li);
      }
    } catch {
      if(version===boardVersion) place.textContent='ランキングを取得できませんでした。';
    }
  }

  // The gradient is centered on the stage. Only its scale and opacity animate.
  function narrowView(reduced) {
    const veil = document.createElement('div');
    veil.className = reduced ? 'tower-iris soft' : 'tower-iris';
    veil.setAttribute('aria-hidden','true');
    el.floorStage.append(veil);
    SFX.blackout();
    const {frames,duration} = towerIrisAnimation(state.stage);
    const animation = veil.animate(frames,{duration,fill:'both'});
    animation.onfinish = () => veil.remove();
  }

  function clean() {
    retry.hidden=banner.hidden=notice.hidden=true;
    el.floorArenaScreen.classList.remove('boss-floor');
  }

  function hud() {
    const step=(state.stage-1)%5;
    const boss=step===4;
    const track=byId('towerTrack');
    track.replaceChildren();
    for(let i=0;i<5;i++) {
      track.append(chatNode('span',state.stage-step+i+(i===4?' ◆':''),i===step?'current':i<step?'done':''));
    }
    el.floorArenaScreen.classList.toggle('boss-floor',boss);
    el.arenaHeaderTitle.textContent=(boss?'BOSS　':'STAGE　')+state.stage;
    el.arenaScorePill.classList.remove('hidden');
    el.arenaScorePill.textContent='♥'.repeat(state.lives)+'♡'.repeat(3-state.lives)+
      '　最高 '+state.best+'階　'+state.streak+'連続正解';
  }

  function failed(run,action) {
    if (run!==arena.runId) return;
    el.floorPhaseBadge.textContent='通信を確認してください。別の挑戦を開始した場合はホームへ。';
    retry.hidden=false;
    retry.onclick=()=>{retry.hidden=true;action();};
  }

  function request(p_action,p_pick=null) {
    return rpc('cv_tower_play',{p_run:state.id,p_question:state.question,p_action,p_pick});
  }

  async function question() {
    arena.context='tower';
    const run=prepareChallengeRound();
    clean();
    buildArenaCups();
    updateArenaControlsUI();
    el.floorTimerLabel.textContent=el.floorTimerText.textContent='';
    el.floorPhaseBadge.textContent='ステージを準備中…';
    const sent=gameNow();
    try {
      const plan=await request(state.question===1?'start_iris':'open');
      if (run!==arena.runId) return;
      plan.answerAt=sent+1300+plan.moves.length*plan.duration;
      await playPattern(plan,run);
    } catch { failed(run,question); }
  }

  async function answer(pick) {
    const run=arena.runId;
    arena.phase='ANSWER_SENT';
    clearArenaPhaseTimers();
    updateArenaControlsUI();
    el.floorPhaseBadge.textContent='判定中…';
    let result;
    try {
      result=await request('answer',pick);
    } catch {
      failed(run,()=>answer(pick));
      return;
    }
    if (run!==arena.runId) return;
    arena.phase='RESULT';
    const cup=arena.cups[result.solution];
    cup.ballEl.innerHTML=createBallSVG('tower_'+run);
    cup.ballEl.classList.add('visible');
    cup.el.classList.add('lifted','selected-correct');
    if (pick>=0 && !result.correct) arena.cups[pick].el.classList.add('selected-wrong');
    const boss=state.stage%5===0;
    Object.assign(state,result,{question:state.question+1});
    collection.best=result.best;
    collection.record=result.record;
    hud();
    el.floorTimerText.textContent='';
    el.floorTimerLabel.textContent='正解した問題の合計時間 '+(result.ms/1000).toFixed(3)+'秒';
    el.floorPhaseBadge.textContent=result.correct ? '正解！ 次はステージ'+result.stage :
      (result.timeout?'時間切れ':'不正解')+(result.lives?'　同じ階で再挑戦':'　ライフがなくなりました');
    banner.hidden=false;
    banner.textContent=result.correct ? (boss?'BOSS CLEAR':'STAGE CLEAR') : 'LIFE −1';
    banner.className=result.correct ? (boss?'boss-win':'clear') : 'miss';
    if (result.correct) {
      if (boss) SFX.fanfare();
      else SFX.jackpot();
    } else SFX.wrong();
    if (result.reward) {
      notice.hidden=false;
      notice.innerHTML=createCupSVG('reward',result.reward);
      notice.append(chatNode('strong',result.reward+' を獲得！'));
      notice.scrollIntoView({block:'nearest'});
    }
    await wait(result.reward?3000:boss?2100:1450);
    if (run!==arena.runId) return;
    if (result.lives>0) return question();
    clean();
    const score='ステージ'+result.stage+'到達 ・ '+(result.stage-1)+'問正解';
    byId('towerScore').textContent=score;
    byId('towerStats').textContent='最高到達 '+result.best+'階　最高 '+result.record+'連続正解';
    byId('towerShare').href=buildXIntentUrl('CUP VISION | VISION TOWER　'+score,location.origin+location.pathname);
    showOnlyScreen(byId('towerResult'));
  }

  start.onclick=byId('towerAgain').onclick=()=>{
    state={id:makeRandomUuid(),question:1,stage:1,lives:3,streak:0,best:Math.max(1,collection.best)};
    question();
  };
  byId('towerRefresh').onclick=menu;
  byId('towerOpen').onclick=byId('towerRanks').onclick=()=>{rules.value='iris';menu();};
  return {finish,load,answer,clean,hud,narrowView};
}

// The aperture depends only on the floor. Its minimum size is reached at 40.
function towerIrisAnimation(stage) {
  const closeMs = 150, holdMs = 200, recoverMs = 450;
  const duration = closeMs + holdMs + recoverMs;
  const scale = 1 + Math.max(0,40-stage)/120;
  const narrow = {transform:`scale(${scale})`,opacity:1};
  const open = {transform:'scale(3.8)',opacity:0};
  return {duration,frames:[
    {...open,offset:0,easing:'ease-in-out'},
    {...narrow,offset:closeMs/duration},
    {...narrow,offset:(closeMs+holdMs)/duration,easing:'ease-in-out'},
    {...open,offset:1}
  ]};
}
