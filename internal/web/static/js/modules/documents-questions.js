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

// The server's neutral line when the names are too long to list.
const undecidedLong = 'Ask me which of these to use.';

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

const sentences = text => text.split(/(?<=[.!?]) +/).filter(Boolean);
const bare = line => line.replace(/[.!?]+$/, '').toLowerCase();
const mentions = (text, name) =>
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
// when the owner put it in other words. The rest of the section stays, and the
// review shows both versions, so nothing is replaced unseen.
function answeredText(row, answers, talk) {
  const known = q => [...namesOf(q), ...(q.earlier ? namesOf(q.earlier) : [])];
  const saved = row.saved || '';
  const lead = opening(saved, answers.flatMap(known));
  let parts = sentences(saved.slice(lead.length))
    .filter(line => line !== undecidedLong)
    .map(text => ({ text }));
  for (const q of answers) {
    const before = q.earlier || q;
    const next = { text: oneLine(talk.text(q)), answer: true };
    // A follow-up adds to the answer it hangs on. It never replaces it.
    const follows = q.parent || talk.questions().some(first => talk.followUp(first) === q);
    const same = find(parts, wordsOf(before));
    if (same) parts.splice(...same, next);
    else {
      const about = parts.filter(
        part => !part.answer && known(q).some(name => mentions(part.text, name))
      );
      const at = parts.indexOf(about[0]);
      if (follows || (at < 0 && !q.changed && q.again !== 'answered')) parts.push(next);
      else if (at < 0) parts = [...parts.filter(part => part.answer), next];
      else {
        parts[at] = next;
        parts = parts.filter(part => !about.includes(part));
      }
    }
    // What followed from the earlier answer goes with it.
    if (!follows)
      for (const { follow_up: follow } of before.choices)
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
    const answer = settled.find(q => sameMatter(namesOf(q), s.names));
    // A settled answer keeps its section, however the draft words or splits it.
    let row =
      rows.find(r => r.title.toLowerCase() === s.title.toLowerCase()) ||
      rows.find(r => r.saved && r.title === answer?.section) ||
      rows.find(r => r.saved && s.names.every(name => r.saved.includes(name)));
    if (!row) {
      row = { title: s.title, text: suggestion, spare: rows.length >= maxSections };
      rows.push(row);
    } else if (row.saved && !s.opened && row.saved !== suggestion && !answer)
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
    // An answer never drops out unseen. A full guide asks what to leave out.
    row.checked = Boolean(row.answered || (!row.spare && (row.saved || !unsettled)));
  }
  // The owner may have taught another section about these items before. Point at
  // it. Only they can tell whether it still fits the new answer.
  for (const row of rows.filter(r => r.saved && !r.answered)) {
    const chosen = rows.flatMap(r => (r.answered ? r.questions.filter(talk.answered) : []));
    row.overlap = chosen.flatMap(namesOf).find(name => mentions(row.saved, name));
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
    if (topic.state === 'answered' && Number.isInteger(talk.picked(q))) {
      topic.choice = talk.picked(q) + 1;
      if (plan.includes(next) && state(next)) topic.follow_up = state(next);
    }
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
