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
