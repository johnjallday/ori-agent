// Saved as a board: the view a person chose, and the cover drawn for a tile. A
// drawn cover comes from what the save already holds. Nothing is requested for
// it, and what it was drawn as is stored nowhere. A picture the person kept
// stands in its place: see saved-links-pictures.js.

import { isMapsLink } from './maps-links.js';
import { browserHost, el } from './saved-links-parts.js';

// ---- the view chosen last ----

// One word, list or board, and never a saved value.
const VIEW = 'ori:saved-links-view:v1';

// Even asking for the storage can fail, when a browser has it switched off.
const browserStorage = () => globalThis.localStorage;

/** The view chosen last in this browser, or '' when it keeps nothing. */
export function keptView(storage = browserStorage) {
  try {
    return storage().getItem(VIEW) === 'board' ? 'board' : 'list';
  } catch {
    return '';
  }
}

export function keepView(view, storage = browserStorage) {
  try {
    storage().setItem(VIEW, view);
  } catch {
    // Storage is off or full. The view still changes, for this visit.
  }
}

// ---- covers ----

const on = (host, ...sites) => sites.some(site => host === site || host.endsWith(`.${site}`));

// Told by the address alone, and only where it is plain. A channel, a profile
// or a site that is not here gets the plain cover.
const KINDS = [
  [
    'sound',
    (host, path) =>
      on(host, 'soundcloud.com') &&
      /^\/[^/]+\/(sets\/.|(?!(sets|tracks|popular-tracks|albums|reposts|likes|followers|following)(\/|$)).)/.test(
        path
      )
  ],
  ['sound', (host, path) => on(host, 'bandcamp.com') && /^\/(track|album)\/./.test(path)],
  [
    'sound',
    (host, path) =>
      host === 'open.spotify.com' &&
      /^\/(intl-[^/]+\/)?(track|album|playlist|episode|show)\/./.test(path)
  ],
  ['sound', (host, path) => host === 'music.youtube.com' && /^\/(watch|playlist)(\/|$)/.test(path)],
  [
    'sound',
    (host, path) =>
      host === 'music.apple.com' && /^\/([a-z]{2}\/)?(album|song|playlist)\/./.test(path)
  ],
  [
    'sound',
    (host, path) => host === 'podcasts.apple.com' && /^\/([a-z]{2}\/)?podcast\/./.test(path)
  ],
  ['video', host => host === 'youtu.be'],
  ['video', (host, path) => on(host, 'youtube.com') && /^\/(watch|shorts\/|live\/)/.test(path)],
  ['video', (host, path) => on(host, 'vimeo.com') && /^\/\d+/.test(path)],
  ['video', (host, path) => on(host, 'tiktok.com') && /^\/@[^/]+\/video\//.test(path)],
  ['video', (host, path) => on(host, 'instagram.com') && /^\/([^/]+\/)?reels?\/./.test(path)],
  ['picture', (host, path) => on(host, 'instagram.com') && /^\/([^/]+\/)?p\/./.test(path)],
  ['picture', (host, path) => on(host, 'pinterest.com') && /^\/pin\/./.test(path)],
  ['picture', (host, path) => on(host, 'flickr.com') && /^\/photos\/[^/]+\/\d+/.test(path)],
  ['post', (host, path) => on(host, 'x.com', 'twitter.com') && /\/status\/\d/.test(path)],
  ['post', (host, path) => on(host, 'threads.net', 'threads.com') && /\/post\/./.test(path)],
  ['post', (host, path) => host === 'bsky.app' && /\/post\/./.test(path)],
  ['post', (host, path) => on(host, 'reddit.com') && /\/comments\/./.test(path)]
];

/** What sort of link a save is, or 'plain' when its address does not say. */
export function kindOf({ url, host, places = [] }) {
  // An address Ori will not open, or this browser reads otherwise, says nothing.
  if (!host || browserHost(url) !== host) return 'plain';
  if (places.some(place => place.destination) || isMapsLink(url)) return 'place';
  const { pathname } = new URL(url);
  return KINDS.find(([, is]) => is(host, pathname))?.[0] || 'plain';
}

const bars = [14, 26, 40, 22, 50, 32, 60, 38, 24, 46, 64, 34, 20, 48, 30, 54, 18, 36, 26, 12];
const line = (x, y, width) => ['rect', { x, y, width, height: 5, rx: 2.5 }];
const DRAWINGS = {
  video: [
    ['rect', { x: 58, y: 14, width: 84, height: 62, rx: 10, opacity: 0.3 }],
    ['path', { d: 'M90 30v30l26-15z' }]
  ],
  picture: [
    ['rect', { x: 58, y: 14, width: 84, height: 62, rx: 6, opacity: 0.25 }],
    ['circle', { cx: 80, cy: 33, r: 7 }],
    ['path', { d: 'M64 70l22-22 14 13 13-18 23 27z', opacity: 0.8 }]
  ],
  sound: bars.map((height, i) => [
    'rect',
    {
      x: 11 + i * 9,
      y: 45 - height / 2,
      width: 5,
      height,
      rx: 2.5,
      opacity: i < 9 ? 1 : 0.45
    }
  ]),
  post: [
    [
      'path',
      {
        d: 'M66 12h68a10 10 0 0 1 10 10v30a10 10 0 0 1-10 10H92L76 78V62H66a10 10 0 0 1-10-10V22a10 10 0 0 1 10-10z',
        opacity: 0.3
      }
    ],
    line(70, 24, 60),
    line(70, 35, 46),
    line(70, 46, 54)
  ],
  place: [
    ['path', { d: 'M0 62 200 30v7L0 70zM58 0h7l22 90h-7zM142 0h7l-16 90h-7z', opacity: 0.25 }],
    [
      'path',
      {
        d: 'M100 14a19 19 0 0 0-19 19c0 14 19 36 19 36s19-22 19-36a19 19 0 0 0-19-19zm0 12a7 7 0 1 1 0 14 7 7 0 0 1 0-14z',
        'fill-rule': 'evenodd'
      }
    ]
  ],
  plain: [
    ['circle', { cx: 44, cy: 84, r: 52, opacity: 0.16 }],
    ['circle', { cx: 158, cy: 6, r: 62, opacity: 0.16 }]
  ]
};

/**
 * The cover of a tile. It is decoration, with no words in it. It is one part of
 * the tile, so a kept picture can stand in its place.
 */
export function drawCover(item) {
  const kind = kindOf(item);
  const cover = el('div', 'saved-links-cover');
  cover.dataset.cover = kind;
  cover.setAttribute('aria-hidden', 'true');
  const make = (tag, values) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.entries(values).forEach(([name, value]) => node.setAttribute(name, value));
    return node;
  };
  const drawing = make('svg', {
    viewBox: '0 0 200 90',
    // A map or a plain ground fills any width. An emblem is never cut.
    preserveAspectRatio: `xMidYMid ${['place', 'plain'].includes(kind) ? 'slice' : 'meet'}`,
    focusable: 'false'
  });
  drawing.append(...DRAWINGS[kind].map(([tag, values]) => make(tag, values)));
  cover.append(drawing);
  return cover;
}
