// A tab hint names a server-issued offer, never a folder selection or a grant.
export function shelfFolderOffer(raw, now = Date.now()) {
  try {
    const hint = JSON.parse(raw);
    if (hint?.expires > now && /^music-source-[0-9a-f-]{36}$/.test(hint.id)) return hint;
  } catch (_) {
    /* A fresh folder selection is always available in settings. */
  }
  return null;
}

export function readFolderOffer(homeID) {
  try {
    return shelfFolderOffer(sessionStorage.getItem(`music-folder:${homeID}`));
  } catch (_) {
    return null;
  }
}

// Both surfaces share one optional first prompt and one resumable review. Only
// a successful folder connection (or an already-connected root) spends it.
export async function bindFolderOffer(panel, button) {
  const hint = readFolderOffer(panel.workspaceId);
  if (!hint || panel.readOnly) return;
  const key = `music-folder:${panel.workspaceId}`;
  const folder = hint.folder || 'this folder';
  button.textContent = `Review folder: ${folder}`;
  button.hidden = false;
  panel.onOfferConsumed = offer => {
    if (offer !== hint.id) return;
    button.hidden = true;
    try {
      if (readFolderOffer(panel.workspaceId)?.id === offer) sessionStorage.removeItem(key);
    } catch (_) {
      /* A storage failure must not interrupt a confirmed connection. */
    }
  };
  const review = async () => {
    if (panel.busy || panel.readOnly) return;
    if (readFolderOffer(panel.workspaceId)?.id !== hint.id) {
      button.hidden = true;
      panel.status(
        'This folder offer is no longer available. Choose a folder in Team and settings.'
      );
      return;
    }
    panel.offerID = hint.id;
    if (panel.state.initialized) await panel.addFolder(button);
    else await panel.initialize(button);
  };
  button.addEventListener('click', review);
  if (hint.prompted) return;
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...hint, prompted: true }));
  } catch (_) {
    /* Storage is optional. */
  }
  if (
    await panel.confirm(
      `Add ${folder} to your song shelf?`,
      [
        'Your workspace no longer gives agents access to this folder. Review connecting it to the Home’s library instead.',
        'You’ll choose what to list separately. No files move and no song workspaces are created.'
      ],
      'Review folder',
      button,
      { cancelLabel: 'Not now' }
    )
  )
    await review();
}
