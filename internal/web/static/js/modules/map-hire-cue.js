// Map rebuilds replace the button. Keep its clock for this page only; a new
// visit reads the saved flag, not the clock, so a refresh never replays it.
const startedAt = new Map();
const cueDuration = 3000;

export function observeMapHireCue(button, workspaceId) {
  if (!button || !workspaceId || !globalThis.IntersectionObserver) return;
  const key = `ori:map-hire-cue:${workspaceId}`;
  function paint(start) {
    const elapsed = performance.now() - start;
    if (elapsed >= cueDuration) return;
    button.style.setProperty('--ws-hire-cue-delay', `${-elapsed}ms`);
    button.classList.add('is-hire-cued');
  }
  if (startedAt.has(workspaceId)) {
    paint(startedAt.get(workspaceId));
    return;
  }
  try {
    if (localStorage.getItem(key)) return;
  } catch {
    // The in-page clock still prevents a replay when storage is unavailable.
  }
  const observer = new IntersectionObserver(
    entries => {
      if (!button.isConnected || !entries.some(entry => entry.intersectionRatio >= 0.5)) return;
      observer.disconnect();
      const start = performance.now();
      startedAt.set(workspaceId, start);
      try {
        localStorage.setItem(key, '1');
      } catch {
        // Storage is optional; never block hiring.
      }
      paint(start);
    },
    { threshold: 0.5 }
  );
  observer.observe(button);
  return observer;
}
