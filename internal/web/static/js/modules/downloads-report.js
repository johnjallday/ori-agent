// A read of Files' current listing, not the evidence from the lead's look.
import { downloadNames, readDownloads } from './downloads-answer.js';
import { openLearnedDialog, sharedText, tallyLines } from './downloads-learned.js';
import { entriesOf } from './workspace-suggest-places.js';
import { openChooseFolder } from './workspace-link-folder.js';

// The most earlier decisions one ask sends.
const sentExamplesMax = 40;

// What Suggest folders learned in this Downloads, or null where it learns
// nothing (a link that is not the person's own Downloads).
export function readLearned(base, fetchImpl) {
  return fetchImpl(`${base}/download-batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'learned' })
  })
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
}

// The report's one sentence about what the press sends. The place is not
// chosen yet, so the number of earlier decisions is a most.
export function reportShareText(agent, learned) {
  const examples = learned?.on ? Math.min(sentExamplesMax, learned.examples.length) : 0;
  const also = sharedText(examples, learned?.rules?.length || 0, true);
  return `${agent} is sent these names and the folder names of the place you choose.${also ? ` ${also}` : ''} Nothing moves until you press Move.`;
}

export const reviewLimit = 200;

export function downloadMoveTitle({ moved, into }, source) {
  const where = into ? `to ${into}` : `into folders in ${source}`;
  return moved ? `${moved} file${moved === 1 ? '' : 's'} moved ${where}` : 'No files moved';
}

export function downloadResultText(review, source) {
  const { left } = review;
  const result = downloadMoveTitle(review, source);
  return left ? `${result} · ${left} left as ${left === 1 ? 'it is' : 'they are'}` : result;
}

export function mountDownloadsReport(host, view, fetchImpl, openFiles, readAnswer) {
  const doc = host.ownerDocument;
  const node = (tag, text, cls) => {
    const el = doc.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const base = `/api/workspaces/${encodeURIComponent(view.workspaceID)}/directories/${encodeURIComponent(view.link)}`;
  return Promise.all([
    readAnswer ? readAnswer(view.link) : readDownloads(view.workspaceID, view.link, fetchImpl),
    fetchImpl(`${base}/suggest-places`, { cache: 'no-store' }).then(r => {
      if (!r.ok) throw new Error();
      return r.json();
    }),
    readLearned(base, fetchImpl)
  ])
    .then(([page, { places }, learned]) => {
      if (!host.isConnected) return;
      if (!page) throw new Error('Downloads listing unavailable');
      if (page.lastReview) {
        const line = node('p', downloadResultText(page.lastReview, page.sourceName));
        if (page.lastReview.undo && page.lastReview.moved) {
          const undo = node('button', 'Undo in Files', 'btn btn-sm folder-agent-card__secondary');
          undo.type = 'button';
          undo.addEventListener('click', () => openFiles(null));
          line.append(' ', undo);
        }
        host.append(line);
      }
      if (learned) {
        // How the lead's suggestions fared here, and the way to what it learned.
        const block = node('div', '', 'folder-agent-card__learned');
        block.append(...tallyLines(node, learned.tally));
        const open = node(
          'button',
          'Learned in Downloads',
          'btn btn-sm folder-agent-card__secondary'
        );
        open.type = 'button';
        open.addEventListener('click', () =>
          openLearnedDialog({ workspaceId: view.workspaceID, link: view.link })
        );
        block.append(open);
        host.append(block);
      }
      if (!page.count) return;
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
      const question = node('div', '');
      host.prepend(question);
      question.append(
        node('h4', page.heading),
        node('p', downloadNames(page, 6)),
        node('strong', 'Where would you like to move these files?'),
        buttons,
        node('p', reportShareText(view.agent, learned), 'folder-agent-card__note')
      );
      if (page.count > reviewLimit)
        question.append(node('p', 'The review takes the first 200 files.'));
    })
    .catch(() => {
      host.textContent = 'Could not read Downloads now. Reopen the report to try again.';
    });
}
