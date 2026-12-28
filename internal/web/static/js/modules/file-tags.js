import { node, button } from './away-file.js';
import { check, line, openTags, tagsRequest, watchTags } from './document-tags.js';
import { editFor, changeList, fileCount } from './document-tag-review.js';

// Tags live on the current DOM only. The Home tab descriptor is persisted,
// so it must never carry evidence, private tags or a version token.
const bindings = new WeakMap();
export const taggable = row =>
  row?.kind === 'linkedFile' && !row.meta?.project && !!row.meta?.dirId && !!row.meta?.path;

export function matchingRows(rows, workspace, reference) {
  return rows.filter(
    row => taggable(row) && row.workspaceId === workspace && row.meta.dirId === reference
  );
}

export function listedFiles(rows, files) {
  const seen = new Map(rows.map(row => [row.meta.path, row.meta.fileStamp]));
  return files.filter(file => file.file_stamp && file.file_stamp === seen.get(file.path));
}

function bind(host, rows, render) {
  if (!host?.ownerDocument?.defaultView || !host.querySelectorAll) return;
  bindings.get(host)?.abort();
  const clear = () => host.querySelectorAll('[data-doc-tag-ui]').forEach(el => el.remove());
  clear();
  const ids = new Set(rows.filter(r => taggable(r) || r.kind === 'linked').map(r => r.workspaceId));
  if (!ids.size) return;
  const controller = new AbortController();
  const signal = controller.signal;
  bindings.set(host, controller);
  const refresh = () => {
    if (!host.isConnected) {
      controller.abort();
      return;
    }
    bind(host, rows, render);
  };
  watchTags(refresh, signal);
  const visibility = () => {
    if (document.hidden) clear();
    else refresh();
  };
  document.addEventListener('visibilitychange', visibility, { signal });
  window.addEventListener('focus', refresh, { signal });
  const timer = setTimeout(async () => {
    if (!host.isConnected || document.hidden) return;
    for (const id of ids) {
      try {
        const res = await fetch(`/api/workspaces/${encodeURIComponent(id)}/document-tags`, {
          cache: 'no-store',
          signal
        });
        if (res.status !== 200) continue;
        const { reference, manager } = await res.json();
        const files = matchingRows(rows, id, reference);
        const paths = [...new Set(files.map(r => r.meta.path))].slice(0, 1000);
        const view = paths.length
          ? await tagsRequest(id, 'rows', { paths, reference }, signal)
          : { files: [], reference };
        if (signal.aborted || !host.isConnected || document.hidden) return;
        view.files = listedFiles(files, view.files);
        render(id, manager, view);
      } catch {
        if (signal.aborted) return;
      }
    }
  }, 60);
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}

export function tagLabel(tag) {
  return tag.state === 'saved' ? `✓ ${tag.name}` : `Suggested · ${tag.name}`;
}
function browse(id, view, tag) {
  openTags(id, {
    browse: true,
    tag,
    reference: view.reference,
    paths: view.files.map(f => f.path)
  });
}
function chip(id, view, tag) {
  const b = button(tagLabel(tag), () => browse(id, view, tag));
  b.className = 'doc-tag-chip';
  b.dataset.kind = tag.state;
  b.title = tagLabel(tag);
  return b;
}
function inline() {
  const el = node('div');
  el.dataset.docTagUi = '';
  // A chip must not also select, expand, move, or preview its parent row.
  for (const event of ['click', 'dblclick', 'keydown', 'mousedown', 'dragstart'])
    el.addEventListener(event, e => e.stopPropagation());
  return el;
}

export function attachTagRows(host, rows, picks = []) {
  bind(host, rows, (id, manager, view) => {
    const byPath = new Map(view.files.map(f => [f.path, f]));
    const byKey = new Map(rows.map(row => [row.id, row]));
    const picked = matchingRows(picks, id, view.reference);
    for (const item of host.querySelectorAll('[data-key],[data-tree-row]')) {
      const row = byKey.get(item.dataset.key || item.dataset.treeRow);
      if (row?.workspaceId !== id || row.meta?.dirId !== view.reference) continue;
      const el = inline();
      el.className = 'doc-tag-row';
      if (row.kind === 'linked') {
        el.append(button('Find by tag', () => browse(id, view)));
        if (view.files.length)
          el.append(
            button(picked.length > 1 ? `Tag ${picked.length} selected` : 'Edit tags', () => {
              const choices =
                picked.length > 1
                  ? picked.map(r => byPath.get(r.meta.path)).filter(Boolean)
                  : view.files;
              if (choices.length) editFiles(id, view, choices, null, 'bulk', picked.length > 1);
            })
          );
      } else if (taggable(row)) {
        const file = byPath.get(row.meta.path);
        if (!file?.tags.length) continue;
        const saved = file.tags.filter(t => t.state === 'saved');
        const pending = file.tags.filter(t => t.state === 'pending');
        for (const tags of [saved, pending])
          if (tags.length) {
            const b = chip(id, view, tags[0]);
            if (tags.length > 1) b.append(` +${tags.length - 1}`);
            el.append(b);
          }
      } else continue;
      item.append(el);
    }
  });
}

export function attachTagPreview(host, row) {
  bind(host, taggable(row) ? [row] : [], (id, manager, view) => {
    const file = view.files[0];
    const title = host.querySelector('[data-pane-title], h2');
    if (!title) return;
    if (!file) {
      const stale = inline();
      stale.className = 'doc-tag-preview';
      stale.textContent = 'Refresh Files to check this original before editing tags.';
      title.after(stale);
      return;
    }
    const box = inline();
    box.className = 'doc-tag-preview';
    box.append(
      line(
        node('strong', 'Private tags'),
        button('Add tag', () => editFiles(id, view, [file], null, 'add')),
        button('Add to collection', () => addToCollection(id, file)),
        button('Review tags', () => openTags(id, { review: true }))
      )
    );
    for (const tag of file.tags) {
      const action = (label, kind) => button(label, () => editFiles(id, view, [file], tag, kind));
      const controls = line(chip(id, view, tag), action('Edit', 'rename'));
      if (tag.state === 'pending')
        controls.append(action('Accept', 'accept'), action('Dismiss', 'dismiss'));
      else controls.append(action('Remove', 'remove'));
      const item = node('div');
      item.append(controls);
      if (tag.reason) item.append(node('small', `${manager} · ${tag.reason}`));
      box.append(item);
    }
    title.after(box);
  });
}

function editFiles(id, view, files, tag, kind, preselect) {
  const dialog = node('dialog');
  dialog.className = 'doc-tags';
  dialog.setAttribute('aria-label', 'Edit private tags');
  const close = () => dialog.close();
  const body = node('section');
  const head = node('header');
  head.append(node('strong', 'Files · Private tags'), button('Cancel', close));
  dialog.append(head, body);
  document.body.append(dialog);
  const controller = new AbortController();
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) close();
    },
    { signal: controller.signal }
  );
  watchTags(close, controller.signal);
  dialog.onclose = () => {
    controller.abort();
    dialog.remove();
  };
  dialog.showModal();
  const title = node(
    'h2',
    {
      add: 'Add a tag',
      bulk: 'Edit tags in Files',
      rename: 'Edit tag',
      accept: 'Accept suggestion',
      dismiss: 'Dismiss suggestion',
      remove: 'Remove tag'
    }[kind]
  );
  const status = node('p');
  status.setAttribute('role', 'status');
  const input = node('input');
  input.className = 'form-control';
  input.value = tag?.name || '';
  input.maxLength = 60;
  input.setAttribute('aria-label', 'Tag name');
  input.placeholder = 'Tag name';
  const list = node('fieldset');
  list.append(node('legend', 'Choose files'));
  const picks = files.map(file => {
    const label = check(file.path, preselect || kind !== 'bulk');
    list.append(label);
    return { file, box: label.firstChild };
  });
  function prepare(action) {
    const name = input.value.trim();
    const edits = [];
    for (const { file, box } of picks) {
      if (!box.checked) continue;
      const existing = file.tags.find(t => t.name.toLowerCase() === name.toLowerCase());
      if (action === 'add' && existing?.state === 'saved') continue;
      if (action === 'remove' && existing?.state !== 'saved') continue;
      edits.push(
        editFor(
          file,
          action,
          tag?.name || (action === 'remove' ? existing?.name : ''),
          ['add', 'rename'].includes(action) ? name : ''
        )
      );
    }
    if (!name || !edits.length) {
      status.textContent = 'Enter a tag and select files it can change.';
      return;
    }
    const submit = button(
      'Apply changes',
      async () => {
        submit.disabled = true;
        try {
          await tagsRequest(id, 'change', {
            reference: view.reference,
            revision: view.revision,
            edits
          });
          close();
        } catch (error) {
          body.replaceChildren(node('p', error.message), button('Close', close));
        }
      },
      true
    );
    body.replaceChildren(
      node('h2', `Change tags on ${fileCount(edits)}?`),
      changeList(edits),
      line(submit, button('Cancel', close))
    );
    submit.focus();
  }
  function draw() {
    body.replaceChildren(title);
    if (kind === 'bulk') body.append(list);
    if (['add', 'bulk', 'rename'].includes(kind)) body.append(input);
    if (kind === 'bulk')
      body.append(
        line(
          button('Add to selected', () => prepare('add'), true),
          button('Remove from selected', () => prepare('remove'))
        )
      );
    else if (kind === 'rename' || kind === 'add')
      body.append(button('Check changes', () => prepare(kind), true));
    else {
      prepare(kind);
      return;
    }
    body.append(status);
    input.focus();
  }
  draw();
}

// A file need not have been in a previous review to be included explicitly.
// The tag book rechecks this exact listed version and the collection revision.
function addToCollection(id, file) {
  const dialog = node('dialog');
  dialog.className = 'doc-tags';
  dialog.setAttribute('aria-label', 'Add to collection');
  const close = () => dialog.close();
  const controller = new AbortController();
  watchTags(close, controller.signal);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) close();
    },
    { signal: controller.signal }
  );
  dialog.onclose = () => {
    controller.abort();
    dialog.remove();
  };
  const head = node('header');
  head.append(node('strong', 'Add to collection'), button('Close', close));
  const box = node('section', 'Checking collections…');
  dialog.append(head, box);
  document.body.append(dialog);
  dialog.showModal();
  import('./tag-collections.js')
    .then(async ({ collectionRequest }) => {
      const v = await collectionRequest(id);
      if (!dialog.open) return;
      box.replaceChildren(
        node('h2', file.path),
        node(
          'p',
          'Include this original even if it does not match the rule. Its tags stay the same.'
        )
      );
      if (!v.collections.length)
        box.append(node('p', 'Create a collection in Library → Shelves first.'));
      for (const c of v.collections) {
        if (c.members.includes(file.version)) {
          box.append(node('p', c.name + ' · Already included'));
          continue;
        }
        const add = button('Include in ' + c.name, async () => {
          add.disabled = true;
          try {
            await collectionRequest(id, 'include', {
              id: c.id,
              revision: v.revision,
              version: file.version,
              path: file.path
            });
            close();
          } catch (error) {
            box.textContent = error.message;
          }
        });
        box.append(line(add));
      }
    })
    .catch(() => {
      box.textContent = 'Reopen Files to check access.';
    });
}
