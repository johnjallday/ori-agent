// What the owner has answered so far, and what that would put in the guide.
// Nothing here is saved, sent or drawn. The chat keeps it until Save.
export const guideLimit = 240;
export const maxSections = 6;
export const askFirst = 'ask';
export const explain = 'explain';

export const oneLine = value =>
  String(value || '')
    .replace(/\p{Cc}+/gu, ' ')
    .trim();
export const size = value => Array.from(oneLine(value)).length;
const fits = value => size(value) > 0 && size(value) <= guideLimit;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const askEachTime = q => `Ask me each time: ${q.question}`;

// The host accepts a short plain title. A file name can hold an ending, or look
// like a web address.
export const plainTitle = name =>
  name
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[/\\?#@:.\s]+/g, ' ')
    .trim();

export const namesOf = q => q.about || [];

// The server's rule for telling a reworded question from a new one.
export function sameMatter(a, b) {
  const other = new Set(b.map(name => name.toLowerCase()));
  const shared = new Set(a.map(name => name.toLowerCase()).filter(name => other.has(name))).size;
  return shared > 1 || (shared === 1 && a.length === 1 && b.length === 1);
}

// One review asks at most `limit` questions, follow-ups included. A follow-up
// takes the place of the least useful question left, never of one already
// asked, and a question that was shown still counts after an answer changes.
export function interview(questions = [], limit = 3) {
  const asked = [...questions];
  const shown = new Set();
  const answers = new Map();
  const opened = new Set(); // by the owner, so outside the limit
  const answer = q => {
    if (!answers.has(q)) answers.set(q, { words: '' });
    return answers.get(q);
  };
  const picked = q => (answers.get(q)?.skipped ? undefined : answers.get(q)?.pick);
  const followUp = q => {
    const pick = picked(q);
    return Number.isInteger(pick) ? q.choices[pick].follow_up || null : null;
  };
  function plan() {
    let room = limit - shown.size;
    const list = [];
    for (const q of asked)
      for (const next of [q, followUp(q)]) {
        if (!next || (next !== q && !list.includes(q))) continue;
        if (opened.has(next) || shown.has(next) || room-- > 0) list.push(next);
      }
    return list;
  }
  // What the owner said, as they see it under their answer.
  function text(q) {
    const pick = picked(q);
    if (pick === undefined) return '';
    if (pick === explain) return answers.get(q).words;
    return pick === askFirst ? askEachTime(q) : q.choices[pick].guidance;
  }
  return {
    plan,
    followUp,
    picked,
    text,
    // What the guide would say. Their own words often mean nothing without the
    // question, such as "The newest one".
    guidance(q) {
      const full = `${q.question} ${text(q)}`;
      return picked(q) === explain && size(full) <= guideLimit ? full : text(q);
    },
    questions: () => [...asked],
    parentOf: q => asked.find(first => followUp(first) === q),
    add(q) {
      asked.push(q);
      for (const next of [q, ...(q.choices || []).map(choice => choice.follow_up)])
        opened.add(next);
      return q;
    },
    show(q) {
      if (!opened.has(q)) shown.add(q);
    },
    choose(q, pick, words = '') {
      Object.assign(answer(q), { pick, words: oneLine(words), skipped: false });
    },
    skip(q) {
      answer(q).skipped = true;
    },
    // A follow-up goes with the answer it belonged to.
    clear(q) {
      const next = followUp(q);
      if (next) answers.delete(next);
      answers.delete(q);
    },
    skipped: q => Boolean(answers.get(q)?.skipped),
    answered: q => picked(q) !== undefined && fits(text(q))
  };
}

const withNames = (names, text) => {
  const full = `${names.join(', ')} — ${text}`;
  return names.length && size(full) <= guideLimit ? full : text;
};

const wordsOf = q => [...(q.choices || []).map(choice => choice.guidance), askEachTime(q)];

const sentences = text => text.split(/(?<=[.!?]) +/).filter(Boolean);
// A sentence that only puts the choice off, such as "Confirm which one is final".
// Any answer takes its place. "Ask me before sending" is a rule, and stays.
const defers = text =>
  /^(?:(?:please|always|first) )*(?:ask|confirm|clarify|verify|check|find out)\b.*\b(?:which|whether|what)\b/i.test(
    text
  );
const bare = line => line.replace(/[.!?]+$/, '').toLowerCase();
export const mentions = (text, name) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
    'iu'
  ).test(text);

// "Prints, Exports — " says what the guidance is about. It is no answer.
function opening(text, names) {
  const end = text.indexOf(' — ');
  const listed = end < 0 ? [] : text.slice(0, end).toLowerCase().split(', ');
  return names.some(name => listed.includes(name.toLowerCase())) ? text.slice(0, end + 3) : '';
}

// Where these exact lines stand among the saved sentences.
function find(parts, lines) {
  for (const line of lines) {
    const words = sentences(line).map(bare);
    const at = parts.findIndex((_, i) =>
      words.every(
        (word, k) => parts[i + k] && !parts[i + k].answer && bare(parts[i + k].text) === word
      )
    );
    if (at >= 0) return [at, words.length];
  }
  return null;
}

// Two answers to one question must never stand side by side. A new answer takes
// the place of the earlier one, or of the saved sentences about the same items
// when the owner has since put it in other words. The rest of the section stays,
// and the review shows both versions, so nothing is replaced unseen.
function answeredText(row, talk) {
  const known = q => [...namesOf(q), ...(q.earlier ? namesOf(q.earlier) : [])];
  const saved = row.saved || '';
  const lead = opening(saved, row.questions.flatMap(known));
  let parts = sentences(saved.slice(lead.length)).map(text => ({ text }));
  row.overlap = undefined;
  for (const q of row.questions) {
    const before = q.earlier || q;
    const next = { text: talk.guidance(q), answer: true };
    // A follow-up adds to the answer it hangs on. It never replaces it.
    const follows = q.parent || talk.parentOf(q);
    const said = find(parts, wordsOf(before));
    // Their own words follow the question they answered.
    const own = !said && find(parts, [before.question]);
    if (said) parts.splice(...said, next);
    else if (own) parts = [...parts.filter((part, i) => part.answer || i < own[0]), next];
    else {
      const about = parts.filter(
        part => !part.answer && known(q).some(name => mentions(part.text, name))
      );
      const at = parts.indexOf(about[0]);
      const renewed = q.earlier || q.changed || q.again === 'answered';
      if (follows) parts.push(next);
      else if (!renewed) {
        // They taught this without being asked. Only they can tell whether it
        // still fits, so it stays and is pointed out.
        const stays = about.filter(part => !defers(part.text));
        parts = [...parts.filter(part => !about.includes(part) || stays.includes(part)), next];
        if (stays.length) row.overlap = known(q).find(name => mentions(stays[0].text, name));
      } else if (at < 0) parts = [...parts.filter(part => part.answer), next];
      else {
        parts[at] = next;
        parts = parts.filter(part => !about.includes(part));
      }
    }
    // What followed from the earlier answer goes with it.
    if (!follows)
      for (const { follow_up: follow } of before.choices || [])
        for (const line of follow ? wordsOf(follow) : []) {
          const gone = find(parts, [line]);
          if (gone) parts.splice(...gone);
        }
  }
  const text = parts
    .map((part, i) => part.text + (parts[i + 1] && !/[.!?]$/.test(part.text) ? '.' : ''))
    .join(' ');
  if (!lead && !parts.some(part => !part.answer)) return withNames(row.names, text);
  return size(lead + text) <= guideLimit ? lead + text : text;
}

function freeTitle(rows, title, names) {
  const taken = name => rows.some(row => same(row.title, name));
  if (!taken(title)) return title;
  const plain = plainTitle(names[0] || '');
  const options = [
    ...(plain ? [`${title} (${plain})`] : []),
    ...Array.from({ length: maxSections + 1 }, (_, i) => `${title} ${i + 2}`)
  ];
  return options.find(name => Array.from(name).length <= 80 && !taken(name)) || title;
}

// Everything the guide would hold: what the owner said, what the manager only
// guesses, and what is saved already. Nothing a manager guessed is chosen for
// them. Saved guidance stays as it is unless they changed it.
export function reviewRows({
  saved = [],
  guesses = [],
  talk = interview(),
  settled = [],
  own = [],
  kept = new Map()
}) {
  const rows = saved.map(p => ({
    kind: 'saved',
    title: p.title,
    saved: p.description,
    text: p.description,
    checked: true
  }));
  // Where the answer to this question already lives, if anywhere.
  function home(q) {
    const names = namesOf(q);
    const earlier = settled.find(other => sameMatter(namesOf(other), names));
    return (
      rows.find(row => row.saved && same(row.title, q.section)) ||
      rows.find(row => earlier && row.saved && same(row.title, earlier.section)) ||
      rows.find(row => row.questions?.some(other => sameMatter(namesOf(other), names))) ||
      rows.find(
        row =>
          row.saved &&
          (names.length > 1
            ? names.every(name => mentions(row.saved, name))
            : opening(row.saved, names))
      )
    );
  }
  for (const q of talk.plan().filter(talk.answered)) {
    let row = home(q);
    if (!row) {
      row = { title: freeTitle(rows, q.section, namesOf(q)) };
      rows.push(row);
    }
    row.questions = [...(row.questions || []), q];
    row.names = [...new Set([...(row.names || []), ...namesOf(q)])];
  }
  for (const row of rows.filter(r => r.questions))
    Object.assign(row, {
      kind: 'told',
      text: answeredText(row, talk),
      checked: true,
      typed: row.questions.some(q => talk.picked(q) === explain)
    });
  for (const item of own) {
    let row = rows.find(r => same(r.title, item.title));
    if (row) row.text = `${row.text}${/[.!?]$/.test(row.text) ? '' : '.'} ${item.text}`;
    else {
      row = { title: item.title, text: item.text, checked: true };
      rows.push(row);
    }
    Object.assign(row, { kind: 'told', own: item, typed: true });
  }
  for (const s of guesses)
    rows.push({
      kind: 'guess',
      title: freeTitle(rows, s.title, s.names),
      text: withNames(s.names, s.guidance),
      checked: false
    });
  // The owner may have taught another section about these items before. Point at
  // it. Only they can tell whether it still fits the new answer.
  const chosen = rows.flatMap(row => row.questions || []);
  for (const row of rows.filter(r => r.kind === 'saved'))
    row.overlap = chosen.flatMap(namesOf).find(name => mentions(row.saved, name));
  return remembered(rows, kept);
}

// Edits and exclusions survive a change to an answer. An edit belongs to the
// wording it changed, so a new answer starts fresh.
function remembered(rows, kept) {
  for (const row of rows) {
    const choice = kept.get(row.title);
    if (choice?.checked !== undefined) row.checked = choice.checked;
    row.body = choice?.edits?.[row.text] ?? row.text;
  }
  return rows;
}

// The sections of the guide editor: what is saved, and what the owner adds.
export function guideRows({ saved = [], own = [], kept = new Map() }) {
  const rows = remembered(
    [
      ...saved.map(p => ({ title: p.title, saved: p.description, text: p.description })),
      ...own.map(item => ({ title: item.title, text: item.text, own: item, typed: true }))
    ].map(row => ({ ...row, checked: true })),
    kept
  );
  // The saved text changed underneath an edit. Offer the edit, never apply it.
  for (const row of rows) {
    const edits = kept.get(row.title)?.edits;
    if (row.saved && edits && !Object.hasOwn(edits, row.text))
      row.earlierEdit = Object.values(edits).at(-1);
  }
  return rows;
}

// What these rows leave in the guide. A new answer the owner unchecks leaves
// what was saved before it.
export const guideOf = rows =>
  rows.map(row =>
    row.kind === 'told' && row.saved && !row.checked
      ? { ...row, body: row.saved, checked: true }
      : row
  );

// What saving would do to the guide the manager uses now.
export function guideChanges(saved = [], projects = []) {
  const after = new Map(projects.map(p => [p.title, p.description]));
  const before = new Map(saved.map(p => [p.title, p.description]));
  return [
    ...projects
      .filter(p => before.get(p.title) !== p.description)
      .map(p => ({ title: p.title, before: before.get(p.title), after: p.description })),
    ...saved.filter(p => !after.has(p.title)).map(p => ({ title: p.title, before: p.description }))
  ];
}

const wire = ({ question, about, context, choices, example }, section) => ({
  section,
  about,
  question,
  context,
  choices,
  example
});

// A dismissal of one question, or of the follow-up to an answer.
export function skippedTopic(talk, q) {
  const parent = talk.parentOf(q);
  return parent
    ? {
        question: wire(parent, parent.section),
        state: 'open',
        choice: talk.picked(parent) + 1,
        follow_up: 'skipped'
      }
    : { question: wire(q, q.section), state: 'skipped' };
}

// Which matters this save settles. An answer the owner left out of the guide
// is a dismissal, unless an earlier one stays. A question nobody reached stays
// open and is not recorded.
export function settledTopics(talk, rows) {
  const plan = talk.plan();
  const rowOf = q => rows.find(row => row.questions?.includes(q));
  function state(q) {
    // The owner came back to an answer and left it as it is.
    if (talk.skipped(q)) return q.again === 'answered' ? '' : 'skipped';
    const row = rowOf(q);
    if (!talk.answered(q) || !row) return '';
    return row.checked ? 'answered' : row.saved ? '' : 'skipped';
  }
  return talk.questions().flatMap(q => {
    if (!plan.includes(q) || !state(q)) return [];
    const section = rowOf(q)?.title || q.section;
    // A follow-up revisited on its own settles its part of the first matter.
    if (q.parent)
      return [
        {
          question: wire(q.parent, section),
          state: 'answered',
          choice: q.choice,
          follow_up: state(q)
        }
      ];
    const topic = { question: wire(q, section), state: state(q) };
    const next = talk.followUp(q);
    if (topic.state === 'answered' && Number.isInteger(talk.picked(q))) {
      topic.choice = talk.picked(q) + 1;
      if (plan.includes(next) && state(next)) topic.follow_up = state(next);
    }
    return [topic];
  });
}

// What the owner has not decided yet: asked and not reached, or skipped.
export const openTopics = (topics = []) =>
  topics.filter(t => t.state !== 'answered' || t.follow_up === 'skipped');

// A question the owner comes back to. A skipped follow-up is asked on its own
// once the question before it is answered. It belongs to `section` as the
// guide shows it now.
export function openTopic(topic, section = topic.question.section) {
  const { question: first, state, choice, follow_up: next } = topic;
  if (state === 'answered' && next === 'skipped')
    return {
      ...first.choices[choice - 1].follow_up,
      section,
      again: 'skipped',
      parent: first,
      choice
    };
  return {
    ...first,
    section,
    again: state === 'answered' ? 'answered' : 'skipped'
  };
}
