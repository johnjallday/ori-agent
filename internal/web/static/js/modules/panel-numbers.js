// The Team and settings page numbers its panels "01 / ROSTER", "02 / …". A
// panel a Home does not have (Profile, Sample Library) stays hidden, so the
// numbers follow the panels that are shown and none is skipped
// (home-songs-list B13). Text only: nothing here reads or changes data.

const INDEX = '.assistant-program-panel-index';

/** "07 / SAMPLE LIBRARY" -> "SAMPLE LIBRARY"; a text with no number stays. */
export function panelName(text) {
  return String(text || '')
    .replace(/^\s*\d+\s*\/\s*/, '')
    .trim();
}

/** Numbers the shown panels under root in document order; returns the count. */
export function numberPanels(root) {
  let shown = 0;
  for (const panel of root?.querySelectorAll?.('.assistant-program-panel') || []) {
    const index = panel.querySelector(INDEX);
    if (!index || panel.hidden) continue;
    shown += 1;
    const text = `${String(shown).padStart(2, '0')} / ${panelName(index.textContent)}`;
    if (index.textContent !== text) index.textContent = text;
  }
  return shown;
}

/** Numbers now, and again whenever a panel is shown or hidden. */
export function watchPanelNumbers(root) {
  numberPanels(root);
  if (!root || typeof MutationObserver !== 'function') return () => {};
  const observer = new MutationObserver(() => numberPanels(root));
  observer.observe(root, { attributes: true, attributeFilter: ['hidden'], subtree: true });
  return () => observer.disconnect();
}
