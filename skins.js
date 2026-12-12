// All finishes use the same outline and viewport. The pattern is independent of
// the slot, cup ID and game state. Keys only namespace SVG paint servers.
function cupFinish(key,skin) {
  const finishes = {
    CARBON: ['#11151e','#4b5663','#11151b','#ff7720',
      '<pattern id="weave_KEY" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><path d="M0 3h6M6 9h6" stroke="#01030a" stroke-width="5" opacity=".5"/></pattern>',
      '<path fill="url(#weave_KEY)" d="M0 0h96v108H0z"/><path d="M10 80h76M10 85h76" stroke="#ff7826" stroke-width="3"/>'],
    FROST: ['#22669c','#bcf8ff','#1789ca','#ddfaff','',
      '<path fill="#efffff" opacity=".58" d="M10 66 34 28 49 87 65 38 96 84V110H0ZM8 6 36 57 54 8 65 43 88 7Z"/><path d="M13 77 43 55 62 74 85 36M43 55 49 24" stroke="white" stroke-width="2"/>'],
    GOLD: ['#7d3b00','#fff8ab','#e6960c','#fff0a2','',
      '<path d="M10 28h80M10 78h80M10 84h80" stroke="#7a4000" stroke-width="3"/><path d="M48 34 65 54 48 73 31 54Z" fill="#975200" stroke="#ffeda0" stroke-width="3"/><path d="M48 41 58 54 48 65 38 54Z" fill="#ffec89"/>'],
    NEON: ['#1b063c','#652682','#251347','#df71ff','',
      '<path d="M12 40 48 64 84 40M12 63 48 87 84 63" stroke="#ba2bfa" stroke-width="11"/><path d="M12 40 48 64 84 40M12 63 48 87 84 63" stroke="#ffe0ff" stroke-width="3"/><path d="M12 29 48 52 84 29" stroke="#51f7ff" stroke-width="3"/>'],
    PRISM: ['#763dd6','#88fcff','#e671b3','#fff7c8','',
      '<path fill="#442e98" d="M20 20 48 62 12 92ZM70 15 86 95 50 64Z"/><path fill="#30e2ea" d="M12 92 48 62 39 99Z"/><path fill="#ff90d4" d="M20 20 48 62 34 19Z"/><path fill="#ffdd74" d="M48 62 70 15 62 55Z"/><path d="M11 92 48 62 70 15M20 20 48 62 85 94" stroke="white" stroke-width="2"/>']
  };
  if (!Object.hasOwn(finishes,skin)) return null;
  const [base,shine,mid,rim,defs,art] = finishes[skin];
  const body='M22 14 C22 9, 74 9, 74 14 L84 94 C84 100, 12 100, 12 94 Z';
  return `<svg viewBox="0 0 96 108" width="100%" height="100%" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs><clipPath id="shell_KEY"><path d="${body}"/></clipPath>
      <linearGradient id="metal_KEY"><stop stop-color="${base}"/><stop offset=".28" stop-color="${shine}"/>
        <stop offset=".52" stop-color="${mid}"/><stop offset=".88" stop-color="${base}"/><stop offset="1" stop-color="${mid}"/></linearGradient>${defs}</defs>
    <path d="${body}" fill="url(#metal_KEY)" stroke="${rim}" stroke-width="2"/>
    <g clip-path="url(#shell_KEY)">${art}<path fill="#fff" opacity=".19" d="M26 18H34L27 95H16Z"/></g>
    <ellipse cx="48" cy="14" rx="26" ry="5.5" fill="${mid}" stroke="${rim}" stroke-width="1.5"/>
    <ellipse cx="48" cy="94" rx="36" ry="6.5" fill="${base}" opacity=".68"/>
    <path d="M13 90Q48 97 83 90" stroke="${rim}" stroke-width="3"/></svg>`.replaceAll('KEY',key);
}
