// The Songs dialog's headings (home-songs-group). The server builds the
// headings from the whole filtered list and counts them; one answer carries
// one heading's songs. This module keeps what the page has loaded of each open
// heading and tells a stale answer from a current one. It reads nothing and
// changes nothing on its own.

// The groupings "Group by" offers, by the value the server takes.
export const GROUPINGS = Object.freeze({ year: 'Year', folder: 'Folder' });

// The grouping by the Home's tags field (home-songs-style). It is offered,
// under the field's declared name, only on a Home whose words declare one. A
// song sits under each of its tags.
export const TAGS_GROUPING = 'tags';

// What the last heading holds, by grouping: the songs with no value to group by.
const NONE_LABELS = { year: 'No save date', folder: 'Not in a folder' };

/**
 * The words a heading shows. `none` names the last heading of a grouping whose
 * words come from the Home (the tags' "No tags").
 */
export function headingLabel(by, heading, none = '') {
  if (heading?.id === 'none') return none || NONE_LABELS[by] || 'Other';
  return String(heading?.label || heading?.id || '');
}

/**
 * The linked folder a folder heading names when another heading shares its
 * name, as Files tells two such folders apart; '' otherwise.
 */
export function headingPlace(heading) {
  return heading?.shared_name && typeof heading.folder_label === 'string'
    ? heading.folder_label
    : '';
}

/**
 * The browser's own time zone, which is the one each row's "Last saved"
 * date is shown in, so a song sits under the year its row shows. '' when the
 * browser does not say: the server then reads years in UTC.
 */
export function viewerTimeZone(intl = globalThis.Intl) {
  try {
    const zone = intl?.DateTimeFormat?.().resolvedOptions?.().timeZone;
    return typeof zone === 'string' && zone.length <= 96 ? zone : '';
  } catch (_) {
    return '';
  }
}

/**
 * The grouping a search asks for: none while the search box has text (the
 * list is flat and Enter opens its first row), else the chosen one. The tags
 * grouping counts only when the Home declares tags (`tags`), so a choice
 * remembered from before opens on None.
 */
export function activeGrouping(query, { tags = false } = {}) {
  const by = String(query?.group || '');
  if (!Object.hasOwn(GROUPINGS, by) && !(tags && by === TAGS_GROUPING)) return '';
  return String(query?.text || '').trim() ? '' : by;
}

const HEADING_ID = /^[A-Za-z0-9_-]{1,160}$/;

function headingsOf(groups) {
  return (Array.isArray(groups) ? groups : []).filter(
    group =>
      group &&
      typeof group.id === 'string' &&
      HEADING_ID.test(group.id) &&
      Number.isInteger(group.count)
  );
}

/**
 * One grouped list as loaded: the headings and counts of one answer's
 * revision, and the rows, next cursor and page count of each open heading.
 */
export class GroupedList {
  constructor(by, page) {
    this.by = by;
    this.revision = page?.revision;
    this.total = Number.isInteger(page?.total) ? page.total : 0;
    this.headings = headingsOf(page?.groups);
    this.open = new Map();
    // Headings whose read is on its way, so a second press waits for it.
    this.loading = new Set();
    if (page?.heading && this.has(page.heading)) this.set(page.heading, page, false);
  }

  has(id) {
    return this.headings.some(heading => heading.id === id);
  }

  isOpen(id) {
    return this.open.has(id);
  }

  // The loaded rows of the open headings, in heading order: what "Select
  // loaded projects" selects and what Enter's first row is.
  // A song under two open tag headings (home-songs-style) is one song here,
  // so selection, counts and "More" count it once.
  rows() {
    const seen = new Set();
    return this.headings
      .flatMap(heading => this.open.get(heading.id)?.rows || [])
      .filter(row => {
        if (!row || seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      });
  }

  // Whether some song of the list is not loaded: a closed heading or a
  // heading with more pages.
  hasMore() {
    return this.rows().length < this.total;
  }

  /**
   * Take one answer for heading id (a first page, or the next one when
   * `more`). False when it belongs to another grouping, another revision of
   * the library or another heading: the list changed and must be read again.
   */
  take(id, page, more = false) {
    if (!page || page.group !== this.by || page.revision !== this.revision || page.heading !== id)
      return false;
    if (!this.has(id) || (more && !this.open.has(id))) return false;
    this.set(id, page, more);
    return true;
  }

  set(id, page, more) {
    const rows = Array.isArray(page.rows) ? page.rows : [];
    const section = more ? this.open.get(id) : { rows: [], cursor: '', pages: 0 };
    section.rows = [...section.rows, ...rows];
    section.cursor = typeof page.next_cursor === 'string' ? page.next_cursor : '';
    section.pages += 1;
    this.open.set(id, section);
  }

  close(id) {
    this.open.delete(id);
  }

  cursor(id) {
    return this.open.get(id)?.cursor || '';
  }

  // The open headings and how many pages each has loaded, for a re-read that
  // keeps them (after a bulk edit, or when the list changed).
  openIntent() {
    return this.headings
      .filter(heading => this.open.has(heading.id))
      .map(heading => ({ id: heading.id, pages: this.open.get(heading.id).pages }));
  }
}
