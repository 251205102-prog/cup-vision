// Rank is a presentation of the existing Elo value. There is no second RP balance.
const VisionRanks = (() => {
  const tiers = [
    ['SCOUT',100,'#b7c6d8'],
    ['FOCUS',800,'#6de998'],
    ['TRACKER',1000,'#47dfff'],
    ['OBSERVER',1200,'#7395ff'],
    ['SPECTRUM',1400,'#be88ff'],
    ['PRISM',1600,'#ff70ba'],
    ['OMNIVISION',1800,'#ffc256']
  ];
  const index = rating => tiers.findLastIndex(([,min]) => rating >= min);

  function emblem(i) {
    // Faceted lens with a split iris. The surrounding optics grow with the tier.
    const color = tiers[i][2];
    const edge = ['M50 16 82 49 50 84 18 49Z','M50 11 84 33 84 64 50 89 16 64 16 33Z',
      'M50 7 90 48 50 93 10 48Z','M50 6 81 18 91 52 50 94 9 52 19 18Z'][Math.min(i,3)];
    const rings = Array.from({length:Math.min(i,3)},(_,j) =>
      '<path d="M15 40 50 5 85 40 74 35 50 12 26 35Z" transform="translate(0 ' + j*7 + ')" />').join('');
    return `<svg class="optic" viewBox="0 0 100 100" aria-hidden="true" style="color:${color}">
      <path d="${edge}" fill="#111c32" stroke="currentColor" stroke-width="3"/>
      <g fill="currentColor">${rings}
        <path d="M50 92 17 55 37 67 50 76 63 67 83 55Z"/>
        <path d="M7 48Q50 4 93 48Q50 92 7 48Z"/>
        ${i >= 2 ? '<path d="M1 35 23 45 13 51 23 66 6 55ZM99 35 77 45 87 51 77 66 94 55Z"/>' : ''}
        ${i >= 4 ? '<path d="M4 17 28 24 15 36ZM96 17 72 24 85 36ZM21 78 37 84 50 100 63 84 79 78 50 91Z"/>' : ''}
        ${i >= 5 ? '<path fill="#fff" d="M50 0 55 12 50 24 45 12Z M5 62 11 72 5 82 0 72ZM95 62 100 72 95 82 89 72Z"/>' : ''}
        ${i === 6 ? '<circle cx="50" cy="48" r="45" stroke="#ffdd88" stroke-width="2" stroke-dasharray="2 4" fill="none"/>' : ''}
      </g>
      <path d="M7 48 50 25 93 48 50 34Z M17 55 50 92 37 68Z" fill="white" opacity=".65"/>
      <path d="M50 92 83 55 63 68Z M7 48 50 71 93 48 50 60Z" fill="#071733" opacity=".45"/>
      <path d="M17 48Q50 17 83 48Q50 79 17 48" fill="#0b1725"/>
      <circle cx="50" cy="48" r="14" fill="currentColor"/>
      <path d="M50 36 61 48 50 60 39 48Z" fill="#072438"/>
      <path d="M50 39 53 48 50 57 47 48Z" fill="white"/>
      <circle cx="56" cy="41" r="3" fill="#fff"/>
    </svg>`;
  }

  function badge(rating, detail = false) {
    const i = index(rating);
    const node = document.createElement('span');
    if (i < 0) return node;
    const [name,min,color] = tiers[i];
    const next = tiers[i+1];
    node.className = detail ? 'rank-badge detailed' : 'rank-badge';
    node.style.setProperty('--tier',color);
    node.innerHTML = emblem(i) + '<span><b>' + name + '</b></span>';
    if (detail) {
      const progress = document.createElement('progress');
      progress.max = next ? next[1]-min : 1;
      progress.value = next ? rating-min : 1;
      progress.setAttribute('aria-label','ランク進捗');
      const label = document.createElement('small');
      label.textContent = next ? next[0] + ' まで ' + (next[1]-rating) + ' RP' : '最高ランク';
      node.lastElementChild.append(progress,label);
    }
    return node;
  }
  function result(node,before,after) {
    const up = index(after) > index(before);
    node.classList.toggle('promotion',up);
    node.replaceChildren(badge(after,true));
    if (up) node.prepend('RANK UP　昇格！');
  }
  return {index,badge,result,tiers};
})();
