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
  field('extension').value = initial.extension || '';
  field('local').checked = initial.local === true;
  field('date').value = initial.date || 'modified';
  return {
    el,
    read() {
      const filters = dateRange(field('from').value, field('through').value);
      if (filters.from || filters.before) filters.date = field('date').value;
      const ext = field('extension').value.trim();
      if (ext && !/^\.?[a-z0-9][a-z0-9_+-]{0,15}$/i.test(ext))
        throw new Error('Use one file extension, such as wav.');
      if (ext) filters.type = ext;
      if (field('local').checked) filters.local_only = true;
      return filters;
    },
    values() {
      return {
        extension: field('extension').value.trim(),
        local: field('local').checked,
        date: field('date').value,
        from: field('from').value,
        through: field('through').value
      };
    }
  };
}

// Shared by Find, Files and the standalone desk. Keep only the applied form
// values, in memory. Never spread a navigation payload into a search request.
export function fileFilterButton(onApply) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'modern-btn modern-btn-secondary modern-btn-sm file-filter-button';
  button.setAttribute('aria-haspopup', 'dialog');
  let values, filters;
  function set(initial = {}) {
    const fields = fileFilters(initial);
    filters = fields.read();
    values = fields.values();
    const active = [values.extension, values.local, values.from || values.through].filter(
      Boolean
    ).length;
    button.textContent = active ? `File filters (${active})` : 'File filters';
    button.title =
      [
        values.extension,
        values.local && 'Ori index only',
        values.from && `From ${values.from}`,
        values.through && `Through ${values.through}`
      ]
        .filter(Boolean)
        .join(' · ') || 'Filter searchable folders';
  }
  set();
  button.onclick = () => {
    const dialog = document.createElement('dialog');
    dialog.className = 'search-palette-dialog file-agent-review file-filter-dialog';
    dialog.setAttribute('aria-label', 'File filters');
    dialog.innerHTML = `<form autocomplete="off"><h2>File filters</h2><p>Only files in searchable folders are filtered. Other results stay visible.</p><div data-fields></div><p role="alert"></p><div class="actions"><button class="modern-btn modern-btn-primary" type="submit">Apply filters</button><button type="button" data-reset>Clear filters</button><button type="button" data-cancel>Cancel</button></div></form>`;
    const fields = fileFilters(values);
    dialog.querySelector('[data-fields]').append(fields.el);
    const apply = next => {
      try {
        set(next);
      } catch (e) {
        dialog.querySelector('[role=alert]').textContent = e.message;
        return;
      }
      dialog.close();
      onApply();
    };
    dialog.querySelector('form').onsubmit = e => {
      e.preventDefault();
      apply(fields.values());
    };
    dialog.querySelector('[data-reset]').onclick = () => apply({});
    dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  };
  return {
    button,
    set,
    read: () => filters,
    serialize: () => (Object.keys(filters).length ? JSON.stringify(values) : '')
  };
}
