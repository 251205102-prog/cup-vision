const {test} = require('node:test');
const assert = require('node:assert/strict');
const motion = require('node:vm').runInNewContext(require('node:fs').readFileSync('motion.js','utf8')+'\nCupMotion');

test('all slot distances, feints, rotations and paired swaps clear the cup bounds', () => {
  for (let n=3;n<=5;n++) {
    const slots = Array.from({length:n},(_,i)=>({x:i*(n===5 ? 100 : 112),y:268}));
    for(let a=0;a<n;a++) for(let b=0;b<n;b++) {
      if (a===b) continue;
      for(const kind of ['swap','feint','rotate','double']) {
        if (kind==='double' && (n<4 || a!==0 || b!==1)) continue;
        const cups = structuredClone(slots);
        const move = motion.path(slots,[a,b,kind==='feint',kind],0);
        for(let f=0;f<=200;f++) {
          move(cups,f/200);
          cups.forEach(({x,y},i)=>{
            assert.ok(y>=148 && y<=378);
            for(let j=0;j<i;j++)
              assert.ok(Math.abs(x-cups[j].x)>=80 || Math.abs(y-cups[j].y)>=90,
                [kind,n,a,b,f,i,j].join('/'));
          });
        }
        assert.equal(cups[a].x,slots[kind==='feint'?a:b].x);
      }
    }
  }
});
