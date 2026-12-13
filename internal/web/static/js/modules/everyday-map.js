import { portrait } from './everyday-team.js';

// Use the two rendered tiles, not guessed map coordinates. A missing endpoint
// falls back to the textual introduction in the receipt.
export function walkFromHQ(hq, row) {
  const bounds = id =>
    document
      .querySelector(`.ws-map-tile[data-ws-id="${CSS.escape(id)}"] .ws-map-struct`)
      ?.getBoundingClientRect();
  const from = bounds(hq);
  const to = bounds(row.workspace_id);
  if (!from?.width || !to?.width) return null;
  const walker = portrait(row.manager, row.character);
  walker.classList.add('everyday-walker');
  document.body.append(walker);
  const steps = Array.from({ length: 13 }, (_, i) => {
    const t = i / 12;
    const x = (from.left + from.width / 2) * (1 - t) + (to.left + to.width / 2) * t;
    const y = from.bottom * (1 - t) + to.bottom * t - (i % 2 ? 6 : 0);
    return {
      transform: `translate(${x - 25}px, ${y - 38}px) rotate(${i % 2 ? 5 : -5}deg)`,
      offset: t * 0.8
    };
  });
  steps.push({ ...steps.at(-1), offset: 1 });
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
