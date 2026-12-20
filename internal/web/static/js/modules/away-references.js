import { button, node, post } from './away-file.js';
import { rooms } from './away-links.js';

const names = { documents: 'Documents', downloads: 'Downloads', desktop: 'Desktop' };

export function referenceSummary({ count, approved, incomplete }) {
  if (!approved) return 'No text approved for local reading.';
  const total = `${count} current reference${count === 1 ? '' : 's'}`;
  if (incomplete) return `${total} · Incomplete review or limited access`;
  return count ? total : 'No current references found.';
}

export function referenceEntry(view) {
  const section = node('section');
  section.className = 'away-reference-entry';
  section.append(
    node('strong', referenceSummary(view.references)),
    button('View discovered references', () => openReferences(view.review))
  );
  return section;
}

function openReferences(review) {
  const dialog = node('dialog');
  dialog.className = 'away-explorer';
  dialog.setAttribute('aria-label', 'Reference Explorer');
  const head = node('header');
  head.append(
    node('h2', 'Reference Explorer'),
    button('Close', () => dialog.close())
  );
  const body = node('div');
  body.tabIndex = -1;
  dialog.append(head, body);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  async function load(offset = 0) {
    body.replaceChildren(node('p', 'Checking current references…'));
    try {
      const { references } = await post({ action: 'references', review, references: { offset } });
      if (!dialog.open) return;
      body.replaceChildren(node('p', referenceSummary(references)));
      for (const row of references.items || []) {
        const line = node('p');
        line.append(
          node('strong', row.reference),
          ' · ',
          node('bdi', row.filename),
          ` · ${rooms[row.key]} (${names[row.key]}) · ${row.page ? `Page ${row.page}` : `Passage ${row.passage}`}`
        );
        body.append(line);
      }
      if (offset) body.append(button('First references', () => load()));
      if (references.next) body.append(button('More references', () => load(references.next)));
    } catch {
      body.replaceChildren(
        node('p', 'This review is unavailable or has changed.'),
        button('Refresh references', () => load())
      );
    }
    body.focus();
  }
  void load();
}
