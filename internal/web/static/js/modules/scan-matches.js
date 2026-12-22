import { button, depth, node } from './away-file.js';
import { dateModes } from './scan-question.js';

export function matchReason(item) {
  if (item.filename?.length) {
    const clue = item.text ? 'Text + filename' : 'Filename only';
    return `Possible match · ${clue} · ${item.filename.join(', ')}`;
  }
  return item.text ? 'Supported by text · Inspect passages' : 'Modification date only';
}

export function terms(criteria) {
  const { types, identifiers, keywords, dates, date_mode } = criteria;
  return [
    types?.length && `Type: ${types.join(' or ')}`,
    identifiers?.length && `ID: ${identifiers.join(', ')}`,
    keywords?.length && `Keywords: ${keywords.join(', ')}`,
    dates?.length && `${dateModes[date_mode]}: ${dates.join(', ')}`
  ]
    .filter(Boolean)
    .join(' · ');
}

function label(item) {
  const key =
    item.key === 'chosen' ? 'Chosen folder' : item.key[0].toUpperCase() + item.key.slice(1);
  const date = item.modified ? ` · Modified ${item.modified} UTC` : '';
  return `${key} · ${depth[item.status]}${date}`;
}

export function emptyMatches({ matches, folders }) {
  if (matches.next || matches.offset) return 'No current matches on this page.';
  if (matches.limited || folders.some(f => f.problem))
    return 'No current matches to show. Some evidence is hidden.';
  if (!folders.some(({ progress: p }) => p && p.total > p.remaining + (p.skipped || 0))) {
    return 'No files were checked for this question.';
  }
  return 'No matches in the material checked.';
}

export function comparisonText({ comparison, items, next, offset, limited }) {
  if (comparison.one_time) return 'One-time folder · no comparison across separate folder choices.';
  if (comparison.first) return 'First run · baseline for this saved scan.';
  if (comparison.revised) return 'Question or criteria changed · new baseline.';
  if (
    !comparison.incomplete &&
    !limited &&
    !next &&
    !offset &&
    (items || []).every(item => item.change === 'unchanged')
  )
    return 'No changes to matches since the previous run.';
  return 'Compared with the previous run of this saved scan.';
}

export function matchList(view, inspect, page, choose, select) {
  const box = node('section');
  box.className = 'scan-matches';
  const { criteria, items, limited, next, offset } = view.matches;
  const comparison = view.matches.comparison;
  if (comparison) {
    box.append(node('strong', comparison.name), node('p', comparison.question));
    box.append(node('p', comparisonText(view.matches)));
    if (comparison.incomplete)
      box.append(
        node('p', 'Incomplete comparison · missing matches do not mean files were removed.')
      );
    for (const key of comparison.omitted || [])
      box.append(
        node(
          'p',
          `${key[0].toUpperCase() + key.slice(1)} skipped · unavailable or not selected for this review.`
        )
      );
  }
  box.append(node('strong', 'Your criteria'), node('p', terms(criteria)));
  if (limited)
    box.append(node('p', 'Some evidence is no longer available. Only current matches appear.'));
  if (!items?.length) box.append(node('p', emptyMatches(view)));
  for (const item of items || []) {
    const row = button('', () => inspect(item.ref));
    row.className += ' scan-hit';
    if (comparison) {
      const change = { new: 'New match', changed: 'Changed match', unchanged: 'Unchanged match' }[
        item.change
      ];
      if (change) row.append(node('strong', change));
    }
    row.append(node('bdi', item.name), node('span', matchReason(item)), node('small', label(item)));
    box.append(select ? select(item, row) : row);
  }
  if (offset) box.append(button('Previous matches', () => page(offset - 12)));
  if (next) box.append(button('More matches', () => page(next)));
  if (view.references.incomplete)
    box.append(
      node(
        'p',
        'Unchecked or unreadable text hasn’t been ruled out. Review coverage below before relying on these results.'
      )
    );
  if (choose && view.folders.some(f => !f.contents && !f.problem)) {
    const offer = node('div');
    const gap = node(
      'p',
      'Metadata-only folders: contents not examined. A new scan needs your approval to read them.'
    );
    offer.append(
      gap,
      button('Review reading options', choose),
      button('Keep metadata only', () => offer.replaceChildren(gap))
    );
    box.append(offer);
  }
  return box;
}

function helpPanel(help, ask) {
  const panel = node('section');
  panel.className = 'scan-help';
  panel.setAttribute('aria-label', 'Optional AI help');
  if (help?.preview) {
    const { provider, model, max_cents, prompt, data, token } = help.preview;
    panel.append(
      node('h2', 'Preview AI help'),
      node('strong', `${provider} · ${model}`),
      node(
        'p',
        `One request · at most ${max_cents}¢. No file text, names, or workspace context are added.`
      ),
      node('strong', 'Prompt'),
      node('p', prompt),
      node('strong', 'Exact data'),
      node('pre', data),
      button('Keep local', () => ask('scan-decline', token)),
      button('Approve and send once', () => ask('scan-send', token), true)
    );
    return panel;
  }
  const notices = {
    unavailable: 'No eligible provider or criteria. Local results are still available.',
    failed: 'No usable AI suggestion. Local results are unchanged.',
    declined: 'Kept local. Nothing sent.',
    suggestion: `AI suggestion · not evidence. Try searching for “${help?.suggestion}”.`
  };
  if (help) panel.append(node('p', notices[help.status]));
  panel.append(
    button('Preview AI help', () => ask('scan-preview')),
    node('small', 'Optional · suggest another search term. Nothing sent without approval.')
  );
  return panel;
}

export function matchDetail(body, { matches, help }, back, ask) {
  const panel = ask ? helpPanel(help, ask) : node('div');
  if (help?.preview) {
    body.replaceChildren(panel);
    return;
  }
  const item = matches.items[0];
  const detail = node('section');
  detail.className = 'scan-matches';
  detail.append(
    node('h2', item.path || item.name),
    node('small', label(item)),
    node('p', terms(matches.criteria)),
    node('strong', matchReason(item))
  );
  if (item.filename?.length)
    detail.append(
      node(
        'p',
        'The filename suggests a connection, not what the document says. Check the original before relying on it.'
      )
    );
  for (const p of item.quotes || []) {
    const where = `${p.page ? `Page ${p.page} · ` : ''}Passage ${p.passage}${p.ocr ? ' · OCR' : ''}`;
    detail.append(node('small', where), node('blockquote', p.text));
  }
  if (item.text)
    detail.append(
      node(
        'p',
        'These excerpts show matching terms. Verify their meaning and dates in the original.'
      )
    );
  if (item.status !== 'readable') detail.append(node('p', 'The full text was not checked.'));
  body.replaceChildren(detail, panel, button('Back to matches', back));
  if (help) panel.scrollIntoView({ block: 'nearest' });
}
