import { node } from './away-file.js';

const fields = {
  types: 'Document types',
  identifiers: 'Identifiers',
  keywords: 'Keywords',
  dates: 'Dates · YYYY or YYYY-MM-DD'
};
export const dateModes = {
  mentioned: 'Mentioned in text or name',
  tax: 'Tax year label',
  issued: 'Issued or invoice date label',
  modified: 'File modified (UTC)'
};
const stop = new Set(
  'a all an and are by can documents files find for from have i in is list me my of on or please related search show the to what where which with year'.split(
    ' '
  )
);

// A deliberately literal, editable first pass. Only an explicit Save sends
// the original sentence. Ordinary scans send just the final criteria.
export function interpret(text) {
  const result = { types: [], identifiers: [], keywords: [], dates: [] };
  for (const token of text.toLowerCase().match(/[\p{L}\p{N}]+(?:[-_./][\p{L}\p{N}]+)*/gu) || []) {
    const kind = token.match(
      /^(invoice|receipt|estimate|contract|agreement|statement|letter|report|note|manual|proposal|budget|plan|itinerary|quote)s?$/
    );
    if (kind) result.types.push(kind[1]);
    else if (/^\d{4}(?:-\d\d-\d\d)?$/.test(token)) result.dates.push(token);
    else if (/\d/.test(token)) result.identifiers.push(token);
    else if (!stop.has(token)) result.keywords.push(token === 'taxes' ? 'tax' : token);
  }
  for (const field of Object.keys(fields)) result[field] = [...new Set(result[field])];
  return result;
}

function input(label, parent, tag = 'input') {
  const wrap = node('label', label);
  const el = node(tag);
  el.autocomplete = 'off';
  wrap.append(el);
  parent.append(wrap);
  return el;
}

const split = value => [
  ...new Set(
    value
      .split(',')
      .map(term => term.trim().replace(/\s+/g, ' '))
      .filter(Boolean)
  )
];

// Relative dates are a question for the owner to check against passages,
// never a modification-date filter. Do not require every word of the request.
export function chatTerms(question) {
  return interpret(
    question.replace(
      /\b(?:expir(?:ing|es?) within (?:the next )?(?:six|6) months|scan|downloads|desktop|folders?|could|would|you)\b/gi,
      ' '
    )
  );
}

// `question` is fixed (it came from a chat); `draft` is only a starting point.
export function questionEditor(parent, question = '', saved, draft = '') {
  const section = node('section');
  section.className = 'scan-question';
  const ask = question
    ? node('strong', question)
    : input(saved ? 'What should Ori find?' : 'What should Ori find? (optional)', section);
  ask.maxLength = 300;
  ask.placeholder = 'Find invoices related to my 2025 taxes';
  const preview = node('div');
  preview.hidden = true;
  const grid = node('div');
  grid.className = 'scan-terms';
  const controls = {};
  for (const [key, label] of Object.entries(fields)) controls[key] = input(label, grid);
  const mode = input('How to check dates', grid, 'select');
  for (const [value, label] of Object.entries(dateModes)) mode.add(new Option(label, value));
  const warning = node('p');
  warning.setAttribute('role', 'alert');
  preview.append(
    node(
      'p',
      question
        ? 'Edit these comma-separated terms. Match any one type and every other term. Check expiry dates yourself in cited passages, not file dates.'
        : 'Edit these comma-separated terms. Match any one type and every other term. Changing the question resets your edits.'
    ),
    grid,
    node(
      'p',
      'A mention or modification date doesn’t prove an invoice date or tax year. Label checks look for literal wording.'
    ),
    node(
      'small',
      saved
        ? 'Each run needs your approval. Metadata checks names and dates; local reading can also check supported text.'
        : 'Rechecks unchanged files too. Metadata only checks names and modification dates. Local reading searches supported text and keeps short citations in private history. No AI.'
    ),
    warning
  );
  ask.oninput = () => {
    preview.hidden = !ask.value.trim();
    const parsed = interpret(ask.value);
    for (const key of Object.keys(fields)) controls[key].value = parsed[key].join(', ');
    mode.value = 'mentioned';
    warning.textContent = '';
  };
  if (question) {
    section.prepend(ask);
    preview.hidden = false;
    const parsed = chatTerms(question);
    for (const key of Object.keys(fields)) controls[key].value = parsed[key].join(', ');
  }
  if (saved) {
    ask.value = saved.question;
    preview.hidden = !saved.question;
    for (const key of Object.keys(fields))
      controls[key].value = saved.criteria?.[key]?.join(', ') || '';
    mode.value = saved.criteria?.date_mode || 'mentioned';
  }
  if (draft) {
    ask.value = draft;
    ask.oninput();
  }
  section.append(preview);
  parent.append(section);
  return confirm => {
    if (!question && !ask.value.trim()) return confirm();
    const criteria = {};
    for (const [key, el] of Object.entries(controls)) criteria[key] = split(el.value);
    const terms = Object.values(criteria).flat();
    criteria.date_mode = criteria.dates.length ? mode.value : '';
    const validDate = date => {
      if (/^\d{4}$/.test(date)) return true;
      if (mode.value === 'tax' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
      const day = new Date(date);
      return !Number.isNaN(day.valueOf()) && day.toISOString().startsWith(date);
    };
    if (!terms.length || terms.length > 12 || terms.some(term => [...term].length > 64)) {
      warning.textContent = question
        ? 'Enter 1–12 search terms, up to 64 characters each.'
        : 'Use 1–12 terms, up to 64 characters each, or clear the question for an ordinary scan.';
      controls.types.focus();
    } else if (!criteria.dates.every(validDate)) {
      warning.textContent = 'Use a four-digit tax year, or YYYY or YYYY-MM-DD for other dates.';
      controls.dates.focus();
    } else confirm(criteria, question || ask.value.trim());
  };
}
