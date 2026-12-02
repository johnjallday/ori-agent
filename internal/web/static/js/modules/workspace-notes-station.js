// The workspace's own notes as a building on its Map. Its panel opens over
// the map and offers what the Files tab's Notes row does: New note, Edit, and
// copying or deleting the notes picked here. The notes and every action stay
// the page's own (the note editor, its clipboard copy and its confirmation);
// this module only draws them. The Personal HQ keeps its own Notes station
// (My Notes), so this one is for every other workspace.

export const WORKSPACE_NOTES_STATION = 'workspace-notes';

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// The notes as the page last read them: 'loading' until this workspace's
// notes have been read once, 'failed' when the read failed (never shown as
// "no notes"), else 'ready' with the list.
export function notesSnapshot(page, workspaceId) {
  if (!page) return { status: 'loading', notes: [] };
  if (page.notesLoadFailed) return { status: 'failed', notes: [] };
  if (!workspaceId || page.notesLoadedFor !== workspaceId) return { status: 'loading', notes: [] };
  return { status: 'ready', notes: Array.isArray(page.notes) ? page.notes : [] };
}

export function notesStationState(snapshot) {
  if (snapshot.status === 'failed')
    return { value: 'Unavailable', description: 'notes could not be read', tone: 'degraded' };
  if (snapshot.status !== 'ready')
    return { value: '—', description: 'reading notes', tone: 'loading' };
  const n = snapshot.notes.length;
  return n
    ? { value: plural(n, 'note'), description: plural(n, 'note') }
    : { value: 'No notes yet', description: 'No notes yet' };
}

export const noteTitle = note => String(note?.name || note?.title || '').trim() || 'Untitled note';

function noteLine(note) {
  const text = String(note?.preview || note?.content || '')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 120 ? text.slice(0, 119) + '…' : text;
}

function noteDate(note) {
  const raw = note?.updated_at || note?.created_at;
  const date = raw ? new Date(raw) : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    : '';
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(doc, className, text, attr) {
  const node = el(doc, 'button', className, text);
  node.type = 'button';
  if (attr) node.setAttribute(attr, '');
  return node;
}

// Live DOM, kept for as long as the page: a map repaint behind the panel never
// rebuilds it, so focus and what is picked survive. `doors` are the page's:
// snapshot(), newNote(trigger), editNote(id, trigger), copyNotes(ids),
// deleteNotes(ids), retry() and openInFiles(trigger).
export class WorkspaceNotesPanel {
  constructor({ doc, doors }) {
    this.doc = doc;
    this.doors = doors;
    this.picked = new Set();
    this.root = null;
  }

  ensureRoot() {
    if (this.root) return this.root;
    const doc = this.doc;
    if (!doc || typeof doc.createElement !== 'function') return null;
    const root = el(doc, 'section', 'ws-notes-station');
    root.setAttribute('data-workspace-notes', '');
    const head = el(doc, 'header', 'ws-cmd-modal-head');
    this.title = el(doc, 'h3', 'ws-cmd-modal-title', 'Notes');
    this.count = el(doc, 'span', 'ws-cmd-modal-count', '—');
    const actions = el(doc, 'div', 'ws-cmd-modal-head-actions');
    const close = button(doc, 'ws-cmd-modal-close', '×');
    close.setAttribute('data-cmd-modal-action', 'close');
    close.setAttribute('aria-label', 'Close notes');
    actions.append(close);
    head.append(this.title, this.count, actions);

    const bar = el(doc, 'div', 'ws-notes-station__bar');
    this.newButton = button(doc, 'btn btn-sm btn-primary', 'New note', 'data-notes-new');
    this.filesButton = button(
      doc,
      'btn btn-sm btn-outline-secondary',
      'Open in Files',
      'data-notes-files'
    );
    this.copyButton = button(doc, 'btn btn-sm btn-outline-secondary', '', 'data-notes-copy');
    this.deleteButton = button(doc, 'btn btn-sm btn-outline-danger', '', 'data-notes-delete');
    bar.append(this.newButton, this.copyButton, this.deleteButton, this.filesButton);

    this.status = el(doc, 'p', 'ws-notes-station__status');
    this.status.setAttribute('role', 'status');
    this.list = el(doc, 'ul', 'ws-notes-station__list');
    this.list.setAttribute('aria-label', 'Notes');
    const body = el(doc, 'div', 'ws-cmd-modal-body ws-notes-station__body');
    body.append(this.status, this.list);
    root.append(head, bar, body);
    root.addEventListener('click', event => this.click(event));
    root.addEventListener('change', event => this.change(event));
    this.root = root;
    this.render();
    return root;
  }

  open() {
    this.picked.clear();
    this.render();
  }

  click(event) {
    const target = event.target?.closest?.('button');
    if (!target || !this.root.contains(target)) return;
    const ids = () => [...this.picked];
    if (target.hasAttribute('data-notes-new')) this.doors.newNote?.(target);
    else if (target.hasAttribute('data-notes-files')) this.doors.openInFiles?.(target);
    else if (target.hasAttribute('data-notes-retry')) this.doors.retry?.();
    else if (target.hasAttribute('data-notes-copy')) void this.doors.copyNotes?.(ids());
    else if (target.hasAttribute('data-notes-delete')) void this.remove(ids(), target);
    else if (target.hasAttribute('data-note-edit'))
      this.doors.editNote?.(target.getAttribute('data-note-edit'), target);
  }

  async remove(ids, trigger) {
    if (!ids.length) return;
    await this.doors.deleteNotes?.(ids);
    // Whatever is no longer listed is no longer picked; focus stays in the
    // panel even when the row it was on is gone.
    this.render();
    if (!trigger.isConnected || trigger.hidden) this.newButton.focus({ preventScroll: true });
  }

  change(event) {
    const box = event.target;
    const id = box?.getAttribute?.('data-note-pick');
    if (id === null || id === undefined) return;
    if (box.checked) this.picked.add(id);
    else this.picked.delete(id);
    this.renderPicked();
  }

  renderPicked() {
    const n = this.picked.size;
    this.copyButton.hidden = this.deleteButton.hidden = n === 0;
    this.copyButton.textContent = `Copy ${plural(n, 'note')}`;
    this.deleteButton.textContent = `Delete ${plural(n, 'note')}…`;
  }

  render() {
    if (!this.root) return;
    const doc = this.doc;
    const { status, notes } = this.doors.snapshot();
    const focused = doc.activeElement;
    const focusKey =
      focused && this.list.contains(focused)
        ? [
            focused.getAttribute('data-note-edit') ? 'edit' : 'pick',
            focused.getAttribute('data-note-edit') || focused.getAttribute('data-note-pick')
          ]
        : null;
    const ids = new Set(notes.map(note => String(note.id)));
    for (const id of [...this.picked]) if (!ids.has(id)) this.picked.delete(id);
    this.count.textContent = status === 'ready' ? String(notes.length) : '—';
    this.status.replaceChildren();
    this.list.replaceChildren();
    this.list.hidden = status !== 'ready' || notes.length === 0;
    if (status === 'failed') {
      this.status.append('Notes could not be read. ');
      this.status.append(button(doc, 'btn btn-link btn-sm p-0', 'Try again', 'data-notes-retry'));
    } else if (status !== 'ready') this.status.textContent = 'Reading notes…';
    else if (!notes.length) this.status.textContent = 'No notes yet.';
    for (const note of notes) {
      const id = String(note.id);
      const title = noteTitle(note);
      const row = el(doc, 'li', 'ws-notes-station__row');
      const pick = el(doc, 'input', 'form-check-input');
      pick.type = 'checkbox';
      pick.checked = this.picked.has(id);
      pick.setAttribute('data-note-pick', id);
      pick.setAttribute('aria-label', `Pick ${title}`);
      const edit = button(doc, 'ws-notes-station__note');
      edit.setAttribute('data-note-edit', id);
      edit.setAttribute('aria-label', `Edit ${title}`);
      edit.append(el(doc, 'strong', 'ws-notes-station__title', title));
      const line = noteLine(note);
      if (line) edit.append(el(doc, 'span', 'ws-notes-station__line', line));
      const date = noteDate(note);
      if (date) edit.append(el(doc, 'span', 'ws-notes-station__date', date));
      row.append(pick, edit);
      this.list.append(row);
    }
    this.renderPicked();
    if (focusKey) {
      const attr = focusKey[0] === 'edit' ? 'data-note-edit' : 'data-note-pick';
      const again = [...this.list.querySelectorAll(`[${attr}]`)].find(
        node => node.getAttribute(attr) === focusKey[1]
      );
      (again || this.newButton).focus({ preventScroll: true });
    }
  }
}
