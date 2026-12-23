// What a Google Takeout export of Saved lists looks like, and what is in one
// list. Nothing here draws, sends or keeps anything, and nothing is logged: the
// text is the person's own, and is not trusted.
//
// Google publishes the fields and that a description comes first, followed by a
// blank line: developers.google.com/data-portability/schema-reference/save. The
// header's spelling and the Saved folder are as reported by people who exported.

export const LIST_LIMITS = {
  file: 4 * 1024 * 1024,
  total: 8 * 1024 * 1024,
  rows: 5000,
  cell: 20000,
  note: 4000, // what a place keeps
  malformed: 100
};

/** Why one list cannot be read. `code` is the reason, never a value from it. */
export class ListError extends Error {
  constructor(code) {
    super(`list refused: ${code}`);
    this.code = code;
  }
}

const REQUIRED = ['title', 'note', 'url'];
const COLUMNS = [...REQUIRED, 'tags', 'comment'];

/** The name of the Saved list an archive's entry is, or ''. */
export function savedListName(entry) {
  const [, folder, name] = /^(?:([^/]+)\/)?Saved\/([^/]+)\.csv$/i.exec(entry) || [];
  return !name || folder === '__MACOSX' || name.startsWith('._') ? '' : name;
}

/** The list a CSV by itself is, or ''. */
export const csvListName = file => /^(.+)\.csv$/i.exec(file)?.[1].trim() || '';

/** Whether a file name says that it is a later part of a split export. */
export const isLaterPart = file => Number(/-(\d{3})(?: ?\(\d+\))?\.zip$/i.exec(file)?.[1] || 1) > 1;

/**
 * Reads one record at `at`. `end` is where the next one starts. `cells` is null
 * for a record that cannot be used. One that breaks the rules of a CSV ends
 * nobody knows where, so `end` is the next line. One with a cell over the limit
 * is passed over to its real end: the lines of a long note are not rows.
 */
function record(text, at, limit) {
  const cells = [];
  let long = false;
  const bad = () => {
    const line = text.indexOf('\n', at);
    return { cells: null, end: line < 0 ? text.length : line + 1 };
  };
  const done = end => ({ cells: long ? null : cells, end });
  let i = at;
  for (;;) {
    let cell = '';
    if (text[i] === '"') {
      i++;
      for (;;) {
        const quote = text.indexOf('"', i);
        if (quote < 0) return bad();
        long ||= cell.length + quote - i > limit;
        if (!long) cell += text.slice(i, quote);
        i = quote + 1;
        if (text[i] !== '"') break;
        if (!long) cell += '"';
        i++;
      }
    } else {
      const from = i;
      while (i < text.length && !',\r\n'.includes(text[i])) {
        if (text[i] === '"') return bad();
        i++;
      }
      long ||= i - from > limit;
      if (!long) cell = text.slice(from, i);
    }
    cells.push(cell);
    // A row with a few cells too many is passed over whole, not cut in two.
    if (text[i] === ',' && cells.length < 50) {
      i++;
      continue;
    }
    if (i >= text.length) return done(i);
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
    if (text[i] === '\n' || text[i] === '\r') return done(i + 1);
    return bad();
  }
}

// The position of each column, or null when this is not the header of a list.
function columnsOf(cells) {
  if (!cells) return null;
  const names = cells.map(cell => cell.trim().toLowerCase());
  const known = names.every((name, i) => COLUMNS.includes(name) && names.indexOf(name) === i);
  if (!known || !REQUIRED.every(name => names.includes(name))) return null;
  return Object.fromEntries(names.map((name, i) => [name, i]));
}

// The header is the first line, or follows a description and a blank line. The
// description is not known to be quoted, so it is passed over line by line.
function findHeader(text, limit) {
  let blank = true;
  let at = 0;
  let line = 1;
  while (at < text.length && at <= limit) {
    const next = text.indexOf('\n', at);
    const end = next < 0 ? text.length : next + 1;
    if (blank) {
      const { cells, end: after } = record(text, at, 100);
      const columns = columnsOf(cells);
      if (columns)
        return {
          columns,
          width: cells.length,
          at: after,
          line: line + 1,
          described: text.slice(0, at).trim() !== ''
        };
    }
    blank = !text.slice(at, end).trim();
    at = end;
    line++;
  }
  return null;
}

/**
 * The rows of one Saved list: `{ rows, malformed, described, more }`. A row is
 * `{ line, title, note, url }`, exactly as the file gives them. `malformed` has
 * the line of each row that cannot be read. `more` says that there are tags or
 * comments, which Ori has no place for.
 */
export function readList(data, limits = LIST_LIMITS) {
  if (data.length > limits.file) throw new ListError('too_big');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new ListError('encoding');
  }
  if (text.includes('\0')) throw new ListError('encoding');
  const header = findHeader(text, limits.cell);
  if (!header) throw new ListError(text.trim() ? 'not_a_list' : 'empty');
  const { columns, width, described } = header;
  const list = { rows: [], malformed: [], described, more: false };
  let { at, line } = header;
  while (at < text.length) {
    const { cells, end } = record(text, at, limits.cell);
    const from = line;
    line += lines(text, at, end);
    at = end;
    if (cells?.every(cell => !cell.trim())) continue;
    if (cells?.length !== width) {
      list.malformed.push(from);
      if (list.malformed.length > limits.malformed) throw new ListError('malformed');
      continue;
    }
    const value = name => (name in columns ? cells[columns[name]] : '');
    list.more ||= Boolean(value('tags').trim() || value('comment').trim());
    list.rows.push({ line: from, title: value('title'), note: value('note'), url: value('url') });
    if (list.rows.length > limits.rows) throw new ListError('too_many');
  }
  if (!list.rows.length && !list.malformed.length) throw new ListError('empty');
  return list;
}

function lines(text, from, to) {
  let count = 0;
  for (let i = from; i < to; i++) {
    if (text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n')) count++;
  }
  return count;
}

/**
 * The rows of the chosen lists with each address once, in the order they come.
 * An address in two lists, or twice in one, is one place: `lists` has every
 * list it is in. A second name is kept in `names` for the person to see, and
 * different notes are all kept, below each other, while they fit in one: those
 * that don't are in `unkept`, for the person to see. A row without a link is
 * only ever left out: it is in `bare`.
 */
export function mergeLists(lists) {
  const byLink = new Map();
  const bare = [];
  lists.forEach(({ rows }, index) => {
    for (const { line, title, note, url } of rows) {
      if (!url.trim()) {
        bare.push({ list: index, line, title });
        continue;
      }
      let row = byLink.get(url);
      if (!row) byLink.set(url, (row = { url, line, title: '', names: [], notes: [], lists: [] }));
      if (!row.lists.includes(index)) row.lists.push(index);
      const name = title.trim();
      if (name && !row.title) row.title = name;
      else if (name && name !== row.title && !row.names.includes(name)) row.names.push(name);
      const reason = note.replaceAll('\r\n', '\n');
      if (reason.trim() && !row.notes.includes(reason)) row.notes.push(reason);
    }
  });
  const rows = [...byLink.values()].map(({ notes, ...row }) => {
    let [note = '', ...others] = notes;
    const unkept = [];
    for (const other of others) {
      const both = `${note}\n\n${other}`;
      if ([...both].length > LIST_LIMITS.note) unkept.push(other);
      else note = both;
    }
    return { ...row, note, unkept };
  });
  return { rows, bare };
}
