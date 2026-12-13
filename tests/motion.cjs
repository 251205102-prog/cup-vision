const {test} = require('node:test');
const assert = require('node:assert/strict');
const motion = require('node:vm').runInNewContext(require('node:fs').readFileSync('motion.js','utf8')+'\nCupMotion');

test('all slot distances, feints, rotations and paired swaps clear the cup bounds', () => {
  for (let n=3;n<=5;n++) {
    const slots = Array.from({length:n},(_,i)=>({x:i*(n===5 ? 100 : 112),y:268}));
    for(let a=0;a<n;a++) for(let b=0;b<n;b++) {
      if (a===b) continue;
      for(const kind of ['swap','feint','rotate','double','double_feint','cascade']) {
        if (kind.startsWith('double') && (n<4 || (a!==0 && a!==n-2) || b!==a+1)) continue;
        if (kind==='cascade' && (n!==5 || Math.abs(a-b)!==2 || Math.min(a,b)===1)) continue;
        const cups = structuredClone(slots);
        const move = motion.path(slots,[a,b,kind.endsWith('feint'),kind],0);
        for(let f=0;f<=200;f++) {
          move(cups,f/200);
          cups.forEach(({x,y},i)=>{
            assert.ok(y>=148 && y<=378);
            for(let j=0;j<i;j++)
              assert.ok(Math.abs(x-cups[j].x)>=80 || Math.abs(y-cups[j].y)>=90,
                [kind,n,a,b,f,i,j].join('/'));
          });
        }
        assert.equal(cups[a].x,slots[kind.endsWith('feint')?a:b].x);
      }
    }
  }
});

test('daily pacing preserves the finish request and scoring deadlines',()=>{
  for (let question=1;question<=10;question++) {
    const count=5+question;
    const plan={duration:830-53*question,moves:[]};
    // Equal distances in odd-sized plans previously changed the total.
    const swap=[0,1,false];
    plan.moves=Array(count-2).fill(swap);
    let total=0;
    for(let i=0;i<count;i++) {
      if(i===count-4) assert.equal(total,i*plan.duration);
      if(i===count-2) plan.moves.push([0,4,false],[0,1,true]);
      total+=motion.duration(plan,i);
    }
    assert.equal(total,count*plan.duration);
  }
});
