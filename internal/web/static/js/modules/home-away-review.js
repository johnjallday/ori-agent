const folders = {
  documents: ['Documents', 'Categories, related documents and explicit dates from approved text'],
  downloads: ['Downloads', 'Arrivals, possible copies and versions'],
  desktop: ['Desktop', 'Working files, exports and screenshot groups']
};

function node(tag, text) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
}

function button(text, action, primary = false) {
  const b = node('button', text);
  b.type = 'button';
  b.className = `modern-btn modern-btn-${primary ? 'primary' : 'quiet'} modern-btn-sm`;
  b.onclick = action;
  return b;
}

function choice(parent, text) {
  const label = node('label');
  const input = node('input');
  input.type = 'checkbox';
  label.append(input, text);
  parent.append(label);
  return input;
}

function describe(f) {
  return `${folders[f.key][0]} · ${f.manager} · ${f.contents ? 'Local text + metadata' : 'Metadata only'}`;
}

async function post(body) {
  const res = await fetch('/api/heading-out/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

const depth = {
  readable: 'Read locally',
  partial: 'Partial local read',
  metadata: 'Metadata only',
  unsupported: 'Metadata only · unsupported format',
  unreadable: 'Metadata only · text unavailable'
};
const rooms = { documents: 'Library', downloads: 'Mailroom', desktop: 'Workbench' };

function evidence(key, d) {
  const item = node('li');
  if (!d.path) {
    item.textContent = 'Skipped · file changed or unavailable.';
    return item;
  }
  item.append(
    node('bdi', d.path),
    node('span', `${depth[d.status]}${d.reused ? ' · reused' : ''}`)
  );
  const date = new Date(d.arrival || d.modified).toLocaleString();
  item.append(node('span', `${d.arrival ? 'Downloaded' : 'Modified'} ${date}`));
  if (d.category) item.append(node('span', `Possible category: ${d.category}`));
  if (d.edition) item.append(node('span', d.edition));
  for (const date of d.dates || []) item.append(node('strong', date));
  if (d.related) {
    const label =
      key === 'downloads'
        ? 'Possible copy or version'
        : key === 'documents'
          ? 'Related name'
          : /^screen ?shot /i.test(d.path.split('/').pop())
            ? 'Screenshot group'
            : 'Working group or export';
    item.append(node('span', `${label}: ${d.related}`));
  }
  return item;
}

export function awayPanel(host) {
  let generation = 0;
  let timer;
  let today;
  async function summary(trigger) {
    today = trigger;
    trigger.hidden = true;
    const run = generation;
    try {
      const view = await post({ action: 'summary' });
      if (generation === run) trigger.hidden = !view.state;
    } catch {
      /* An unavailable local check offers no shortcut. */
    }
  }
  function close() {
    generation++;
    clearTimeout(timer);
    host.replaceChildren();
  }
  async function request(action = 'view', revision, selected, offsets) {
    clearTimeout(timer);
    const run = ++generation;
    host.replaceChildren(node('p', 'Checking Away Mode…'));
    try {
      const view = await post({ action, revision, selected, offsets });
      if (run !== generation) return;
      if (today) today.hidden = !view.state;
      if (view.state || action === 'records') report(view, action === 'records');
      else configure(view);
      if (view.saved)
        host.append(
          button('Forget Away records', () => {
            close();
            const forget = button(
              'Forget all records',
              () => request('forget', view.revision),
              true
            );
            host.replaceChildren(
              node(
                'p',
                'End this review and remove all local Away findings and progress? Your files stay where they are.'
              ),
              forget,
              button('Cancel', () => request())
            );
            forget.focus();
          })
        );
    } catch (error) {
      if (run !== generation) return;
      host.replaceChildren(
        node('strong', 'Away Mode'),
        node(
          'p',
          error.message === '409'
            ? 'The review changed. Check your choices again.'
            : 'Away Mode is unavailable. Check local access on this Mac.'
        ),
        button('Check again', () => request())
      );
    }
  }
  function configure(view) {
    host.replaceChildren(
      node('strong', 'Away Mode'),
      node(
        'p',
        'One read-only review when this Mac is quiet. Choose folders and their subfolders. No cloud processing or file changes.'
      )
    );
    const selected = new Map();
    const activate = button(
      'Activate Away Mode',
      () => confirmScope(view, [...selected.values()]),
      true
    );
    activate.disabled = true;
    for (const folder of view.folders) {
      const { key, manager, problem, exclusions } = folder;
      const [name, purpose] = folders[key];
      const row = node('fieldset');
      host.append(row);
      if (problem) {
        row.append(node('strong', name), node('small', problem));
        continue;
      }
      const select = choice(row, `${name} · ${manager}`);
      row.append(node('small', purpose + (exclusions ? ` · ${exclusions} excluded` : '')));
      const read = choice(row, 'Read contents locally');
      read.setAttribute('aria-label', `Read contents locally for ${name}`);
      read.disabled = true;
      select.onchange = read.onchange = () => {
        read.disabled = !select.checked;
        if (select.checked) selected.set(key, { ...folder, contents: read.checked });
        else {
          read.checked = false;
          selected.delete(key);
        }
        activate.disabled = !selected.size;
      };
    }
    host.append(activate);
    if (view.saved)
      host.append(button('Inspect saved records', () => request('records', view.revision)));
  }
  function confirmScope(view, selected) {
    const start = button(
      'Confirm this review',
      () =>
        request(
          'activate',
          view.revision,
          selected.map(({ key, proof, contents }) => ({ key, proof, contents }))
        ),
      true
    );
    host.replaceChildren(
      node('strong', 'Just this time'),
      ...selected.map(f => node('p', describe(f))),
      node(
        'p',
        'Includes subfolders, except protected and excluded items. Ori saves local findings and progress until you forget them. Activity on this Mac pauses the review.'
      ),
      start,
      button('Cancel', () => configure(view))
    );
    start.focus();
  }
  function report(view, records) {
    const message = node('p', records ? 'Current files only. No text is read again.' : view.reason);
    message.setAttribute('aria-live', 'polite');
    const run = generation;
    const watch = async () => {
      try {
        const status = await post({ action: 'summary' });
        if (generation !== run) return;
        if (!['waiting', 'running'].includes(status.state)) return request();
        message.textContent = status.reason;
        timer = setTimeout(watch, 3000);
      } catch {
        if (generation === run) message.textContent = 'Couldn’t refresh. Check again.';
      }
    };
    if (['waiting', 'running'].includes(view.state)) timer = setTimeout(watch, 3000);
    host.replaceChildren(
      node('strong', records ? 'Saved Away records' : 'While you were away'),
      message,
      ...(view.state === 'paused'
        ? [button('Resume', () => request('resume', view.revision), true)]
        : []),
      ...view.folders.map(f => {
        const row = node('fieldset');
        const title = `${folders[f.key][0]} · ${f.manager}`;
        row.append(
          node(
            'strong',
            f.problem ? `${folders[f.key][0]} · ${f.problem}` : records ? title : describe(f)
          )
        );
        const p = f.progress;
        if (p) {
          row.append(
            node(
              'p',
              `${p.total - p.remaining} of ${p.total} checked · ${p.reused} reused · ${p.remaining} remaining`
            )
          );
          if (p.incomplete)
            row.append(node('p', `${p.incomplete} partial, skipped or failed during review.`));
          if (p.unavailable)
            row.append(node('p', `${p.unavailable} offline items skipped before review.`));
          if (p.stale) row.append(node('p', `${p.stale} no longer available on this page.`));
          if (p.warning) row.append(node('p', p.warning));
        } else if (!f.problem && !records) row.append(node('p', 'Not yet listed'));
        if (f.findings?.length) {
          const list = node('ul');
          list.append(...f.findings.map(d => evidence(f.key, d)));
          row.append(list);
        } else if (records && !f.problem) row.append(node('p', 'No saved records.'));
        const page = offset =>
          request(records ? 'records' : 'view', view.revision, undefined, { [f.key]: offset });
        if (f.offset) row.append(button('Previous files', () => page(f.offset - 8)));
        if (f.next) row.append(button('More files', () => page(f.next)));
        if (!f.problem && /^[a-z0-9][a-z0-9-]{0,79}$/.test(f.slug || '')) {
          const link = node('a', `Investigate in ${rooms[f.key]} →`);
          link.href = `/workspaces/${encodeURIComponent(f.slug)}?mode=details`;
          row.append(link);
        }
        return row;
      }),
      button(records ? 'Back' : 'Refresh', () => request()),
      ...(records
        ? []
        : [
            button(view.state === 'complete' ? 'Dismiss' : 'End review and dismiss', () =>
              request('dismiss', view.revision)
            )
          ])
    );
  }
  return { open: () => request(), close, summary };
}
