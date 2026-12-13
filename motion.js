// Slot-based motion. Reuse the same time curve for every member of a group.
// Each path starts/ends at rest, even when the next move reverses direction.
const CupMotion = (() => {
  function ease(t) {
    const ramp = .22;
    if (t > 1-ramp) return 1-ease(1-t);
    if (t >= ramp) return (t-ramp/2)/(1-ramp);
    const u = t/ramp;
    return ramp * (u ** 3 - .5 * u ** 4) / (1-ramp);
  }

  function path(slots, [a,b,feint,kind], index) {
    const span = Math.abs(a-b);
    const direction = Math.sign(b-a);
    // Repeated pairs continue around the loop instead of retracing it.
    const sign = direction * ((a+b)%2 ? 1 : -1);
    const routes = [[a,b,sign]];
    if (kind === 'rotate' || kind === 'cascade') {
      // A contiguous row shifts one slot as a group under the returning cup.
      for (let k=b; k!==a; k-=direction) routes.push([k,k-direction,-sign]);
    } else {
      routes.push([b,a,-sign]);
    }
    if (kind === 'double' || kind === 'double_feint' || kind === 'cascade') {
      const c = Math.min(a,b) === 0 ? slots.length-2 : 0;
      routes.push([c,c+1,-sign],[c+1,c,sign]);
    }
    // Long passes climb into a clear lane before crossing stationary cups.
    // Sample arc length once so the corners don't accelerate the cups.
    const height = span === 1 ? 84 + (index%3)*6 : 110;
    const width = Math.abs(slots[b].x-slots[a].x);
    const samples = [];
    let length = 0;
    for (let j=0; j<=64; j++) {
      const angle = Math.PI*j/64;
      const x = (1-Math.cos(angle))/2;
      const s = Math.sin(angle);
      const y = height*s/(span===1 ? 1 : Math.sqrt(.04+.96*s*s));
      const prev = samples[j-1];
      if (prev) length += Math.hypot(width*(x-prev.x), y-prev.y);
      samples.push({x,y,length});
    }
    return (cups,t) => {
      const d = length * (feint ? .39*ease(1-Math.abs(2*t-1)) : ease(t));
      let j=1;
      while (j<64 && samples[j].length<d) j++;
      const prev = samples[j-1], next = samples[j];
      const f = (d-prev.length)/(next.length-prev.length);
      const x = prev.x+(next.x-prev.x)*f;
      const y = prev.y+(next.y-prev.y)*f;
      for (const [from,to,side] of routes) {
        cups[from].x = slots[from].x + (slots[to].x-slots[from].x)*x;
        cups[from].y = slots[from].y + side*y;
      }
    };
  }

  // Keep each pair's total time constant for daily scoring and tail requests.
  function duration(plan,i) {
    const offset = plan.moves.length%2;
    if (i<offset) return plan.duration;
    const first = i-(i-offset)%2;
    if (!plan.moves[first+1]) return plan.duration;
    const weight = ([a,b,f]) => f ? .65 : Math.abs(a-b);
    const delta = Math.sign(weight(plan.moves[first])-weight(plan.moves[first+1])) || (first%4<2 ? 1 : -1);
    // Keep the server clock exact. On upper floors accelerate the shorter
    // move, but never rush two long passes or drop below 310 ms.
    const upper = plan.pace>14;
    const floor = upper ? (Math.min(weight(plan.moves[first]),weight(plan.moves[first+1]))>=2 ? 335 : 310) : 290;
    const variation = Math.min(plan.duration*(plan.pace || 14)/100,Math.max(0,plan.duration-floor));
    return plan.duration + Math.round(variation)*delta*(i===first ? 1 : -1);
  }
  return {path,duration};
})();
