import { portrait } from './everyday-team.js';

const tile = id =>
  document.querySelector(
    `.ws-map-tile[data-ws-id="${CSS.escape(id)}"], .ws-map-base-building[data-group-open="${CSS.escape(id)}"]`
  );

// Line up at HQ in the same order as the destinations. A shared starting
// point would hide managers headed in the same direction behind one another.
export function departureLanes(team) {
  if (team.length < 2) return new Map();
  const destinations = team
    .map(row => ({
      row,
      rect: tile(row.workspace_id)?.getBoundingClientRect()
    }))
    .filter(({ rect }) => rect?.width);
  destinations.sort((a, b) => a.rect.left - b.rect.left || a.rect.top - b.rect.top);
  const middle = (destinations.length - 1) / 2;
  return new Map(destinations.map(({ row }, i) => [row, (i - middle) / Math.max(1, middle / 2)]));
}

// Use the two rendered tiles, not guessed map coordinates. A missing endpoint
// falls back to the textual introduction in the receipt.
export function walkFromHQ(hq, row, lane) {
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
  const startX = center + (lane == null ? (side * from.width) / 4 : lane * size * 1.1);
  const startY = from.bottom - size / 4;
  const bend = (lane == null ? side : lane) * Math.min(size, from.width * 0.6);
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

// Start the whole group in this frame. Keep a single set of controls until
// the last animation finishes, even if a tile disappears during playback.
function startTogether(steps, start) {
  const motions = [];
  const skip = () => motions.forEach(motion => motion.skip());
  try {
    for (const step of steps) {
      const motion = start(step);
      if (motion) motions.push(motion);
    }
  } catch (error) {
    skip();
    throw error;
  }
  if (!motions.length) return null;
  return {
    done: Promise.all(motions.map(motion => motion.done)),
    skip,
    paused: false,
    pause(value) {
      this.paused = value;
      motions.forEach(motion => motion.pause(value));
    }
  };
}

// Presentation only: even Replay has no access to creation, layout or hire writes.
export async function playEveryday({ steps, version, current, frame, start, group, completed }) {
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
    const together = group && steps.length > 1;
    const scenes = together ? [group] : steps;
    for (const [index, step] of scenes.entries()) {
      if (stopped || !current() || !transition.isCurrent(handle)) break;
      motion = together ? startTogether(steps, start) : start(step, index);
      if (!motion) continue;
      const show = () =>
        transition.showStatus(handle, {
          title: together ? step.title : `${index + 1} of ${steps.length} · ${step.title}`,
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
    // Let the finished buildings and seated managers be seen before First
    // steps returns. The same dismissal paths can advance immediately.
    if (completed && motion && !stopped && current() && transition.isCurrent(handle)) {
      const title = completed();
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1000);
        motion = {
          skip() {
            clearTimeout(timer);
            resolve();
          }
        };
        transition.showStatus(handle, { title, actions: [{ label: 'Continue', run: skip }] });
      });
    }
  } finally {
    listeners.abort();
    skip();
    transition.release(handle, { reveal: current() });
  }
}
