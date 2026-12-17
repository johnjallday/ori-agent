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

export function awayPanel(host) {
  let generation = 0;
  function close() {
    generation++;
    host.replaceChildren();
  }
  async function request(action = 'view', revision, selected) {
    const run = ++generation;
    host.replaceChildren(node('p', 'Checking Away Mode…'));
    try {
      const res = await fetch('/api/heading-out/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ action, revision, selected })
      });
      if (!res.ok) throw new Error(String(res.status));
      const view = await res.json();
      if (run !== generation) return;
      if (view.state) report(view);
      else configure(view);
      if (view.saved)
        host.append(
          button('Forget Away records', () => {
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
  function report(view) {
    host.replaceChildren(
      node('strong', 'While you were away'),
      node('p', view.reason),
      ...view.folders.map(f => {
        const row = node('fieldset');
        row.append(node('strong', f.problem ? `${folders[f.key][0]} · ${f.problem}` : describe(f)));
        const p = f.progress;
        if (p) {
          row.append(
            node(
              'p',
              `${p.total - p.remaining} of ${p.total} checked · ${p.reused} reused · ${p.remaining} remaining · ${p.incomplete} partial, skipped or failed`
            )
          );
          if (p.warning) row.append(node('p', p.warning));
        } else if (!f.problem) row.append(node('p', 'Not yet listed'));
        return row;
      }),
      ...(view.state === 'paused'
        ? [button('Resume', () => request('resume', view.revision), true)]
        : [button('Refresh', () => request())]),
      button('Dismiss', () => request('dismiss', view.revision))
    );
  }
  return { open: () => request(), close };
}
