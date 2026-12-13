// One visual timeline for all stages, monitors and recorded challenges.
// The wire format and historical URLs still identify this slot as "blackout".
const TunnelVision = (() => {
  const closeMs = 150, holdMs = 300, recoverMs = 550;
  const duration = closeMs + holdMs + recoverMs;
  const label = '視野狭窄（TUNNEL VISION）';
  const active = new Map();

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
    return width*(.6-.46*strength);
  }

  function clear(layer) {
    active.get(layer)?.cancel();
    active.delete(layer);
    layer.classList.remove('active','soft');
  }

  function play(layer, reduced, {floor,elapsed=0,ms=duration}={}) {
    clear(layer);
    if (elapsed>=ms) return;
    layer.classList.toggle('soft',reduced);
    layer.classList.add('active');
    const animation = layer.animate(frames(floor),{duration:ms,fill:'both'});
    active.set(layer,animation);
    if (elapsed>0) animation.currentTime = elapsed;
    animation.onfinish = () => {
      if (active.get(layer)===animation) clear(layer);
    };
  }

  // Compress an old recording's effect only when its next flash needs the slot.
  function replayDuration(event, hazards, tickMs) {
    const flash = hazards.find(h=>h.kind==='flash' && h.tick>event.tick);
    return flash ? Math.min(duration,(flash.tick-event.tick)*tickMs) : duration;
  }

  return {duration,label,frames,play,clear,replayDuration,trackingRadius};
})();
