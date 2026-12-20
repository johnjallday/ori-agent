// Which of a card's actions a typed request means. Ori decides this by itself:
// no model hears of the request before the person allows it.

// "Please could you …": what comes before the verb that says what to do.
const opening =
  /^(?:(?:hey|hi|ok|okay|so|then|also|now|just|please|pls|kindly|ori|first|next|finally)\b[\s,:-]*|(?:can|could|would|will) (?:you|we|i)\s+|(?:i|we)(?:['’]d| would) like (?:you )?to\s+|(?:i|we) (?:want|need)(?: you)? to\s+|help me(?: to)?\s+|let['’]?s\s+|go ahead and\s+)+/;

// What can be written: the first of these after the verb, as long as it is the
// thing itself. A summary "of this email" is no email, a list "of every task"
// no ticket.
const letter = 'e-?mail|message|letter|reply|response';
const written = {
  draft: letter,
  ticket: [/ticket|to-?do|reminder|task/.source, `follow-?up(?! (?:${letter})\\b)`].join('|'),
  summary: 'summary|overview|recap'
};
const making =
  '(?:write|draft|compose|prepare|create|make|add|set up|turn|give|(?:send|show|get) (?:me|us)|(?:open|file|log|raise|start) an?)';
const aside = '(?! (?:(?:of|about|from|for|with|in|on|every|each|list|table)\\b|to\\b(?!-)))';

// The file itself and nothing in it: "it", "the Northstar invoice", but not
// "the dates" or "them".
const things =
  '(?:file|document|doc|pdf|download|invoice|receipt|statement|contract|letter|report|photo|picture|image|zip|archive)s?';
const here = '(?:to|in|into|under|away|out|over|up|there|somewhere|with|please|now|today|later)';
const file = `(?:(?:this|that|the|my) (?:[\\w-]+ )?${things}|(?:this|that|it)(?= ${here}\\b|$))`;

const clause = (...patterns) => new RegExp(`^(?:${patterns.join('|')})`);
const writes = Object.entries(written).map(([kind, words]) => [
  kind,
  clause(`${making}\\b(?:${aside}.)*? (?:${words})\\b`)
]);
const verbs = [
  [
    'organize',
    clause(
      '(?:organi[sz]e|move|sort|tidy(?: up)?|archive|trash|delete)$',
      `(?:organi[sz]e|move|sort|tidy(?: up)?|archive|store|place|trash|delete) ${file}(?! by\\b)`,
      `put ${file} (?:in|into|under|away|back)\\b`,
      `save ${file} (?:to|in|into|under)\\b`,
      `file ${file}`,
      'move (?:to|into)\\b',
      `(?:send|throw) ${file}.*\\b(?:trash|bin|folder|archive|away)\\b`
    )
  ],
  [
    'summary',
    clause(
      '(?:summari[sz]e|sum up|recap|condense|tl;?dr)\\b',
      '(?:an? )?(?:short |quick |brief )?(?:summary|overview)\\b'
    )
  ],
  ['ticket', clause('ticket\\b', 'remind (?:me|us)\\b', 'follow up\\b')],
  [
    'draft',
    clause(
      '(?:e-?mail(?! address)|mail|reply|respond|forward|compose|draft|notify)\\b',
      '(?:send|ask|tell|message|remind) (?!(?:me|us|yourself|if|whether|what|when|who|how|why)\\b)',
      'write (?:back|to)\\b',
      'let (?!(?:me|us)\\b).+ know\\b'
    )
  ]
];
// A thing to make out of the contents is an answer, not a place for the file.
const shaped = /\b(?:table|list|spreadsheet|bullets?|words|sentences?|paragraphs?)\b/;
const first = ['draft', 'ticket', 'organize', 'summary'];

function sortPart(part) {
  // "Write a summary …", "write a message about the summary": the one that
  // comes first after the verb is the thing to write.
  const [made] = writes
    .map(([kind, verb]) => ({ kind, length: verb.exec(part)?.[0].length }))
    .filter(one => one.length)
    .sort((a, b) => a.length - b.length);
  if (made) return made.kind;
  return verbs.find(
    ([kind, verb]) => verb.test(part) && !(kind === 'organize' && shaped.test(part))
  )?.[0];
}

/**
 * Sorted by the verbs the request's parts begin with. "What did the email
 * say?" begins with none of them: anything that fits no button is a question
 * about the file.
 */
export function sortRequest(text) {
  const parts = text
    .toLowerCase()
    .split(/[.,;:!?]+(?=\s|$)|\n+|\s+(?:and|then|&)\s+/)
    .map(part => part.trim().replace(opening, ''));
  const found = new Set(parts.map(sortPart));
  return first.find(kind => found.has(kind)) || 'question';
}

/** What a button asks for by itself. */
export const usual = {
  draft: 'Draft an email about this file.',
  summary: 'Summarize this file.'
};
const wonders =
  /\?\s*$|^\s*(?:what|who|whom|whose|when|where|why|how|which|is|are|was|were|do|does|did|has|have|should|tell me|explain)\b/i;

/**
 * The words that go with a pressed button. Typed words that fit it, or only
 * add to it, go along. A question does not turn into the button's request, and
 * neither do words that were already `done` as something else: they stay in
 * the box after their answer.
 */
export function requestFor(intent, text, done) {
  const said = text.trim();
  const kind = sortRequest(said);
  if (said && kind === intent) return said;
  const adds = said && kind === 'question' && !wonders.test(said);
  const over = done?.said === said && done.intent !== intent;
  return adds && !over ? said : usual[intent];
}
