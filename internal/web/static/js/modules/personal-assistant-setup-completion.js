// Inert presentation of a canonical receipt. The caller supplies the existing
// receipt reader's view; this module owns no reads, mutations or persistence.
const WORKSPACE = /^\/workspaces\/[a-z0-9][a-z0-9-]*\/?$/;
// A Home receipt leads to the Home: its map with the manager's drawer open, its
// Songs dialog (home-songs-list B14), or (an older, saved receipt's) the
// library on its Team and settings page.
export const HOME_RECEIPT_ROUTE =
  /^\/workspaces\/[a-z0-9][a-z0-9-]*(?:\?mode=map&panel=assistant|\?panel=songs|\/assistant#projectLibraryPanel)$/;

function settledReceipt(offer, receipt) {
  return Boolean(
    offer?.status === 'resolved' &&
    receipt?.visible &&
    (!offer.setup || offer.setup.status === 'done') &&
    ['project', 'home', 'group'].includes(offer.outcome?.kind)
  );
}

export function setupCompletionView(offer, receipt) {
  if (
    !settledReceipt(offer, receipt) ||
    receipt.gone ||
    ['trashed', 'removed'].includes(offer.workspace_gone)
  )
    return { ready: false };
  const route = String(offer.outcome.route || '');
  const href = receipt.batch ? route : String(receipt.route || '');
  if (!(receipt.home ? HOME_RECEIPT_ROUTE : WORKSPACE).test(href)) return { ready: false };
  const rows = Array.isArray(offer.outcome.receipt) ? offer.outcome.receipt : [];
  const name = String(
    receipt.homeName ||
      (receipt.group ? offer.subject?.name : rows.find(row => row.kind === 'workspace')?.name) ||
      offer.subject?.name ||
      'Workspace'
  ).trim();
  const facts = [];
  if (receipt.group) {
    const members = rows.filter(row => row.kind === 'workspace').length;
    if (members) facts.push(`${members} workspaces`);
  } else if (rows.some(row => row.kind === 'folder')) facts.push('Folder linked');
  const entry = rows.find(
    row => row.kind === 'folder' && typeof row.name === 'string' && row.name.startsWith('Opens ')
  );
  if (entry) facts.push(entry.name);
  const assigned = rows.filter(row => row.kind === 'agent' && row.assigned === true && row.name);
  if (assigned.length === 1) facts.push(`${assigned[0].name} assigned`);
  else if (assigned.length > 1) facts.push(`${assigned.length} agents assigned`);
  return {
    ready: true,
    name,
    headline: `✓ ${name} is ready`,
    facts: facts.join(' · '),
    href,
    openLabel: receipt.home ? `Open ${name}` : receipt.group ? receipt.openLabel : 'Open workspace'
  };
}

// Unstarted work belongs in the workspace, not as another post-setup prompt.
// Live task controls and saved output remain separate from setup success.
export function setupTaskVisible(firstLook, completion) {
  return Boolean(firstLook?.visible && !(completion?.ready && firstLook.state === 'seeded'));
}

// Saved output only. No new summary, task or synthetic conversation turn.
export function completedTaskView(offer, firstLook, completion) {
  if (!completion?.ready || !firstLook?.visible || firstLook.state !== 'finished')
    return { visible: false };
  return {
    visible: true,
    title: offer.first_task?.recipe === 'folder_summary' ? 'Summary' : 'First run result',
    excerpt: String(firstLook.excerpt || ''),
    next: String(firstLook.next || offer.first_task?.next_request || '').trim(),
    actions: firstLook.actions.filter(action => action.href && action.id !== 'open')
  };
}

// The canonical context's offer reference binds its accepted observation to
// this review. A preview/replacement is not that binding, even in the same chat.
function ownsSetupReference(state, offer) {
  return Boolean(
    state?.conversationId &&
    state.conversationId === offer?.conversation_id &&
    state.offerId &&
    state.offerId === offer.id &&
    state.observation?.id &&
    state.accepted?.id === state.observation.id &&
    !state.preview
  );
}

export function ownsSetupCompletion(state, offer, completion) {
  return Boolean(completion?.ready && ownsSetupReference(state, offer));
}

// Consumption concerns saved setup, not current resource availability. A later
// deletion must not silently reattach its old folder or make it ready again.
export function setupAttachmentConsumed(state, offer, receipt) {
  return Boolean(
    ownsSetupReference(state, offer) &&
    settledReceipt(offer, receipt) &&
    (setupCompletionView(offer, receipt).ready || receipt.gone)
  );
}

// Collapse once per presentation transition, never over the reader's focus.
// Keeping a focused disclosure open for this mount also preserves reader intent.
export function completionDisclosureOpen({ sameState, open, focused, compact, hasPlan }) {
  if (sameState) return open;
  return focused || (!compact && !hasPlan);
}
