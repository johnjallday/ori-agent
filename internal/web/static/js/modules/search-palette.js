// One dialog owns context, input, result selection and all pending reads.
import { mountFileSearch } from './search-desk.js';
import { notePath } from './note-routes.js';
import { STAGE_LABELS } from './field-labels.js';
import { ReadEpoch } from './project-library-browser.js';
import { createLibraryClient } from './library-setup.js';
import { readFinderSelection, renderProjectPreview } from './music-map-finder.js';
import { mountedMap, showOnMap, verifyMember } from './find-map.js';
import { findJSON, findPage, readContexts, resultTypes, typeNames } from './find-sources.js';
import { currentLibrarySheet, openLibrarySheet } from './map-library-sheet.js';

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}
const recentKey = 'note.search.recent';
function recent() {
  try {
    return JSON.parse(localStorage.getItem(recentKey))
      .filter(v => typeof v === 'string')
      .slice(0, 5);
  } catch {
    return [];
  }
}
function remember(text) {
  try {
    localStorage.setItem(
      recentKey,
      JSON.stringify([text, ...recent().filter(q => q !== text)].slice(0, 5))
    );
  } catch {
    /* storage is optional */
  }
}
function openNote(id) {
  if (window.NotePage?.openNoteInTab) window.NotePage.openNoteInTab(id);
  else if (window.sessionManager?.openNote) window.sessionManager.openNote(id);
  else window.location.assign(notePath(id));
}
function openHeading({ note_id: id, text }) {
  if (window.NotePage?.openNoteInTab) {
    window.location.hash = encodeURIComponent(text);
    window.NotePage.openNoteInTab(id);
    return;
  }
  const manager = window.sessionManager;
  const behavior = manager?._readNotesOpenBehavior?.() || 'modal';
  if (behavior === 'modal' && manager?.openNoteEditorWithHeading)
    manager.openNoteEditorWithHeading(id, text);
  else if (behavior === 'page-new-tab') window.open(notePath(id, text), '_blank', 'noopener');
  else window.location.assign(notePath(id, text));
}
// The FTS snippets contain user text with <mark> delimiters, not trusted HTML.
function highlight(snippet) {
  const span = element('span', '', 'search-palette-row-snippet');
  for (const part of snippet.split(/(<mark>[^]*?<\/mark>)/g)) {
    if (part.startsWith('<mark>') && part.endsWith('</mark>'))
      span.append(element('mark', part.slice(6, -7)));
    else span.append(document.createTextNode(part));
  }
  return span;
}
function mount(dialog) {
  const $ = selector => dialog.querySelector(selector);
  const input = $('#searchPaletteInput'),
    picker = $('#searchPaletteContext'),
    results = $('#searchPaletteResults'),
    types = $('[data-find-types]'),
    status = $('[data-find-status]'),
    contextStatus = $('[data-context-status]'),
    stage = $('.find-stage select'),
    more = $('[data-find-more]'),
    widen = $('[data-find-widen]'),
    preview = $('[data-find-preview]'),
    files = $('#searchPaletteFiles');
  const directory = new ReadEpoch(),
    read = new ReadEpoch();
  let contexts = [],
    workspace = null,
    type = 'global',
    rows = [],
    cursor = '',
    selected = 0,
    timer,
    opener,
    fileSearch,
    lastGlobal = '';
  for (const [key, label] of Object.entries({ ...STAGE_LABELS, unknown: 'Unknown' }))
    stage.add(new Option(label, key));
  function reset() {
    clearTimeout(timer);
    read.cancel();
    rows = [];
    cursor = '';
    selected = 0;
    results.replaceChildren();
    preview.replaceChildren();
    more.hidden = widen.hidden = preview.hidden = true;
    status.textContent = '';
  }
  function close(restore = true) {
    directory.cancel();
    reset();
    if (files) files.hidden = true;
    fileSearch?.hide();
    if (dialog.open) dialog.close();
    if (restore)
      (opener?.isConnected ? opener : document.querySelector('[data-workspace-find]'))?.focus();
  }
  function context(id, preferred, initialStage = '') {
    workspace = contexts.find(w => w.id === id) || (id ? { id, unavailable: true } : null);
    picker.value = id;
    stage.value = initialStage;
    if (type === 'files') input.value = files.querySelector('input').value;
    const supported = workspace?.unavailable ? [] : resultTypes(workspace, !!files);
    type = supported.includes(preferred) ? preferred : supported[0];
    types.replaceChildren(
      ...supported.map(t => {
        const b = element('button', typeNames[t]);
        b.type = 'button';
        b.dataset.scope = t;
        b.onclick = () => setType(t);
        return b;
      })
    );
    setType(type);
  }
  function setType(t) {
    reset();
    type = t;
    for (const b of types.children) b.setAttribute('aria-pressed', String(b.dataset.scope === t));
    stage.parentElement.hidden = t !== 'projects';
    if (t !== 'projects') stage.value = '';
    if (files) files.hidden = t !== 'files';
    $('#searchPaletteNotes').hidden = t === 'files';
    if (t === 'files') {
      fileSearch ??= mountFileSearch(files, true);
      fileSearch.show();
      return;
    }
    fileSearch?.hide();
    input.placeholder = `Search ${t ? typeNames[t].toLowerCase() : 'workspace'}…`;
    search();
  }
  function paintSelection(scroll = false) {
    results.querySelectorAll('[data-index]').forEach((b, i) => {
      b.classList.toggle('is-selected', i === selected);
      if (scroll && i === selected) b.scrollIntoView({ block: 'nearest' });
    });
  }
  function render(start) {
    for (let i = start; i < rows.length; i++) {
      const r = rows[i];
      if (r.section && rows[i - 1]?.section !== r.section)
        results.append(element('div', r.section, 'search-palette-section-label'));
      const b = element('button', '', 'search-palette-row');
      b.type = 'button';
      b.dataset.index = i;
      const body = element('span', '', 'search-palette-row-body');
      body.append(element('strong', r.label, 'search-palette-row-title'));
      if (r.meta) body.append(element('span', r.meta, 'search-palette-row-meta'));
      if (r.snippet) body.append(highlight(r.snippet));
      b.append(body);
      if (r.action) b.append(element('span', r.action, 'find-row-action'));
      b.onclick = () => void activate(i);
      results.append(b);
    }
    paintSelection();
  }
  async function search(append = false) {
    if (!append) reset();
    const text = input.value.trim();
    if (!type) {
      status.textContent = 'Workspace search unavailable.';
      return;
    }
    if (type === 'files') return;
    if (type === 'global') {
      lastGlobal = input.value;
      if (text.length < 2) {
        status.textContent = 'Type at least two characters to search notes and headings.';
        for (const q of recent()) {
          const b = element('button', q, 'search-palette-recent-row');
          b.type = 'button';
          b.onclick = () => {
            input.value = q;
            input.focus();
            search();
          };
          results.append(b);
        }
        return;
      }
    }
    const cmd = workspace && mountedMap(workspace.id);
    if (type === 'projects' && cmd) cmd.musicQuery = { text, stage: stage.value };
    const turn = read.begin();
    more.hidden = preview.hidden = widen.hidden = true;
    status.textContent = 'Searching…';
    try {
      const page = await findPage(
        { workspace, type, text, stage: stage.value, cursor: append ? cursor : '' },
        turn.signal
      );
      if (!turn.current()) return;
      const start = rows.length;
      rows.push(...page.rows);
      render(start);
      cursor = page.cursor || '';
      more.hidden = !cursor;
      status.textContent =
        page.warning ||
        (rows.length
          ? type === 'projects'
            ? `Showing ${rows.length} of ${page.total} projects`
            : `${rows.length} found`
          : `No matching ${typeNames[type].toLowerCase()}.`);
      if (workspace && text && !rows.length && !cursor && !page.warning) {
        widen.textContent = `Search Everywhere for “${text}”`;
        widen.hidden = false;
      }
      if (append) results.querySelector(`[data-index="${start}"]`)?.focus();
    } catch {
      if (turn.current()) status.textContent = 'Search unavailable. Choose Search to try again.';
    }
  }
  async function activate(i) {
    const row = rows[i];
    if (!row) return;
    if (type === 'global') {
      remember(input.value.trim());
      close();
      if (row.heading) openHeading(row.item);
      else openNote(row.item.id);
      return;
    }
    const turn = read.begin();
    status.textContent = 'Checking selection…';
    preview.hidden = true;
    try {
      if (type === 'notes') {
        const note = await findJSON(`/api/notes/${encodeURIComponent(row.item.id)}`, turn.signal);
        if (!turn.current()) return;
        if (note?.id !== row.item.id || note.workspace_id !== workspace.id)
          throw new Error('This note was moved or removed. Search again.');
        close();
        openNote(note.id);
      } else if (type === 'members') {
        await verifyMember(workspace.id, row.item.id, turn.signal);
        if (!turn.current()) return;
        const focus = showOnMap(workspace, row.item);
        close(false);
        focus?.();
      } else if (type === 'projects') {
        const { detail, view } = await readFinderSelection(
          workspace.id,
          row.item,
          createLibraryClient(workspace.id),
          turn.signal
        );
        if (!turn.current()) return;
        if (view) {
          const focus = showOnMap(workspace, row.item, view, {
            text: input.value,
            stage: stage.value
          });
          close(false);
          focus?.();
        } else {
          status.textContent = 'Project preview';
          renderProjectPreview(preview, detail, () => {
            if (!turn.current()) return;
            if (currentLibrarySheet()) {
              status.textContent = 'Finish the open setup review first.';
              return;
            }
            const cmd = mountedMap(workspace.id);
            close(false);
            if (cmd) cmd.openLibrarySetupSheet(opener, null, '', row.item.id);
            else
              openLibrarySheet({
                homeID: workspace.id,
                homeName: workspace.name,
                entryID: row.item.id,
                anchor: opener
              });
          });
        }
      }
    } catch (err) {
      if (turn.current()) status.textContent = err.message || 'Selection unavailable. Try again.';
    }
  }
  async function open(id = '', trigger = document.activeElement, arrivalNotice = '') {
    if (currentLibrarySheet()) {
      currentLibrarySheet().focus();
      return;
    }
    if (dialog.open) return;
    opener = trigger;
    if (window.workspaceCommand) window.workspaceCommand.musicResumeTurn = Symbol();
    type = undefined;
    const saved =
      id && window.workspaceCommand?.workspaceId() === id
        ? window.workspaceCommand.musicQuery
        : null;
    input.value = id ? saved?.text || '' : lastGlobal;
    contexts = [];
    picker.replaceChildren(new Option('Everywhere', ''));
    if (id) picker.add(new Option(window.workspaceDetail?.workspace?.name || 'This workspace', id));
    contextStatus.textContent = arrivalNotice;
    contextStatus.hidden = !arrivalNotice;
    dialog.showModal();
    context(id);
    input.focus();
    input.select();
    const turn = directory.begin();
    try {
      const choices = await readContexts(turn.signal);
      if (!turn.current()) return;
      const active = picker.value;
      contexts = choices;
      picker.replaceChildren(
        new Option('Everywhere', ''),
        ...choices.map(w => new Option(w.name, w.id))
      );
      if (active && !choices.some(w => w.id === active))
        picker.add(new Option('Unavailable workspace', active));
      picker.value = active;
      if (active) context(active, undefined, saved?.stage);
    } catch {
      if (turn.current()) {
        contextStatus.textContent = 'Workspace list unavailable. Close Find and try again.';
        contextStatus.hidden = false;
      }
    }
  }
  picker.onchange = () => context(picker.value);
  stage.onchange = () => search();
  widen.onclick = () => {
    context('');
    input.focus();
  };
  more.onclick = () => search(true);
  $('form').onsubmit = e => {
    e.preventDefault();
    search();
  };
  input.oninput = () => {
    reset();
    status.textContent = 'Searching…';
    timer = setTimeout(search, 150);
  };
  input.onkeydown = e => {
    if (!rows.length) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void activate(selected);
    }
    if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      selected = Math.max(0, Math.min(rows.length - 1, selected + (e.key === 'ArrowUp' ? -1 : 1)));
      paintSelection(true);
    }
  };
  dialog.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  dialog.oncancel = e => {
    e.preventDefault();
    close();
  };
  dialog.onclick = e => {
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        close();
    }
  };
  $('[data-find-close]').onclick = () => close();
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-workspace-find]');
    if (b) void open(b.dataset.workspaceFind, b);
  });
  function toggle() {
    if (dialog.open && workspace) {
      context('');
      input.focus();
    } else if (dialog.open) close();
    else void open();
  }
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      if (!dialog.open && document.querySelector('dialog[open]')) return;
      e.preventDefault();
      toggle();
    }
  });
  return { open, close, toggle };
}
const dialog = document.getElementById('searchPalette');
if (dialog) window.SearchPalette = mount(dialog);
