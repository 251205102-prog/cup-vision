// The URL is consumed before loading the SDK or starting the game. No implicit tokens.
const CVAccount = (() => {
  const origin='https://cup-vision.unkn0wn-games.workers.dev';
  const mainKey='sb-cupvision-main-auth';
  const pending='cv_google_attempt', receipt='cv_google_receipt';
  const read=(storage,key)=>{try{return JSON.parse(storage.getItem(key));}catch{return null;}};
  // Keep the guest storage contract. On MFA elevation, remove the old
  // persisted session and hold the elevated session and all refreshes in RAM.
  // Decoding here selects storage only. Access checks use the signed JWT in SQL.
  let protectSession=()=>{};
  function authStorage(base,key){
    let memory=null;
    if(key===mainKey)protectSession=owner=>{
      if(memory)return;
      const value=base.getItem(key);
      if(!value)return;
      const signedIn=JSON.parse(value).user;
      if(signedIn?.id!==owner||signedIn?.is_anonymous!==false)throw Error('session_changed');
      base.removeItem(key);memory=value;
    };
    function elevated(value){
      try{
        const part=JSON.parse(value).access_token.split('.')[1];
        const payload=JSON.parse(atob(part.replaceAll('-','+').replaceAll('_','/')));
        return payload.aal==='aal2';
      }catch{return true;}
    }
    return {
      getItem(k){
        if(k!==key)return base.getItem(k);
        const value=memory??base.getItem(k);
        if(value&&!memory&&elevated(value)){base.removeItem(k);memory=value;}
        return value;
      },
      setItem(k,value){
        if(k===key&&(memory||elevated(value))){
          base.removeItem(k);memory=value;return;
        }
        base.setItem(k,value);
      },
      removeItem(k){if(k===key)memory=null;base.removeItem(k);}
    };
  }
  function takeCallback(){
    const query=new URLSearchParams(location.search), hash=new URLSearchParams(location.hash.slice(1));
    const keys=['code','error','error_code','error_description','access_token','refresh_token','provider_token','provider_refresh_token','id_token'];
    if(!keys.some(k=>query.has(k)||hash.has(k)))return null;
    history.replaceState(null,'','/');
    const conflict=['identity_already_exists','email_exists','user_already_exists'].includes(
      query.get('error_code')||hash.get('error_code'));
    const codes=query.getAll('code');
    return {conflict,code:codes.length===1 && codes[0].length<=1024 &&
      !keys.slice(1).some(k=>query.has(k)||hash.has(k)) && !hash.has('code') ? codes[0] : null};
  }
  let callback=takeCallback();
  const original=read(localStorage,mainKey)?.user?.id;
  // Existing primary sessions keep their device-only records. An unknown owner
  // must never be inferred from the next Google sign-in on a shared browser.
  const ownerKey='cv_legacy_record_owner_v1';
  if(!localStorage.getItem(ownerKey)){
    const previous=localStorage.getItem('cv_local_record_owner');
    const existing=original && !callback && !sessionStorage.getItem(receipt);
    localStorage.setItem(ownerKey,previous || (existing ? original : 'unassigned'));
  }
  function deviceKey(key,secondary){
    // Both legacy boot paths request a device key before creating the SDK.
    // Stop the old caller rather than letting it persist an elevated session.
    if(document.getElementById('termsGate') && !document.getElementById('deletionConsent')){
      const notice=document.createElement('p');
      notice.setAttribute('role','alert');
      notice.textContent='ゲームのファイルが揃っていません。ページを再読み込みしてください。';
      document.body.replaceChildren(notice);
      throw Error('CUP VISION: incompatible account assets');
    }
    const owner=localStorage.getItem(ownerKey);
    if(secondary)return key+':tab2';
    if(original && original===owner)return key;
    return key+':'+(original||'offline');
  }
  const google=user=>user?.is_anonymous===false && user.identities?.some(i=>i.provider==='google');
  const failed='認証を確認できませんでした。接続とアカウントの状態を確認してから、もう一度お試しください。';
  const conflict='このGoogleアカウントは別のアカウントで使用されています。戦績の統合は行っていません。';
  const otherTab='ほかのCUP VISIONの通常タブを閉じてから、もう一度お試しください。';
  const get=async promise=>{
    const {data,error}=await promise;
    if(error)throw error;
    return data;
  };
  const idle=()=>new Promise(()=>{});
  function create({service,canChange,closeGame}){
    const by=id=>document.getElementById(id);
    const dialog=by('accountDialog'),status=by('accountStatus');
    let user, sb, chooseGuest, working=false, leaving=false, release, held;
    const show=(text='')=>{
      const linked=google(user), guest=user?.is_anonymous===true;
      by('accountName').textContent=user?service.profile.displayName:'プレイ方法を選択';
      by('accountType').textContent=linked?'Googleアカウント':guest?'ゲスト':'未ログイン';
      by('accountLinked').textContent=linked?'Google 連携済み':'Google 未連携';
      by('accountLinked').classList.toggle('linked',!!linked);
      by('accountLink').hidden=by('accountSwitch').hidden=!guest;
      by('accountLogin').hidden=!!user;
      by('accountLogout').hidden=!linked;
      by('deletionOpen').hidden=!user;
      by('accountGuest').hidden=!!user;
      by('accountRetry').hidden=true;
      by('accountClose').hidden=!user;
      by('accountHelp').textContent=guest
        ?'ブラウザのデータを消すと、戦績にアクセスできなくなることがあります。今の戦績を別の端末で使うには、先にGoogleを連携してください。'
        :linked?'別の端末でも同じGoogleアカウントでログインすると、戦績やスキンを引き継げます。'
        :'ゲストのオンライン戦績はサーバーに保存されます。LINE内とSafariでは別のゲストになる場合があり、ブラウザデータを消すと戦績に戻れないこともあります。別の端末・ブラウザへの引き継ぎには事前のGoogle連携が必要です。';
      status.textContent=text;
      if(!dialog.open)dialog.showModal();
    };
    function busy(value){
      working=value;
      for(const b of dialog.querySelectorAll('button'))b.disabled=value;
    }
    dialog.oncancel=e=>{if(!user||working)e.preventDefault();};
    by('accountClose').onclick=()=>dialog.close();
    const reset=()=>{
      if(leaving)return;
      leaving=true;
      document.body.hidden=true;
      closeGame();
      location.replace('/');
    };
    // Shared while playing, exclusive for identity changes. Secondary matchmaking
    // tabs have their own storage key and do not participate in this lock.
    async function watch(){
      if(!navigator.locks||release)return;
      await new Promise((resolve,reject)=>{
        held=navigator.locks.request('cv-main-account',{mode:'shared'},()=>new Promise(done=>{
          release=done;resolve();
        })).catch(reject);
      });
    }
    async function exclusive(task){
      if(!navigator.locks)throw Error('unsupported');
      release?.();release=null;await held;
      try{
        return await navigator.locks.request('cv-main-account',{ifAvailable:true},async lock=>{
          if(!lock)throw Error('tabs');
          return task();
        });
      }finally{if(!leaving)await watch();}
    }
    // The OAuth client's session exists only in memory until the returned
    // identity has been verified. Only SDK PKCE verifier material crosses the redirect.
    function staging(id){
      const storageKey='cv-pkce-'+id;
      let memory=null;
      const storage={
        getItem:k=>k===storageKey?memory:sessionStorage.getItem(k),
        setItem(k,v){if(k===storageKey)memory=v;else sessionStorage.setItem(k,v);},
        removeItem(k){if(k===storageKey)memory=null;else sessionStorage.removeItem(k);}
      };
      return window.supabase.createClient(GAME_SETTINGS.supabaseUrl,GAME_SETTINGS.supabaseAnonKey,{
        auth:{storageKey,storage,persistSession:true,autoRefreshToken:false,detectSessionInUrl:false,flowType:'pkce'}
      }).auth;
    }
    function discard(){
      sessionStorage.removeItem(pending);
      for(const k of Object.keys(sessionStorage))if(k.startsWith('cv-pkce-'))sessionStorage.removeItem(k);
    }
    async function current(expected){
      const {session}=await get(sb.auth.getSession());
      if((session?.user?.id||null)!==expected)throw Error('session_changed');
      return session;
    }
    async function begin(kind){
      if(working||leaving)return;
      if(!canChange()){status.textContent='対戦や結果の送信が終わってからお試しください。';return;}
      if(kind==='login'&& user && !confirm('別のアカウントに切り替えます。現在のゲストの戦績は移動せず、このゲストに戻れなくなる可能性があります。続けますか？'))return;
      if(kind==='logout'&&!confirm('この端末からログアウトしますか？ 戦績は残り、同じGoogleアカウントで再ログインできます。'))return;
      busy(true);
      status.textContent='認証を確認中…';
      try{
        await exclusive(async()=>{
          const before=user?.id||null, session=await current(before);
          if(!canChange())throw Error('busy');
          if(kind==='logout'){
            if(!google(user)||!google((await get(sb.auth.getUser())).user))throw Error();
            await get(sb.auth.signOut({scope:'local'}));
            discard();reset();return;
          }
          if(location.origin!==origin || !crypto.subtle)throw Error('origin');
          if(kind==='link'&&!session?.user?.is_anonymous)throw Error();
          discard();
          const id=crypto.randomUUID(), auth=staging(id);
          const options={provider:'google',options:{redirectTo:origin+'/',skipBrowserRedirect:true,
            queryParams:{prompt:'select_account'}}};
          if(kind==='link'){
            const {user:target}=await get(auth.setSession(session));
            if(target.id!==before || !target.is_anonymous)throw Error();
          }
          const data=await get(kind==='link'?auth.linkIdentity(options):auth.signInWithOAuth(options));
          const dest=new URL(data.url);
          const valid=kind==='link'
            ?dest.origin==='https://accounts.google.com' && /^\/o\/oauth2\/(v2\/)?auth$/.test(dest.pathname)
            :dest.origin===GAME_SETTINGS.supabaseUrl && dest.pathname==='/auth/v1/authorize';
          if(!valid||dest.username||dest.password)throw Error();
          sessionStorage.setItem(pending,JSON.stringify({id,kind,before,flowId:data.flowId,at:Date.now()}));
          location.assign(dest.href);
          leaving=true;
        });
      }catch(e){
        discard();busy(false);
        status.textContent=e.message==='tabs'?otherTab:e.message==='unsupported'?'最新のブラウザでお試しください。':
          e.message==='origin'?'Google認証は公式サイトからご利用ください。':
          ['identity_already_exists','email_exists'].includes(e.code)?conflict:failed;
      }
    }
    async function finish(result,attempt){
      if(!attempt||location.origin!==origin || !['link','login'].includes(attempt.kind) ||
         !Number.isFinite(attempt.at)||Date.now()-attempt.at>15*60*1000||
         !/^[a-f0-9-]{36}$/.test(attempt.id))throw Error();
      if(result.conflict)return conflict;
      if(!result.code)return 'Google認証を中止しました。アカウント設定から再試行できます。';
      await exclusive(async()=>{
        await current(attempt.before);
        const auth=staging(attempt.id);
        let {session}=await get(auth.exchangeCodeForSession(result.code,{flowId:attempt.flowId}));
        const {user:verified}=await get(auth.getUser(session.access_token));
        if(!google(verified)||verified.id!==session.user.id ||
           (attempt.kind==='link' && verified.id!==attempt.before))throw Error();
        if(attempt.kind==='link'){
          // Refresh the anonymous claim as well as checking the provider identity.
          const refreshed=await get(auth.refreshSession());
          session=refreshed.session;
          if(session?.user?.id!==verified.id || !google(session.user))throw Error();
        }
        await current(attempt.before);
        // Commit only the Supabase tokens. No Google provider token is persisted.
        const {user:committed}=await get(sb.auth.setSession({
          access_token:session.access_token,refresh_token:session.refresh_token
        }));
        const updated=await current(verified.id);
        if(committed.id!==verified.id||!google(updated.user))throw Error();
        sessionStorage.setItem(receipt,JSON.stringify({kind:attempt.kind,id:verified.id}));
        reset();
      });
    }
    // Recover if the provider completed the link but the redirect was interrupted.
    async function reconcile(){
      try{
        const latest=(await get(sb.auth.getUser())).user;
        if(user?.id!==latest.id || !google(latest) || google(user))return;
        const {session}=await get(sb.auth.refreshSession());
        if(session?.user?.id===user.id && google(session.user))user=session.user;
      }catch{ /* Keep the previous session and never infer a successful link. */ }
    }
    function observe(){
      const check=id=>{if(!working && user && id!==user.id)reset();};
      sb.auth.onAuthStateChange?.((event,s)=>{
        if(['SIGNED_OUT','SIGNED_IN','TOKEN_REFRESHED'].includes(event))check(s?.user?.id);
      });
      window.addEventListener('storage',e=>{
        if(e.key===mainKey||e.key===null)check(read(localStorage,mainKey)?.user?.id);
      });
    }
    // A restored document must re-check the session before resuming play.
    window.addEventListener('pagehide',()=>release?.());
    window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
    // Load only on demand. A failed write may already have reached the server.
    const removal=by('deletionDialog'), action=by('deletionAction'), confirmation=by('deletionConfirm');
    const requestStatus=by('deletionStatus');
    const requestStates={none:'申請なし',pending:'受付済み',checking:'確認中',held:'保留中',
      ready:'消去準備完了（まだ取り消せます）',cancelled:'取消済み',withdrawn:'運営者による取消済み'};
    const consent=by('deletionConsent');
    consent.onclick=()=>{
      if(latest?.confirmable && confirm('このアカウントの消去を希望しますか？ 運営者の最終確認後、消去処理が始まると取り消せません。'))requestUpdate('consent');
    };
    let latest, loading=false;
    removal.oncancel=e=>{if(loading)e.preventDefault();};
    by('deletionClose').onclick=()=>removal.close();
    function showRequest(row){
      if(!row||!Object.hasOwn(requestStates,row.state))throw Error('unexpected_status');
      latest=row;
      consent.hidden=!row.confirmable;
      requestStatus.textContent=requestStates[row.state]+(row.requested_at?
        '　受付 '+new Date(row.requested_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+' JST':'');
      if(row.id){
        const ref=document.createElement('small');
        ref.textContent='申請番号　'+row.id;
        requestStatus.append(ref);
      }
      action.textContent=['none','cancelled','withdrawn'].includes(row.state)?'削除申請の確認へ':'申請の取消へ';
      action.hidden=false;
    }
    async function requestUpdate(kind){
      if(loading||!user||leaving)return;
      loading=true;
      consent.hidden=confirmation.hidden=action.hidden=true;
      by('deletionClose').disabled=true;
      requestStatus.textContent=kind==='status'?'受付状況を確認中…':'送信中…';
      const owner=user.id;
      const run=async()=>{
        await current(owner);
        if(!canChange()||leaving||service.profile.userId!==owner)throw Error('busy');
        const call=kind==='consent'?sb.rpc('cv_erasure_consent',{p_request:latest.id,p_revision:latest.revision})
          :sb.rpc('cv_deletion_request',{p_action:kind,p_request:kind==='status'?null:latest.id});
        const controller=new AbortController();
        const timeout=setTimeout(()=>controller.abort(),15000);
        try{
          const row=await get(call.abortSignal?call.abortSignal(controller.signal):call);
          await current(owner);
          if(!leaving){
            if(kind==='consent'){
              consent.hidden=true;
              requestStatus.textContent='消去の意思を確認しました。処理開始前まで取り消せます。';
              action.hidden=false;
            }else showRequest(row);
          }
        }finally{clearTimeout(timeout);}
      };
      try{
        if(kind==='status')await run();
        else await exclusive(run);
      }catch(e){
        latest=null;
        requestStatus.textContent=e.message==='tabs'?otherTab:e.code==='PT429'?'少し待ってから再確認してください。':
          e.message==='busy'?'対戦や結果の送信が終わってからお試しください。':
          '受付状況を確認できません。再送する前に最新の状態を確認してください。';
        action.textContent='状況を再確認';action.hidden=false;
      }finally{
        loading=false;
        by('deletionClose').disabled=false;
        removal.scrollTop=0;
      }
    }
    by('deletionOpen').onclick=()=>{
      if(!user||working||leaving||removal.open)return;
      by('deletionOwner').textContent=service.profile.displayName+'（'+by('accountType').textContent+'）';
      latest=null;
      action.hidden=confirmation.hidden=true;
      removal.showModal();
      requestUpdate('status');
    };
    const withdrawing=()=>['pending','checking','held','ready'].includes(latest?.state);
    action.onclick=()=>{
      if(!latest)return requestUpdate('status');
      by('deletionPrompt').textContent=withdrawing()?'現在の削除申請を取り消しますか？':
        '失われるデータを確認し、このアカウントの削除を申請しますか？';
      by('deletionSend').textContent=withdrawing()?'申請を取り消す':'内容を確認して削除を申請する';
      action.hidden=true;confirmation.hidden=false;by('deletionBack').focus();
    };
    by('deletionBack').onclick=()=>{confirmation.hidden=true;action.hidden=false;action.focus();};
    by('deletionSend').onclick=()=>{
      if(latest&&!confirmation.hidden)requestUpdate(withdrawing()?'cancel':'submit');
    };
    by('accountLink').onclick=()=>begin('link');
    by('switchLogin').onclick=by('accountLogin').onclick=()=>begin('login');
    by('accountLogout').onclick=()=>{if(google(user))begin('logout');};
    by('accountGuest').onclick=()=>{if(!user&&!working)chooseGuest?.();};
    by('accountOpen').onclick=()=>{if(user)show();};
    by('accountRetry').onclick=()=>location.reload();
    let notice='',confirmed;
    async function authenticate(client,sitekey){
      sb=client;
      const attempt=read(sessionStorage,pending);
      if(callback){
        const result=callback;callback=null;
        sessionStorage.removeItem(pending);
        try{notice=await finish(result,attempt);}
        catch(e){notice=e.message==='tabs'?otherTab:failed;}
        finally{discard();}
        if(leaving)return idle();
      }else{
        if(attempt)notice='Google認証は完了していません。';
        discard();
      }
      await watch();
      const {session}=await get(sb.auth.getSession());
      if(!session){
        if(original){
          // Do not replace a lost session with a new anonymous user.
          if(!localStorage.getItem(mainKey)){location.reload();return idle();}
          throw Error('session_lost');
        }
        // No signup, CAPTCHA or game RPC before an explicit choice.
        await new Promise(resolve=>{chooseGuest=resolve;show(notice);});
        chooseGuest=null;
        dialog.close();
        const result=await CVIntegrity.authenticate(sb.auth,'main',sitekey,localStorage).catch(()=>({}));
        if(result.session?.user?.id && read(localStorage,mainKey)?.user?.id===result.session.user.id){
          location.reload();
          return idle();
        }
        // A failed challenge must not put the player into a silent signup loop.
        show('ゲスト認証を完了できませんでした。接続を確認して再試行してください。');
        by('accountGuest').hidden=true;
        by('accountRetry').hidden=false;
        by('accountClose').hidden=false;
        by('accountClose').textContent='オフラインで遊ぶ';
        return {signupError:result.signupError||Error('guest_unavailable')};
      }
      user=session.user;
      if(!user?.id)throw Error('session_changed');
      if(original!==user.id && read(localStorage,mainKey)?.user?.id===user.id){
        location.reload();return idle();
      }
      if(original && original!==user.id)throw Error('session_changed');
      confirmed=read(sessionStorage,receipt);
      if(confirmed?.id!==user.id||!google(user))confirmed=null;
      sessionStorage.removeItem(receipt);
      if(notice && user.is_anonymous)await reconcile();
      observe();
      return {session,freshLogin:confirmed?.kind==='login'};
    }
    function synced(id){
      if(user?.id!==id)return;
      by('accountOpen').disabled=false;
      if(confirmed)notice=confirmed.kind==='link'?'同じアカウントにGoogleを連携しました。':'Googleでログインしました。';
      if(notice)show(notice);
      confirmed=null;notice='';
    }
    return {authenticate,synced};
  }
  return {mainKey,deviceKey,create,authStorage,protectSession:owner=>protectSession(owner),initialId:original};
})();
