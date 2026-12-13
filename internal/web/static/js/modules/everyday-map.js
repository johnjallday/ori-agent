import { portrait } from './everyday-team.js';

// Use the two rendered tiles, not guessed map coordinates. A missing endpoint
// falls back to the textual introduction in the receipt.
export function walkFromHQ(hq, row) {
  const tile = id => document.querySelector(`.ws-map-tile[data-ws-id="${CSS.escape(id)}"]`);
  const from = tile(hq)?.querySelector('.ws-map-struct')?.getBoundingClientRect();
  const destination = tile(row.workspace_id);
  const to = destination?.querySelector('.ws-map-struct')?.getBoundingClientRect();
  if (!from?.width || !to?.width) return null;
  const slot = destination
    .querySelector('.ws-map-tile-team :is(.agent-avatar, .home-agent-face-slot, .ws-map-av-figure)')
    ?.getBoundingClientRect();
  const walker = portrait(row.manager, row.character);
  if (!walker.animate) return null;
  walker.classList.add('everyday-walker');
  document.body.append(walker);
  const size = walker.getBoundingClientRect().width;
  const endX = slot?.width ? slot.left + slot.width / 2 : to.left + to.width / 2;
  const endY = slot?.width ? slot.top + slot.height / 2 : to.bottom - size / 4;
  // Leave on the nearer side of HQ and bow around its label and message.
  const center = from.left + from.width / 2;
  const side = endX < center ? -1 : 1;
  const startX = center + (side * from.width) / 4;
  const startY = from.bottom - size / 4;
  const bend = side * Math.min(size, from.width * 0.6);
  // Ease the last stride into the real portrait at the current map zoom.
  const steps = Array.from({ length: 13 }, (_, i) => {
    const t = i / 12;
    const x = startX + (endX - startX) * t + bend * Math.sin(Math.PI * t);
    const y = startY + (endY - startY) * t - (i % 2 ? 6 : 0);
    const landing = i === 12;
    const tilt = landing ? 0 : i % 2 ? 5 : -5;
    const scale = landing && slot?.width ? slot.width / size : 1;
    return {
      transform: `translate(${x - size / 2}px, ${y - size / 2}px) rotate(${tilt}deg) scale(${scale})`,
      offset: landing ? 1 : t * 0.8,
      easing: i === 11 ? 'ease-in-out' : 'linear'
    };
  });
  const action = walker.animate(steps, { duration: 2200, fill: 'both' });
  const done = action.finished.catch(() => {}).finally(() => walker.remove());
  return {
    done,
    skip: () => action.cancel(),
    get paused() {
      return action.playState === 'paused';
    },
    pause: value => (value ? action.pause() : action.play())
  };
}

// Presentation only: even Replay has no access to creation, layout or hire writes.
export async function playEveryday({ steps, version, current, frame, start }) {
  const transition = window.OriCreationTransition;
  if (
    !steps.length ||
    !transition ||
    transition.blocksReveal() ||
    document.hidden ||
    !current() ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  let motion;
  let stopped = false;
  const skip = () => {
    stopped = true;
    motion?.skip();
  };
  const handle = transition.enter({
    owner: 'everyday',
    generation: version,
    token: steps.map(step => step.workspace_id).join(','),
    onUserOpen: skip
  });
  if (!handle) return;
  const listeners = new AbortController();
  const listen = (event, fn) => document.addEventListener(event, fn, { signal: listeners.signal });
  try {
    transition.accept(handle);
    listen('visibilitychange', skip);
    listen('ori:home-view-changed', skip);
    listen('personal-assistant:closed', skip);
    listen('keydown', event => {
      if (event.key === 'Escape') skip();
    });
    if (!frame()) return;
    for (const [index, step] of steps.entries()) {
      if (stopped || !current() || !transition.isCurrent(handle)) break;
      motion = start(step, index);
      if (!motion) continue;
      const show = () =>
        transition.showStatus(handle, {
          title: `${index + 1} of ${steps.length} · ${step.title}`,
          detail: step.detail,
          actions: [
            {
              label: motion.paused ? 'Resume' : 'Pause',
              run: () => {
                motion.pause(!motion.paused);
                show();
              }
            },
            { label: 'Skip animation', run: skip }
          ]
        });
      show();
      if (index === 0)
        document.querySelector('[data-creation-map-status] button')?.focus({ preventScroll: true });
      await motion.done;
    }
  } finally {
    listeners.abort();
    skip();
    transition.release(handle, { reveal: current() });
  }
}
