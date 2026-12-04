// Hiring a manager starts the look at linked folders (hire-starts-look). The
// server says which linked folders have had no look on the workspace's own
// payload: `hire_look` while nobody leads the workspace (a hire would look at
// them), `look_around` once someone does (the Map offers Look around). These
// words come only from that answer, never from the page's own folder list.

export const EMPTY_ROSTER_HEADING = 'No one works here yet.';
export const EMPTY_ROSTER_LINE = 'Hire someone for this workspace.';

const NAMES_ONLY = 'It reads names only. Nothing is opened, moved or installed.';

function foldersFrom(list) {
  return (Array.isArray(list) ? list : []).filter(
    folder => folder && typeof folder.id === 'string' && folder.id && String(folder.name || '')
  );
}

/** The linked folders a hire would look at, in link order; [] for none. */
export function hireLookFolders(workspace) {
  return foldersFrom(workspace?.hire_look);
}

/** The linked folders the Map offers Look around for, in link order. */
export function lookAroundFolders(workspace) {
  return foldersFrom(workspace?.look_around);
}

/**
 * The folders still offered Look around: the server's answer, less any folder
 * whose look has started since (its report is in `views`). Link order, so the
 * first is the oldest link (PRD 21).
 */
export function lookAroundPending(workspace, views) {
  const looked = new Set((Array.isArray(views) ? views : []).map(view => String(view?.link || '')));
  return lookAroundFolders(workspace).filter(folder => !looked.has(folder.id));
}

/**
 * The Next action bar's offer of the oldest folder nobody looked at, or null
 * (PRD 20, 21). The resolver puts it where the bar would otherwise say "No
 * open work", so real work always comes first.
 */
export function lookAroundNextAction(workspace, views, workspaceId, agentName) {
  const pending = lookAroundPending(workspace, views);
  if (!pending.length) return null;
  const folder = pending[0];
  const more = pending.length - 1;
  const agent = String(agentName || '').trim() || 'The manager';
  return {
    kind: 'look_around',
    title: `${folder.name} hasn’t been looked at.`,
    description: [
      `${agent} can look around it and suggest what to set up. It reads names only.`,
      more ? `${more} more folder${more === 1 ? ' hasn’t' : 's haven’t'} been looked at.` : ''
    ]
      .filter(Boolean)
      .join(' '),
    tone: 'neutral',
    action: {
      owner: 'linked_look',
      kind: 'look_around',
      id: folder.id,
      key: `linked-look:look-around:${workspaceId}:${folder.id}`,
      label: 'Look around'
    }
  };
}

/**
 * The empty state's two lines: the folder a hire would look around, or today's
 * words when there is none (PRD 1 to 3). Every place that shows the empty
 * state uses these.
 */
export function emptyRosterWords(workspace) {
  const folders = hireLookFolders(workspace);
  if (folders.length === 1)
    return { heading: `${folders[0].name} is linked.`, line: 'Hire a manager to look around it.' };
  if (folders.length > 1)
    return {
      heading: `${folders.length} folders are linked.`,
      line: 'Hire a manager to look around them.'
    };
  return { heading: EMPTY_ROSTER_HEADING, line: EMPTY_ROSTER_LINE };
}

/**
 * The hire dialog's one sentence where a look will start, or '' (PRD 8). It
 * says "The manager": the name is still editable in the dialog.
 */
export function hireLookSentence(workspace) {
  const folders = hireLookFolders(workspace);
  if (folders.length === 1)
    return `The manager looks around ${folders[0].name} first and suggests what to set up. ${NAMES_ONLY}`;
  if (folders.length > 1)
    return `The manager looks around ${folders.length} linked folders first, one at a time, and suggests what to set up. ${NAMES_ONLY}`;
  return '';
}

/**
 * Shows the sentence in a dialog's own paragraph, or hides it so the dialog
 * reads exactly as it did. Returns whether the hire asks for the look.
 */
export function showHireLookSentence(element, workspace) {
  const sentence = hireLookSentence(workspace);
  if (!element) return false;
  element.textContent = sentence;
  element.hidden = !sentence;
  return Boolean(sentence);
}
