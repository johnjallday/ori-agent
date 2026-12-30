const paints = [
  ['#dcffef', '#97edc6', '#61cda2', '#41a780', '#24705b', '#13553f'],
  ['#fff0c9', '#ffda94', '#f7b85f', '#d2893a', '#a66021', '#834619'],
  ['#f0e7ff', '#d2bfff', '#b095ea', '#906fcb', '#684999', '#52357f'],
  ['#e2f1ff', '#b7dbff', '#82b4f4', '#5b94da', '#3f6dab', '#224e89']
];
const stamps = [
  '<path d="M-17 6v-6a17 17 0 1 1 34 0v6"/><path d="M-17 2q0-3 3-3h4v15h-3q-4 0-4-4zM17 2q0-3-3-3h-4v15h3q4 0 4-4z"/>',
  '<path d="m-10-10-11 10 11 10M10-10 21 0 10 10M4-15l-8 30"/>',
  '<path d="M-15-14h30v30H-15Zm7 7H8M-8 0H8M-8 7h9"/>',
  '<path d="M0-18l5.8 11.7L19-4.4 9.5 4.8l2.2 13L0 11.6l-11.7 6.2 2.2-13L-19-4.4l13.2-1.9Z"/>'
];
let uniqueID = 0;
// Only these fixed paths and colors enter SVG markup.
export function illustratedFolder(i, title) {
  const mark = /music|studio|audio|recording/i.test(title)
    ? 0
    : /software|programming|code|development/i.test(title)
      ? 1
      : /record|receipt|tax|paper|document/i.test(title)
        ? 2
        : 3;
  const [rim, top, main, base, edge, ink] = paints[i % paints.length],
    stamp = stamps[mark],
    p = 'group-art-' + ++uniqueID;
  const face =
    'M9 37 Q9 30 16 30 H124 Q131 30 131 37 L127.6 95 Q127 103 119 103 H21 Q13 103 12.4 95 Z';
  return `<svg class="shelf-art" viewBox="0 0 140 116" fill="none" aria-hidden="true">
 <defs>
 <linearGradient id="${p}-back" x2="0" y2="1"><stop stop-color="${top}"/><stop offset=".23" stop-color="${base}"/><stop offset="1" stop-color="${edge}"/></linearGradient>
 <linearGradient id="${p}-front" x1=".14" x2=".28" y2="1"><stop stop-color="${top}"/><stop offset=".53" stop-color="${main}"/><stop offset="1" stop-color="${base}"/></linearGradient>
 <linearGradient id="${p}-lip" x2="0" y2="1"><stop stop-color="${rim}"/><stop offset="1" stop-color="${top}" stop-opacity=".35"/></linearGradient>
 <linearGradient id="${p}-pages" x2="0" y2="1"><stop stop-color="#fffdf4"/><stop offset="1" stop-color="#d7d4c9"/></linearGradient>
 </defs>
 <path d="M12 91V16 Q12 8 20 8 H49 Q54 8 58 12 L63 17 H120 Q128 17 128 25 V91 Q128 103 116 103 H24 Q12 103 12 91Z" fill="url(#${p}-back)" stroke="${edge}" stroke-width="1.1"/>
 <path d="M13 20V16 Q13 9 20 9 H49 Q54 9 57 13 L63 18 H119 Q127 18 127 25" stroke="${rim}" stroke-opacity=".85" stroke-width="1.2"/>
 <path d="M21 31V24 Q21 20 25 20H114 Q119 20 119 25V32" fill="${edge}" opacity=".47"/>
 <rect x="20" y="21.5" width="100" height="25" rx="4" fill="url(#${p}-pages)"/>
 <path d="M18 35v-6q0-4 4-4h96q4 0 4 4v6" fill="#a9a499"/>
 <path d="M18 35v-5q0-4 4-4h96q4 0 4 4v5" fill="#fffdf7"/>
 <path d="${face}" fill="${edge}" transform="translate(0 2.2)" stroke="${edge}" stroke-width="1.3"/>
 <path d="${face}" fill="url(#${p}-front)" stroke="url(#${p}-lip)" stroke-width="1.5"/>
 <path d="M12 39q0-6 6-6h104q6 0 6 6" stroke="#fff" stroke-opacity=".23" stroke-width="1.4"/>
 <path d="M18 97q1.5 3 6 3h92q4.5 0 6-3" stroke="${rim}" opacity=".32"/>
 <g stroke-linecap="round" stroke-linejoin="round" stroke-width="3.8">
 <g transform="translate(70 68.6)" stroke="${rim}" opacity=".44">${stamp}</g>
 <g transform="translate(70 67)" stroke="${ink}" opacity=".9">${stamp}</g></g></svg>`;
}
export function miniFolder() {
  return `<svg class="small-folder" viewBox="0 0 48 39" aria-hidden="true" fill="currentColor">
 <path d="M3 34V6Q3 2 7 2H18L23 7H41Q45 7 45 11V34Z" opacity=".73"/>
 <path d="M6 15V10H42V15" fill="#f6f3e7"/>
 <path d="M2 16Q2 12 6 12H42Q46 12 46 16L44.5 33Q44 37 40 37H8Q4 37 3.5 33Z" stroke="currentColor" stroke-width="1.2"/>
 <path d="M4 16Q4 13.2 7 13.2H41Q44 13.2 44 16L43.5 20H4.5Z" fill="#fff" opacity=".17"/>
 <path d="M5 34Q6 36 9 36H39Q42 36 43 34" fill="none" stroke="#153444" opacity=".28" stroke-width="1.2"/></svg>`;
}
