// A read of Files' current listing, not the evidence from the lead's look.
import { loadLinkedPage } from './home-tree-sources.js';
import { entriesOf } from './workspace-suggest-places.js';
import { openChooseFolder } from './workspace-link-folder.js';

export const reviewLimit = 200;
export const askingRows = rows => rows.filter(row => row.meta?.asks);

export function mountDownloadsReport(host, view, fetchImpl, openFiles) {
  const doc = host.ownerDocument;
  const node = (tag, text, cls) => {
    const el = doc.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const parent = { workspaceId: view.workspaceID, meta: { dirId: view.link, path: '' } };
  const base = `/api/workspaces/${encodeURIComponent(view.workspaceID)}/directories/${encodeURIComponent(view.link)}`;
  return Promise.all([
    loadLinkedPage(parent, { asking: true, fetchImpl }),
    fetchImpl(`${base}/suggest-places`, { cache: 'no-store' }).then(r => {
      if (!r.ok) throw new Error();
      return r.json();
    })
  ])
    .then(([page, { places }]) => {
      if (!host.isConnected) return;
      const rows = askingRows(page.rows);
      if (!rows.length) return;
      const names = rows.slice(0, 6).map(row => row.label);
      if (rows.length > 6) names.push(`and ${rows.length - 6} more`);
      const buttons = node('div', '', 'folder-agent-card__actions');
      const busy = value => {
        for (const b of buttons.children) b.disabled = value;
      };
      for (const entry of entriesOf(page.sourceName, places, true)) {
        const button = node('button', entry.name, 'btn btn-sm folder-agent-card__secondary');
        button.type = 'button';
        button.title = entry.detail;
        button.addEventListener('click', () => {
          if (button.disabled) return;
          busy(true);
          if (entry.kind !== 'browse') return openFiles(entry.dirId);
          const picker = openChooseFolder({
            workspaceId: view.workspaceID,
            suggestFrom: view.link,
            fetchImpl,
            onChosen: ({ directory }) => {
              if (host.isConnected) openFiles(directory.id);
            }
          });
          picker.dialog.addEventListener(
            'close',
            () => {
              busy(false);
              if (button.isConnected) button.focus();
            },
            { once: true }
          );
        });
        buttons.append(button);
      }
      host.append(
        node(
          'h4',
          `${rows.length} ${page.reviewed ? 'new' : 'loose'} file${rows.length === 1 ? '' : 's'}`
        ),
        node('p', names.join(' · ')),
        node('strong', 'Suggest folders in'),
        buttons,
        node(
          'p',
          `${view.agent} is sent these names and the folder names of the place you choose. Nothing moves until you press Move.`,
          'folder-agent-card__note'
        )
      );
      if (rows.length > reviewLimit)
        host.append(node('p', 'The review takes the first 200 files.'));
    })
    .catch(() => {
      host.textContent = 'Could not read Downloads now. Reopen the report to try again.';
    });
}
