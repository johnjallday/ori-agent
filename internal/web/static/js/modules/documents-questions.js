// What the owner has answered so far, and what that does to the draft guide.
// Nothing here is saved, sent or drawn. The page keeps it until Save.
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
const askEachTime = q => `Ask me each time: ${q.question}`;

export const namesOf = q => [...new Set(q.choices.map(choice => choice.name))];

// The server's rule for telling a reworded question from a new one.
export function sameMatter(a, b) {
  const other = new Set(b.map(name => name.toLowerCase()));
  return new Set(a.map(name => name.toLowerCase()).filter(name => other.has(name))).size > 1;
}

// The line a section holds until its question is answered. It takes no side.
export const undecided = names =>
  names.length > 1
    ? `Ask me before choosing between ${names.slice(0, -1).join(', ')} and ${names.at(-1)}.`
    : `Ask me before using ${names[0]}.`;

// One review asks at most `limit` questions, follow-ups included. A follow-up
// takes the place of the least useful question left, never of one already
// asked, and a question that was shown still counts after an answer changes.
export function interview(questions = [], limit = 3) {
  const asked = [...questions];
  const shown = new Set();
  const answers = new Map();
  const opened = new Set(); // by the owner, so outside the limit
  const answer = q => {
    if (!answers.has(q)) answers.set(q, { edits: {} });
    return answers.get(q);
  };
  const followUp = q => {
    const { pick, skipped } = answers.get(q) || {};
    return !skipped && Number.isInteger(pick) ? q.choices[pick].follow_up || null : null;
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
  const picked = q => (answers.get(q)?.skipped ? undefined : answers.get(q)?.pick);
  function text(q) {
    const { pick, edits } = answers.get(q) || {};
    if (pick === undefined) return '';
    if (edits[pick] !== undefined) return edits[pick];
    if (pick === explain) return '';
    return pick === askFirst ? askEachTime(q) : q.choices[pick].guidance;
  }
  return {
    plan,
    followUp,
    picked,
    text,
    questions: () => [...asked],
    opened: q => opened.has(q),
    add(q) {
      asked.push(q);
      for (const next of [q, ...q.choices.map(choice => choice.follow_up)]) opened.add(next);
      return q;
    },
    show(q) {
      if (!opened.has(q)) shown.add(q);
    },
    // Changing an answer keeps the words typed for the others.
    choose(q, pick) {
      Object.assign(answer(q), { pick, skipped: false });
    },
    edit(q, value) {
      const a = answer(q);
      a.edits[a.pick] = value;
    },
    skip(q) {
      answer(q).skipped = true;
    },
    clear(q) {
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

const wordsOf = q => [...q.choices.map(choice => choice.guidance), askEachTime(q)];

// Put a new answer where the earlier one stands, and take out what followed
// from it. Returns '' when the owner had settled it in other words.
function replaceAnswer(text, q, next) {
  const before = q.earlier || q;
  const words = wordsOf(before).find(line => text.includes(line));
  if (!words) return '';
  let rest = text.replace(words, () => '\n');
  for (const { follow_up: follow } of before.choices)
    for (const line of follow ? wordsOf(follow) : []) rest = rest.replace(line, () => '');
  return rest
    .replace('\n', () => next)
    .replace(/ {2,}/g, ' ')
    .trim();
}

function answeredText(row, answers, talk) {
  let text = row.saved && !row.saved.includes(row.neutral) ? row.saved : '';
  const added = [];
  for (const q of answers) {
    const next = oneLine(talk.text(q));
    const settled = q.changed || q.again === 'answered';
    const replaced = text && settled && replaceAnswer(text, q, next);
    if (replaced) text = replaced;
    else {
      // The review shows both versions, so nothing is replaced unseen.
      if (settled) text = '';
      added.push(next);
    }
  }
  if (!added.length) return text;
  return text ? `${text} ${added.join(' ')}` : withNames(row.names, added.join(' '));
}

// Saved guidance comes first and stays as it is unless the owner changes it.
// A drafted section about the same items is offered beside it, never instead.
// What the owner already answered needs no other suggestion.
export function guideRows({
  saved = [],
  sections = [],
  talk = interview(),
  dismissed = [],
  settled = [],
  own = [],
  kept = new Map()
}) {
  let rows = saved.map(p => ({ title: p.title, saved: p.description, text: p.description }));
  const home = new Map();
  for (const s of sections) {
    const suggestion = withNames(s.names, s.guidance);
    let row =
      rows.find(r => r.title.toLowerCase() === s.title.toLowerCase()) ||
      rows.find(r => r.saved && s.names.every(name => r.saved.includes(name)));
    if (!row) {
      row = { title: s.title, text: suggestion, spare: rows.length >= maxSections };
      rows.push(row);
    } else if (
      row.saved &&
      !s.opened &&
      row.saved !== suggestion &&
      !settled.some(q => sameMatter(namesOf(q), s.names))
    )
      row.suggestion = suggestion;
    row.names ||= s.names;
    row.neutral ||= s.guidance;
    row.dismissed ||= dismissed.find(q => sameMatter(namesOf(q), s.names));
    home.set(s.title, row);
  }
  for (const q of talk.plan()) {
    const row = home.get(q.section);
    if (row) row.questions = [...(row.questions || []), q];
  }
  for (const row of rows) {
    const about = row.questions || [];
    const answers = about.filter(talk.answered);
    row.answered = answers.length > 0;
    row.skipped = about.filter(talk.skipped);
    if (row.answered) {
      row.text = answeredText(row, answers, talk);
      delete row.suggestion;
    }
    if (about.length) delete row.dismissed;
    // A skipped question leaves its section out. Nothing is assumed.
    const unsettled = row.skipped.length || row.dismissed;
    row.checked = !row.spare && Boolean(row.saved || row.answered || !unsettled);
  }
  // Opening an earlier question without answering it adds nothing.
  rows = rows.filter(
    r => r.saved || r.answered || !r.questions?.length || !r.questions.every(q => q.again)
  );
  for (const item of own)
    rows.push({ title: item.title, text: item.text, checked: true, skipped: [], own: item });
  for (const row of rows) {
    const choice = kept.get(row.title);
    if (choice?.checked !== undefined) row.checked = choice.checked;
    // An edit belongs to the wording it changed. A new answer starts fresh and
    // the old edit comes back with the old answer.
    row.body = choice?.edits?.[row.text] ?? row.text;
    // The saved text changed underneath an edit. Offer the edit, never apply it.
    if (row.saved && !row.answered && choice?.edits && !Object.hasOwn(choice.edits, row.text))
      row.earlierEdit = Object.values(choice.edits).at(-1);
  }
  return rows;
}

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

const wire = ({ question, context, choices }, section) => ({ section, question, context, choices });

// A dismissal of one question, or of the follow-up to an answer.
export function skippedTopic(talk, q) {
  const parent = talk.questions().find(first => talk.followUp(first) === q);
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
// is a dismissal. A question nobody reached stays open and is not recorded.
export function settledTopics(talk, rows) {
  const plan = talk.plan();
  const rowOf = q => rows.find(r => r.questions?.includes(q));
  function state(q) {
    if (talk.skipped(q)) return 'skipped';
    if (!talk.answered(q) || !rowOf(q)) return '';
    return rowOf(q).checked ? 'answered' : 'skipped';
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
    if (topic.state === 'answered' && plan.includes(next) && state(next))
      Object.assign(topic, { choice: talk.picked(q) + 1, follow_up: state(next) });
    return [topic];
  });
}

// A question the owner comes back to. A skipped follow-up is asked on its own
// once the question before it is answered. It belongs to `section` as the
// page shows it now.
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
    choices: first.choices.map(c => ({
      ...c,
      ...(c.follow_up && { follow_up: { ...c.follow_up, section } })
    })),
    again: state === 'answered' ? 'answered' : 'skipped'
  };
}
