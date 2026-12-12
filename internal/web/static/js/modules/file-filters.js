// Calendar boundaries belong to the browser's local time zone, including DST.
function calendarDay(day) {
  return [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, '0'),
    String(day.getDate()).padStart(2, '0')
  ].join('-');
}

export function fileQuestion(text, now = new Date()) {
  const line = String(text || '').trim();
  const filing =
    /^where (?:did|has) ori (?:move|file|put|send|moved|filed)\s+(?:my\s+)?(.+?)\??$/i.exec(line);
  if (filing) return { term: filing[1].replace(/^screenshots$/i, 'screenshot'), history: true };
  // Content lookups belong to Documents' separate consent flow.
  if (
    /\b(containing|contents?|mentions?|inside documents)\b/i.test(line) &&
    !line.startsWith('/find ')
  )
    return null;
  const match = /^(\/find|find(?:\s+me)?|where (?:is|are))\s+(.+?)\??$/i.exec(line);
  if (
    !match ||
    (match[1] !== '/find' &&
      !/\b(files?|vocals?|recordings?|screenshots?|downloads?|pdfs?)\b|\.\w{1,8}$/i.test(match[2]))
  )
    return null;
  const result = {
    term: match[2].replace(/^(?:my |the )?(?:files? (?:called |named )?)?/i, '').trim()
  };
  const week = /\blast week(?:['’]s)?\b/i;
  if (week.test(result.term)) {
    const start = new Date(now);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - 7);
    result.from = calendarDay(start);
    start.setDate(start.getDate() + 6);
    result.through = calendarDay(start);
    result.term = result.term.replace(week, '').trim();
  }
  return result;
}

export function dateRange(from, through) {
  const range = {};
  if (from) range.from = new Date(`${from}T00:00:00`).toISOString();
  if (through) {
    const end = new Date(`${through}T00:00:00`);
    end.setDate(end.getDate() + 1);
    range.before = end.toISOString();
  }
  if (from && through && from > through)
    throw new Error('Choose an end date on or after the start date.');
  return range;
}

export function fileFilters(initial = {}) {
  const el = document.createElement('div');
  el.className = 'file-filter-fields';
  el.innerHTML = `<label>File extension<input name="extension" maxlength="16" placeholder="e.g. wav" autocomplete="off"></label>
    <label>Date means<select name="date"><option value="modified">Modified</option><option value="first_seen">First seen by Ori</option><option value="downloaded">Downloaded</option></select></label>
    <label>From<input type="date" name="from"></label><label>Through<input type="date" name="through"></label>
    <label class="file-filter-local"><input type="checkbox" name="local"> Ori index only</label>`;
  const field = name => el.querySelector(`[name="${name}"]`);
  field('from').value = initial.from || '';
  field('through').value = initial.through || '';
  return {
    el,
    read() {
      const filters = dateRange(field('from').value, field('through').value);
      if (filters.from || filters.before) filters.date = field('date').value;
      const ext = field('extension').value.trim();
      if (ext) filters.type = ext;
      if (field('local').checked) filters.local_only = true;
      return filters;
    }
  };
}
