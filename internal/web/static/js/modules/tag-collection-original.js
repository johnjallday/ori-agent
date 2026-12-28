import { loadLinkedPage } from './home-tree-sources.js';
import { attachTagPreview } from './file-tags.js';

// Use the same signed, operation-specific Files selections as a direct
// visit. Never navigate by filename alone or put a private filter in a URL.
export function listedOriginal(rows, file, reference, workspace) {
  return rows.find(
    row =>
      row.kind === 'linkedFile' &&
      !row.meta.project &&
      row.workspaceId === workspace &&
      row.meta.dirId === reference &&
      row.meta.path === file.path &&
      file.file_stamp &&
      row.meta.fileStamp === file.file_stamp
  );
}

export function visitOriginal(ui, collection, file, verify, back) {
  const { id, node, button, body, run } = ui;
  const stale = 'Original unavailable. Return to the collection to check access and membership.';
  const check = async () => {
    const v = await verify();
    if (
      !v.collections.some(c => c.id === collection.id && c.members.includes(file.version)) ||
      !v.files.some(f => f.version === file.version && f.file_stamp === file.file_stamp)
    )
      throw Error(stale);
    return v;
  };
  run(
    'shelves',
    'Files · Original',
    async () => {
      try {
        const { reference } = await check();
        const parts = file.path.split('/');
        const name = parts.pop();
        const { rows } = await loadLinkedPage(
          { workspaceId: id, meta: { dirId: reference, path: parts.join('/') } },
          {
            fetchImpl: (url, init) =>
              fetch(url, {
                ...init,
                headers: {
                  ...init.headers,
                  'X-Ori-File-Name': encodeURIComponent(name),
                  'X-Ori-File-Stamp': file.file_stamp
                }
              })
          }
        );
        const row = listedOriginal(rows, file, reference, id);
        if (!row) return null;
        await check();
        return row;
      } catch {
        return null;
      }
    },
    row => {
      const pane = node('div', '');
      pane.className = 'tag-shelf tag-original';
      body.append(pane);
      function reset() {
        pane.replaceChildren(button('Back to collection', back), node('p', stale));
      }
      if (!row) return reset();
      const title = node('strong', file.path);
      title.dataset.paneTitle = '';
      const preview = node('div', '');
      const result = node('p', '');
      result.setAttribute('role', 'status');
      pane.append(button('Back to collection', back), title, preview, result);
      attachTagPreview(pane, row);
      function action(label, fn) {
        const b = button(label, async () => {
          b.disabled = true;
          try {
            const files = await import('./workspace-files-view.js');
            await check();
            if (!pane.isConnected) return;
            await fn(files);
          } catch {
            reset();
          } finally {
            b.disabled = false;
          }
        });
        pane.append(b);
      }
      if (row.meta.previewSelection)
        action('Preview original', async files => {
          const data = await files.readPreview(row);
          await check();
          if (pane.isConnected) preview.innerHTML = files.previewHTML(data, row.label);
        });
      if (row.meta.selection)
        action(row.meta.openLabel || 'Open original', async files => {
          const reply = await files.openLinkedOriginal(row);
          result.textContent = reply.message || 'Opened.';
        });
    }
  );
}
