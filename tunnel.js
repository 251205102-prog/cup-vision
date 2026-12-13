// One visual timeline for all stages, monitors and recorded challenges.
// The wire format and historical URLs still identify this slot as "blackout".
const TunnelVision = (() => {
  const closeMs = 150, holdMs = 400, recoverMs = 650;
  const duration = closeMs + holdMs + recoverMs;
  const fullMs = 350;
  const time = mode => mode.fullBlackout ? fullMs : duration;
  const title = mode => mode.fullBlackout ? 'ブラックアウト 0.35秒' : label+' 1.2秒';
  const label = '視野狭窄（TUNNEL VISION）';
  const active = new Map();

  // One shared use. Tapping the selected effect again turns the slot off.
  function toggle(mode,full) {
    mode.blackoutOn = !mode.blackoutOn || mode.fullBlackout !== full;
    mode.fullBlackout = mode.blackoutOn && full;
  }

  function frames(floor = 16) {
    const scale = 1 + Math.max(0,40-Math.max(16,floor))/120;
    const narrow = {transform:`scale(${scale})`,opacity:1};
    const open = {transform:'scale(3.8)',opacity:0};
    return [
      {...open,offset:0,easing:'ease-in-out'},
      {...narrow,offset:closeMs/duration},
      {...narrow,offset:(closeMs+holdMs)/duration,easing:'ease-in-out'},
      {...open,offset:1}
    ];
  }

  // Radius of the usable central region for the CPU's anonymous observations.
  function trackingRadius(width,remaining) {
    const strength = Math.max(0,Math.min(1,(duration-remaining)/closeMs,remaining/recoverMs));
    return width*(.6-.488*strength);
  }

  function clear(layer) {
    active.get(layer)?.cancel();
    active.delete(layer);
    layer.classList.remove('active','soft','full-dark');
  }

  function play(layer, reduced, {floor,elapsed=0,full=false,ms=full ? fullMs : duration}={},schedule) {
    clear(layer);
    if (elapsed>=ms) return;
    layer.classList.toggle('soft',reduced);
    layer.classList.toggle('full-dark',full);
    layer.classList.add('active');
    // End on a transparent frame even if the browser defers the finish callback.
    const keyframes = full ? [{opacity:1,easing:'step-end'},{opacity:0}] : frames(floor);
    const animation = layer.animate(keyframes,{duration:ms,fill:'backwards'});
    active.set(layer,animation);
    if (elapsed>0) animation.currentTime = elapsed;
    animation.onfinish = () => {
      if (active.get(layer)===animation) clear(layer);
    };
    // A throttled tab can advance its animation timeline only once per second.
    // The game timer also pauses on disconnect and honors the restored offset.
    schedule?.(animation.onfinish,ms-elapsed);
  }

  // Compress an old recording's effect only when its next flash needs the slot.
  function replayDuration(event, hazards, tickMs, limit=duration) {
    const flash = hazards.find(h=>h.kind==='flash' && h.tick>event.tick);
    return flash ? Math.min(limit,(flash.tick-event.tick)*tickMs) : limit;
  }

  return {toggle,time,title,fullMs,duration,label,frames,play,clear,replayDuration,trackingRadius};
})();
