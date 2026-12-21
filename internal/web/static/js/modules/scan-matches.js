import { button, depth, node } from './away-file.js';
import { dateModes } from './scan-question.js';

export function matchReason(item) {
  if (item.filename?.length) {
    const clue = item.text ? 'Text + filename' : 'Filename only';
    return `Possible match · ${clue} · ${item.filename.join(', ')}`;
  }
  return item.text ? 'Supported by text · Inspect passages' : 'Modification date only';
}

function terms(criteria) {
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
  const key = item.key[0].toUpperCase() + item.key.slice(1);
  const date = item.modified ? ` · Modified ${item.modified} UTC` : '';
  return `${key} · ${depth[item.status]}${date}`;
}

export function matchList(view, inspect, page, choose) {
  const box = node('section');
  box.className = 'scan-matches';
  const { criteria, items, limited, next, offset } = view.matches;
  box.append(node('strong', 'Your criteria'), node('p', terms(criteria)));
  if (limited)
    box.append(node('p', 'Some evidence is no longer available. Only current matches appear.'));
  if (!items?.length) {
    const none =
      next || offset ? 'No current matches on this page.' : 'No matches in the material checked.';
    box.append(node('p', none));
  }
  for (const item of items || []) {
    const row = button('', () => inspect(item.ref));
    row.className += ' scan-hit';
    row.append(node('bdi', item.name), node('span', matchReason(item)), node('small', label(item)));
    box.append(row);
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
  if (view.folders.some(f => !f.contents && !f.problem)) {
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

export function matchDetail(body, matches, back) {
  const item = matches.items[0];
  const detail = node('section');
  detail.className = 'scan-matches';
  detail.append(
    node('h2', item.name),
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
  body.replaceChildren(detail, button('Back to matches', back));
}
