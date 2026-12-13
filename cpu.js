// The observer only receives anonymous, visible positions. Its choice is a
// position in the last observation, never a persistent cup identifier.
const CupCPU = (() => {
  function observer(level, origin) {
    const skill = 1 - Math.exp(-level / 7);
    const interval = 245 - 205 * skill;
    let next = 0;
    let target = origin;
    let velocity = {x:0, y:0};
    function closest(points, prediction, noise) {
      let best = Infinity;
      let choice = 0;
      points.forEach(({x,y}, i) => {
        const cost = Math.hypot(x - prediction.x, y - prediction.y) + Math.random() * noise;
        if (cost < best) {
          best = cost;
          choice = i;
        }
      });
      return choice;
    }
    return {
      observe(time, points) {
        if (time < next) return;
        const prediction = {
          x: target.x + velocity.x * skill,
          y: target.y + velocity.y * skill
        };
        const point = points[closest(points, prediction, 112 * (1-skill))];
        velocity = {x:(point.x-target.x)*0.55, y:(point.y-target.y)*0.55};
        target = point;
        next = time + interval;
      },
      choose(points) {
        return closest(points, target, 170 * (1-skill));
      }
    };
  }

  function plan(level) {
    const count = level < 4 ? 3 : level < 9 ? 4 : 5;
    const steps = Math.min(18, 5 + level);
    const moves = [];
    const start = Math.floor(Math.random() * count);
    for (let i = 0; i < steps; i++) {
      const prev = moves[i-1];
      if (i>0 && level>=6 && prev[3] !== 'double' && Math.random()<.16) {
        moves.push([0,1,false,'double']);
        continue;
      }
      const a = i === 0 ? start : Math.floor(Math.random()*count);
      const options = [a-1,a+1,a-2,a+2].filter(k => k>=0 && k<count &&
        !(prev && prev.includes(a) && prev.includes(k)));
      const b = options[Math.floor(Math.random()*options.length)];
      const feint = i > 0 && Math.random() < Math.min(0.32, (level-1)*0.045);
      const rotate = level>=3 && !feint && Math.abs(a-b)===2 && Math.random()<.55;
      moves.push([a,b,feint,rotate?'rotate':'swap']);
    }
    return {
      count, start, moves, duration: Math.max(315, 910 - 48 * level),
      hazard: level >= 7 ? (level % 2 ? 'tunnel' : 'full') : level >= 3 ? 'image' : '',
      extraImage: level >= 11
    };
  }
  return {observer, plan};
})();
