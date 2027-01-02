import { node, button, openAwayFiles } from './away-file.js';

import { findingURL, rooms } from './away-links.js';

export function roomLink(folder, item) {
  const href = findingURL(folder, item);
  if (!href) return null;
  const link = node('a', `Open in ${rooms[folder.key]} ↗`);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

const names = { documents: 'Documents', downloads: 'Downloads', desktop: 'Desktop' };
const outcomes = {
  waiting: 'Waiting',
  running: 'Active',
  paused: 'Paused',
  complete: 'Completed',
  interrupted: 'Interrupted'
};

export function historyPicker(view, selected, selectReview, scan = false) {
  const label = node('label', scan ? 'Scan history' : 'Review history');
  label.className = 'away-history';
  const picker = node('select');
  if (!scan) picker.add(new Option('Latest · all pending decisions', ''));
  for (const review of view.history) {
    const start = review.started ? new Date(review.started).toLocaleString() : 'Earlier review';
    picker.add(new Option(`${outcomes[review.outcome]} · ${start}`, review.id));
  }
  picker.value = selected || '';
  picker.onchange = () => selectReview(picker.value);
  const current = view.history.find(r => r.id === view.review);
  const when = date => new Date(date).toLocaleString();
  const start = current.started ? when(current.started) : 'Start unknown';
  const end = current.ended ? ` → ${when(current.ended)}` : '';
  label.append(picker, node('span', `${outcomes[current.outcome]} · ${start}${end}`));
  return label;
}

export function reportLead(view) {
  const n = view.pending || 0;
  const lead = node('div');
  lead.className = 'away-lead';
  lead.append(node('strong', 'While you were away'));
  const checked = view.folders.reduce(
    (total, f) => total + (f.progress ? f.progress.total - f.progress.remaining : 0),
    0
  );
  const summary = n ? `${n} decision${n === 1 ? '' : 's'} waiting` : 'No decisions waiting';
  const categories = view.category_results?.length || 0;
  const scope = categories
    ? categories + (categories === 1 ? ' category ticket' : ' category tickets')
    : '';
  lead.append(
    node(
      'p',
      [summary, checked || !categories ? checked + ' checked' : '', scope]
        .filter(Boolean)
        .join(' · ')
    )
  );
  return lead;
}

export function coverage(folders, scan = false) {
  const box = node('section');
  box.className = 'away-coverage';
  box.setAttribute('aria-label', 'Coverage');
  for (const f of folders) {
    if (f.earlier) continue;
    const line = node('div');
    const p = f.progress;
    const depth = f.contents ? 'Local reading' : 'Metadata only';
    const label = f.key === 'chosen' ? 'Chosen folder' : names[f.key];
    line.append(node('strong', scan ? `${label} · ${depth}` : label));
    if (f.location) line.append(node('bdi', f.location));
    if (p) {
      if (scan && p.total) {
        const bar = node('progress');
        bar.setAttribute('aria-label', label);
        bar.max = p.total;
        bar.value = p.total - p.remaining;
        line.append(bar);
      }
      line.append(
        node(
          'span',
          `${p.total - p.remaining} of ${p.total} checked · ${p.reused} reused · ${p.remaining} remaining`
        )
      );
      if (p.new || p.changed)
        line.append(node('span', `Inventory · ${p.new || 0} new · ${p.changed || 0} changed`));
      if (p.partial) line.append(node('p', `${p.partial} partial reads.`));
      if (p.skipped) line.append(node('p', `${p.skipped} skipped during review.`));
      if (p.unreadable) line.append(node('p', `${p.unreadable} unreadable.`));
      if (scan && p.unsupported)
        line.append(node('p', `${p.unsupported} unsupported · metadata only.`));
      if (p.unavailable)
        line.append(node('p', `${p.unavailable} offline items skipped before review.`));
      if (p.stale) line.append(node('p', `${p.stale} no longer available on this page.`));
      if (p.warning) line.append(node('p', p.warning));
    } else if (scan || !f.problem) line.append(node('span', 'Not yet listed'));
    if (f.problem) line.append(node('p', f.problem));
    box.append(line);
  }
  return box;
}

export function decisionSection(folders, pending, refresh) {
  const section = node('section');
  const title = pending ? 'Needs you' : 'Handled';
  section.className = 'away-section';
  section.setAttribute('aria-label', title);
  section.append(node('h3', title));
  for (const f of folders) {
    const items = (f.decisions || []).filter(d => (d.state === 'pending') === pending);
    if (!items.length) continue;
    const group = node('fieldset');
    group.append(
      node('strong', `${names[f.key]} · ${f.manager}${f.earlier ? ' · earlier review' : ''}`)
    );
    for (const d of items) {
      const line = node('article');
      const status = d.state === 'dismissed' ? 'Dismissed · ' : '';
      line.append(node('span', status + d.title), node('bdi', d.path));
      if (d.related) line.append(node('bdi', d.related));
      const link = roomLink(f, d);
      if (link) line.append(link);
      line.append(
        button('Review finding', () =>
          openAwayFiles(f.key, f.workspace, d.ref, refresh, { peer: d.peer })
        )
      );
      group.append(line);
    }
    section.append(group);
  }
  if (section.childElementCount === 1)
    section.append(node('p', pending ? 'Nothing waiting.' : 'No decisions handled yet.'));
  return section;
}
