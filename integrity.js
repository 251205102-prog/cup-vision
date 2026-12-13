// Transport validation is defense in depth. Only the DB decides ranked results.
const CVIntegrity = (() => {
  const int = (n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max;
  const bool = b=>typeof b==='boolean';
  const text = (s,len)=>typeof s==='string' && s.length>0 && s.length<=len;
  const uuid = s=>text(s,36) && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s);
  const peer = s=>text(s,128) && /^[\w -]+$/.test(s);
  const candidate = (m,id)=>peer(id) && text(m.name,48) && int(m.rating,100,4000) &&
    int(m.streak,0,2147483647) && int(m.joinedAt,1,Number.MAX_SAFE_INTEGER);
  const pair = m=>text(m.hostName,48) && int(m.hostRating,100,4000) && bool(m.shufflerIsHost);
  const point = p=>Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
    p[0]>=0 && p[0]<=600 && p[1]>=0 && p[1]<=400;
  const profile = p=>p && text(p.name,48) && int(p.rating,100,4000) && bool(p.sbAuth) &&
    (!p.sbAuth || uuid(p.userId)) && (p.ticket==null || uuid(p.ticket)) &&
    ['wins','losses','draws','currentStreak','bestStreak'].every(k=>int(p[k],0,2147483647));
  function bounded(msg) {
    if (!msg || typeof msg!=='object' || Array.isArray(msg) || !text(msg.t,32)) return false;
    // Bound traversal before serializing. Reject binary data, cycles and nested junk.
    let budget=160;
    function check(obj,depth) {
      if (--budget<0 || depth>4) return false;
      if (obj==null || bool(obj)) return true;
      if (typeof obj==='number') return Number.isFinite(obj);
      if (typeof obj==='string') return obj.length<=256;
      if (typeof obj!=='object' || ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) return false;
      if (Array.isArray(obj) && obj.length>budget) return false;
      for (const key in obj) {
        if (!Object.hasOwn(obj,key) || key.length>48 || !check(obj[key],depth+1)) return false;
      }
      return true;
    }
    return check(msg,0) && JSON.stringify(msg).length<=4096;
  }
  const actions=new Set(['ROUND_START','HAZARD','MIX_END','GUESS','ANSWER_RESULT','NEXT_ROUND']);
  function packet(m,live,link,report) {
    const reject=reason=>{report?.(reason);return false;};
    if (!bounded(m)) return reject('format');
    if (!actions.has(m.t) && m.seq!=null) return reject('unexpected-sequence');
    if (m.t==='HELLO') return !live.connected && live.isHost && text(m.name,48) && profile(m.profile);
    if (m.t==='REGISTRATION_FAILED') return !live.matchId && live.isRandomMatch;
    if (m.t==='WELCOME' || m.t==='REMATCH_START') {
      const welcome=m.t==='WELCOME';
      if (live.isHost || (welcome ? live.connected || !text(m.name,48) || m.isRandomMatch!==live.isRandomMatch :
        !live.matchFinished || !live.myRematchReady || (live.v2 && m.game!==live.matchId))) return false;
      return uuid(m.matchId) && profile(m.profile) && bool(m.firstShufflerIsHost) &&
        m.supabaseRated===live.isRandomMatch && (!m.supabaseRated || text(m.matchSecret,64));
    }
    if (!live.connected || !live.matchId) return false;
    if (m.t==='PEER_LEFT' || m.t==='REMATCH_REQ') {
      return (m.game===live.matchId || (!live.v2 && !m.game)) && (m.t==='PEER_LEFT' ||
        (live.matchFinished && profile(m.profile) && m.profile.userId===live.opponentId));
    }
    if (m.game!==live.matchId) return reject('wrong-match');
    if (m.t==='LINK') return int(m.probe,1,1e7) && int(m.ack,0,link.sent) &&
      int(m.echo,0,link.probe) && bool(m.paused) && bool(m.offline);
    // A future action can overtake NEXT_ROUND via the recovery channel.
    // Its sender keeps it pending until we are actually in that round.
    if (!int(m.round,1,4) || m.round!==live.roundIndex) return reject('wrong-round');
    if (actions.has(m.t)) {
      if (!int(m.seq,1,1024)) return reject('invalid-sequence');
      if (m.seq!==link.received+1) return reject(m.seq<=link.received ? 'duplicate' : 'sequence-gap');
    }
    switch(m.t) {
      case 'NEXT_ROUND': return !live.isHost && m.roundIndex===m.round+1 && m.roundIndex<=4;
      case 'SETUP_SYNC': case 'ROUND_START': {
        const pos=m.pos ?? m.startPos;
        if (!int(m.cupCount,3,5) || !int(m.timerCode,0,2) || !int(m.mixDurationSec,5,15) ||
          ![m.flashOn,m.blackoutOn,m.fullBlackout,m.distractOn].every(bool) ||
          !Array.isArray(pos) || pos.length!==m.cupCount || !pos.every(p=>point(p)&&p.length===2)) return false;
        return m.t==='SETUP_SYNC' ? pos===m.pos && int(m.setupRemainMs,0,15000) :
          pos===m.startPos && m.roundIndex===m.round && point(m.revealPosition) &&
          pos.some(p=>p[0]===m.revealPosition[0] && p[1]===m.revealPosition[1]);
      }
      case 'FRAME': case 'MIX_END':
        return Array.isArray(m.cups) && int(m.cups.length,3,5) &&
          m.cups.every(p=>point(p)&&p.length===4&&int(p[2],0,1)&&Math.abs(p[3])<=10000 && Number.isFinite(p[3])) &&
          point(m.hand) && int(m.hand[2],0,1) && (m.t==='FRAME' ||
          (bool(m.usedFlash) && int(m.usedBlackout,0,1) && int(m.usedDistract,0,2)));
      case 'HAZARD': return m.kind==='flash' || m.kind==='blackout' ||
        (m.kind==='distract' && int(m.itemIdx,0,255) && int(m.hPct,50,120) && int(m.durMs,700,3000)
         && int(m.vBias,0,1) && int(m.dir,0,1) && int(m.usedDistract,1,2));
      case 'GUESS': case 'ANSWER_RESULT':
        return bool(m.isTimeout) && int(m.reactionMs,0,3000) &&
          (m.isTimeout ? m.pickedId===-1 : int(m.pickedId,0,4)) && (m.t==='GUESS'||int(m.answer,0,4));
      default: return false;
    }
  }
  const darkness = a=>a.blackoutOn ? (a.fullBlackout?2:1) : 0;
  function evidence(a,answer,outcome=null) {
    const live=a.live;
    return {p_match:live.matchId,p_secret:live.matchSecret,p_peer:live.opponentId,p_round:live.roundIndex,
      p_mixing:a.role==='shuffler',p_plan:{cups:a.cupCount,timer:a.timerCode,mix:a.mixDurationSec,
        answer,dark:darkness(a),flash:a.flashOn,images:a.distractOn},
      p_outcome:outcome && {pick:outcome.pick,ms:outcome.ms,dark:a.usedBlackoutCount?darkness(a):0,
        flash:a.usedFlash,images:a.usedDistractCount}};
  }

  // Serialize the small, immutable journal per match. Retries never mutate a report.
  function journal(storage,send) {
    const running=new Map(), memory=new Map();
    function read(key) {
      try { return JSON.parse(storage.getItem(key)) || memory.get(key) || []; }
      catch { return memory.get(key) || []; }
    }
    function save(key,rows) {
      if (rows.length) memory.set(key,rows); else memory.delete(key);
      try { if (rows.length) storage.setItem(key,JSON.stringify(rows)); else storage.removeItem(key); } catch {}
    }
    function flush(key) {
      if (running.has(key)) return running.get(key);
      const task=(async()=>{
        while (read(key).length) {
          const row=read(key)[0];
          const {data,error}=await send(row);
          if (error || !data || data.retry) return false;
          if (data.closed || data.rejected) { save(key,[]); return false; }
          if (!data.accepted) return false;
          const rows=read(key);
          if (JSON.stringify(rows[0])===JSON.stringify(row)) save(key,rows.slice(1));
        }
        return true;
      })().catch(()=>false).finally(()=>running.delete(key));
      running.set(key,task);
      return task;
    }
    function push(key,row) {
      const rows=read(key);
      if (rows.length<8) save(key,[...rows,row]);
      return flush(key);
    }
    return {push,flush,clear:key=>save(key,[])};
  }

  // Ask for a challenge only when anonymous signup is actually needed.
  function challenge(sitekey) {
    return new Promise((resolve,reject)=>{
      const panel=document.createElement('dialog'), slot=document.createElement('div');
      panel.setAttribute('aria-label','認証確認');
      panel.append(slot);
      document.body.append(panel);
      panel.showModal();
      let widget,done=false;
      function finish(value) {
        if (done) return;
        done=true;
        clearTimeout(timer);
        if (widget!=null) window.turnstile?.remove(widget);
        panel.remove();
        if (value) resolve(value); else reject(Error('verification_failed'));
      }
      const timer=setTimeout(()=>finish(),120000);
      panel.oncancel=()=>finish();
      const script=document.createElement('script');
      script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onerror=()=>finish();
      script.onload=()=>{
        if (done) return;
        try {
          widget=window.turnstile.render(slot,{sitekey,size:'compact',language:'ja',callback:finish,
            'expired-callback':()=>finish(),'error-callback':()=>finish()});
        } catch { finish(); }
      };
      document.head.append(script);
    });
  }
  async function authenticate(auth,key,sitekey,storage) {
    const login=async()=>{
      const {data,error}=await auth.getSession();
      if (error) return {sessionError:error};
      if (data?.session) return {session:data.session};
      const options=sitekey ? {options:{captchaToken:await challenge(sitekey)}} : undefined;
      const current=await auth.getSession();
      if (current.error) return {sessionError:current.error};
      if (current.data?.session) return {session:current.data.session};
      const res=await auth.signInAnonymously(options);
      return {session:res.data?.session,signupError:res.error};
    };
    const first=await auth.getSession();
    if (first.error || first.data?.session) return {session:first.data?.session,sessionError:first.error};
    const name='cv-signup-'+key;
    if (navigator.locks?.request) return navigator.locks.request(name,login);
    // Older browsers lack Web Locks. Never retry signup in a tight loop.
    const lease=String(Date.now()+125000);
    if (Number(storage.getItem(name))>Date.now()) {
      const {data,error}=await auth.getSession();
      return {session:data?.session,sessionError:error || (!data?.session && Error('auth_pending'))};
    }
    storage.setItem(name,lease);
    try { return await login(); }
    finally { if (storage.getItem(name)===lease) storage.removeItem(name); }
  }
  // One live controller per origin, identity and match. DB receipts remain
  // authoritative where Web Locks are unavailable or across devices.
  function controller(name) {
    if (!navigator.locks?.request) return Promise.resolve(()=>{});
    return new Promise(resolve=>{
      navigator.locks.request('cv-control-'+name,{ifAvailable:true},lock=>{
        if (!lock) return resolve(null);
        return new Promise(release=>resolve(release));
      }).catch(()=>resolve(null));
    });
  }
  return {packet,peer,candidate,pair,evidence,journal,authenticate,controller};
})();
