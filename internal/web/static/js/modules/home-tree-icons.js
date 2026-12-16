// home-tree-icons.js — the line icons the Home file tree and its pane share.
//
// One 16×16 path per icon, drawn with the current text colour (the stroke
// rules are `.cockpit-tree-icon` in home-workspace-cockpit.css). Every icon is
// decoration: the row or button it sits in carries the words, so each one is
// `aria-hidden`.

const PATHS = {
  caretRight: 'M6 3.5 10.5 8 6 12.5',
  caretDown: 'M3.5 6 8 10.5 12.5 6',
  group: 'M1.5 4.5h4.2l1.6 1.7h7.2v6.8h-13z',
  folder: 'M1.5 4.5h4.2l1.6 1.7h7.2v6.8h-13z',
  workspace: 'M2 3h12v10H2zM2 6.2h12',
  note: 'M4 1.8h5.5l3 3v9.4H4zM9.5 1.8v3h3M6 8.5h4.5M6 11h4.5',
  backlog: 'M6 4h7.5M6 8h7.5M6 12h7.5M2.6 4h.8M2.6 8h.8M2.6 12h.8',
  memory: 'M4.5 2h7v12L8 11.4 4.5 14z',
  agent:
    'M8 7.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2zM3 13.8c.5-2.5 2.4-3.9 5-3.9s4.5 1.4 5 3.9',
  file: 'M4 1.8h5.5l3 3v9.4H4zM9.5 1.8v3h3',
  // A tray with an arrow dropping into it: what task runs have saved.
  outputs: 'M2.5 9.5v3.5h11V9.5M8 2.5v7M5.4 7 8 9.6 10.6 7',
  // Two links of a chain: folders that live outside the workspace.
  linkedFolders:
    'M6.9 9.1a2.4 2.4 0 0 0 3.4 0l2-2a2.4 2.4 0 0 0-3.4-3.4l-.8.8M9.1 6.9a2.4 2.4 0 0 0-3.4 0l-2 2a2.4 2.4 0 0 0 3.4 3.4l.8-.8',
  // A folder with an arrow leaving it: one outside folder.
  linked: 'M1.5 4.5h4.2l1.6 1.7h7.2v6.8h-13zM6.2 9.6h3.6M8.4 8.2l1.4 1.4-1.4 1.4',
  chats: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z',
  ticket: 'M3 3h10v10H3z',
  ticketDone: 'M3 3h10v10H3zM5.6 8.2l1.8 1.8 3.2-3.8',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  back: 'M9.5 3.5 5 8l4.5 4.5',
  folderUp: 'M1.5 4h4.2l1.6 1.8h7.2v7.7h-13zM8 11.6V7.5M5.9 9.6 8 7.5l2.1 2.1',
  more: 'M3.4 8h.2M7.9 8h.2M12.4 8h.2',
  newNote: 'M4 1.8h5.5l3 3v9.4H4zM9.5 1.8v3h3M8.2 7.8v3.8M6.3 9.7h3.8',
  newWorkspace: 'M2 3h12v10H2zM2 6.2h12M8 8v3.4M6.3 9.7h3.4',
  newGroup: 'M1.5 4.5h4.2l1.6 1.7h7.2v6.8h-13zM8 8v3.4M6.3 9.7h3.4',
  importFolder: 'M1.5 4.5h4.2l1.6 1.7h7.2v6.8h-13zM8 7.6v3.8M6.4 9.9 8 11.5l1.6-1.6',
  rescan: 'M13 8a5 5 0 1 1-1.6-3.7M13 2.6v2.9h-2.9',
  settings: 'M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6M10 3v3M6 10v3',
  undo: 'M5.5 3.5 2.5 6.5l3 3M2.8 6.5h6.4a3.3 3.3 0 0 1 0 6.6H6.5',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3 13.8 13.8',
  // A linked folder's place on its report card (linked-folder-becomes-place).
  lock: 'M4.5 7.5h7v6h-7zM6 7.5V5.3a2 2 0 0 1 4 0v2.2',
  pencil: 'M3 13l.9-3.1 6.7-6.7 2.2 2.2-6.7 6.7zM9.6 4.2l2.2 2.2',
  eye: 'M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8zM8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z',
  arrowRight: 'M2.5 8h10.5M9.5 4.5 13 8l-3.5 3.5',
  // The setup card's pictures: a shelf with things standing on it (a Home),
  // and the tick a member's tile gets once its workspace exists.
  homeShelf: 'M2 7h12M2 13h12M4 3.2V7M6.6 3.2V7M9.2 4l1.6 3M5 9.4V13M8 9.4V13M11 9.4V13',
  checkMark: 'M3.6 8.5l2.8 2.8 6-6.6',
  compass: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM11 5 9 9l-4 2 2-4Z',
  calendarCheck: 'M2 3.5h12v10H2zM2 6.5h12M5 2v3m6-3v3M5.5 10l1.6 1.6 3.4-3.4',
  wallet:
    'M13 7V5H3.5a1.3 1.3 0 0 1 0-2.6H11V5M2.2 3.7V12q0 1.4 1.4 1.4H13V11M14 7.5h-3a1.7 1.7 0 0 0 0 3.4h3Z',
  envelope: 'M1.5 3.5h13v9h-13ZM2 4l6 4.5L14 4',
  board: 'M1.8 2.5h12.4v11H1.8ZM5 5.5v5M8 5.5v2M11 5.5v3.5'
};

const SECTION_ICONS = {
  notes: 'note',
  backlog: 'backlog',
  files: 'folder',
  outputs: 'outputs',
  linked: 'linkedFolders',
  chats: 'chats',
  memory: 'memory',
  agents: 'agent'
};

// A row kind drawn with another kind's icon: an output or a file in a linked
// folder is a file, and the folder it sits in is a folder.
const KIND_ICONS = {
  output: 'file',
  outputFolder: 'folder',
  linkedFile: 'file',
  linkedFolder: 'folder',
  chat: 'chats',
  // The group of searchable folders with no workspace, and each of them.
  searchOnlyGroup: 'search',
  searchOnly: 'folder'
};

/** The icon name for a tree row. */
export function rowIconName(row) {
  const kind = row && row.kind;
  if (kind === 'section') return SECTION_ICONS[row.section] || 'folder';
  if (kind === 'ticket') return row.meta && row.meta.finished ? 'ticketDone' : 'ticket';
  if (kind === 'memory') return 'memory';
  if (KIND_ICONS[kind]) return KIND_ICONS[kind];
  if (PATHS[kind]) return kind;
  return '';
}

/** Inline SVG markup for an icon, or '' for a name this module does not draw. */
export function iconHTML(name, { size = 15, className = 'cockpit-tree-icon' } = {}) {
  const path = PATHS[name];
  if (!path) return '';
  return (
    `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 16 16" ` +
    `aria-hidden="true" focusable="false"><path d="${path}"></path></svg>`
  );
}
