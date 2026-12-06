// Tab-scoped navigation only. A hint is never a folder selection or grant.
export function shelfFolderOffer(raw, now = Date.now()) {
  try {
    const hint = JSON.parse(raw);
    if (hint?.expires > now && /^music-source-[0-9a-f-]{36}$/.test(hint.id)) return hint;
  } catch (_) {
    /* The native picker remains available in settings. */
  }
  return null;
}
export function folderHintValue(homeID, key) {
  try {
    return sessionStorage.getItem(`music-${key}:${homeID}`);
  } catch (_) {
    return null;
  }
}
export function saveFolderHint(homeID, key, value) {
  try {
    if (value == null) sessionStorage.removeItem(`music-${key}:${homeID}`);
    else sessionStorage.setItem(`music-${key}:${homeID}`, value);
  } catch (_) {
    /* The current card still works without persistence. */
  }
}
export function readFolderOffer(homeID) {
  return shelfFolderOffer(folderHintValue(homeID, 'folder'));
}
export function hasMapFolderSetup(homeID) {
  return Boolean(readFolderOffer(homeID) || folderHintValue(homeID, 'connected-root'));
}
