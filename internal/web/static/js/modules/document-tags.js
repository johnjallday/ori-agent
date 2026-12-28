import { browseTags } from './document-tag-browser.js';
import { renderReview } from './document-tag-review.js';
import { node, button } from './away-file.js';

const changes =
  typeof window !== 'undefined' && window.BroadcastChannel
    ? new window.BroadcastChannel('ori-document-tags')
    : null;
export function watchTags(refresh, signal) {
  document.addEventListener('document-tags-changed', refresh, { signal });
  changes?.addEventListener('message', refresh, { signal });
}

export function notifyTags() {
  document.dispatchEvent(new Event('document-tags-changed'));
  changes?.postMessage('changed');
}

export async function tagsRequest(id, action, fields = {}, signal) {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(id)}/document-tags`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, action }),
    signal
  });
  if (!res.ok)
    throw Error(
      res.status === 403
        ? 'Check access to Documents and its current manager.'
        : 'The files or review may have changed. Check your choices again.'
    );
  const data = await res.json();
  if (['apply', 'undo', 'names', 'text', 'ai', 'change'].includes(action)) {
    notifyTags();
  }
  return data;
}

export function line(...children) {
  const row = node('div');
  row.className = 'doc-tags-line';
  row.append(...children);
  return row;
}

export function check(text, checked = false) {
  const label = node('label');
  const box = node('input');
  box.type = 'checkbox';
  box.checked = checked;
  label.append(box, text);
  return label;
}

export function tagIntroduction(id, manager) {
  const section = node('section');
  section.className = 'doc-tags-intro';
  const example = node('div');
  example.className = 'doc-tags-example';
  example.setAttribute('aria-label', 'Example of files connected by a tag');
  for (const [name, folder] of [
    ['Receipt.pdf', 'Filed'],
    ['Synth manual.pdf', 'Studio']
  ]) {
    const sheet = node('div');
    sheet.append(node('small', folder), node('strong', name));
    example.append(sheet);
  }
  example.append(node('span', '# Music production'));
  section.append(
    node('small', `${manager} · Private tags`),
    node('h3', 'Find related files across folders'),
    node(
      'p',
      'A receipt and a manual can share a tag even when you keep them in different places. Originals and Finder tags stay as they are.'
    ),
    example,
    line(
      button('Explore tags', () => openTags(id), true),
      button('Review tags', () => openTags(id, { review: true }))
    )
  );
  return section;
}

export function openTags(id, options = {}) {
  const dialog = node('dialog');
  dialog.className = 'doc-tags';
  dialog.setAttribute('aria-label', 'Documents tags');
  const close = () => dialog.close();
  const body = node('section');
  const head = node('header');
  head.append(node('strong', 'Documents · Private tags'), button('Close', close));
  dialog.append(head, body);
  document.body.append(dialog);
  const controller = new AbortController();
  let seq = 0;
  let declined = false;
  dialog.onclose = () => {
    controller.abort();
    dialog.remove();
  };
  dialog.showModal();
  function page(title, ...children) {
    const heading = node('h2', title);
    heading.tabIndex = -1;
    body.replaceChildren(heading, ...children);
    dialog.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
  async function request(action, fields, done) {
    const current = ++seq;
    const status = node('p', 'Checking Documents…');
    status.setAttribute('role', 'status');
    body.replaceChildren(status);
    try {
      const result = await tagsRequest(id, action, fields, controller.signal);
      if (dialog.open && current === seq) done(result);
    } catch (error) {
      if (dialog.open && current === seq)
        page('Review unavailable', node('p', error.message), button('Reload review', review));
    }
  }
  const review = () => request('review', {}, show);
  const invalidate = () => {
    if (!dialog.open) return;
    seq++;
    page('Check the latest review', button('Reload review', review, true));
  };
  changes?.addEventListener('message', invalidate, { signal: controller.signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) invalidate();
    },
    { signal: controller.signal }
  );
  const decline = () => {
    declined = true;
    review();
  };
  async function saveRule(names) {
    const current = seq;
    const [{ collectionRequest }, { openDocumentsLibrary }] = await Promise.all([
      import('./tag-collections.js'),
      import('./documents-library.js')
    ]);
    const view = await collectionRequest(id);
    if (!dialog.open || current !== seq) return;
    const key = name => name.normalize('NFC').toLowerCase();
    const available = new Map(view.files.flatMap(f => f.tags.map(t => [key(t), t])));
    const tags = names.map(t => available.get(key(t)));
    if (tags.some(t => !t)) throw Error('Check the selected tags.');
    close();
    openDocumentsLibrary({ workspaceId: id }, null, {
      quickManager: { name: view.manager },
      tagRule: { view, tags }
    });
  }
  const browse = tag =>
    request('browse', { paths: options.paths, reference: options.reference }, view =>
      browseTags(view, { page, line, check, review, close, saveRule }, tag)
    );
  const choose = () => request('options', {}, scope);
  function show(view) {
    const c = view.coverage;
    const stats = node(
      'p',
      c.scanned
        ? `${c.names} filenames · ${c.text ? `${c.read} read locally · ${c.partial} partial · ${c.unreadable} unreadable` : 'No text read'} · ${c.skipped} skipped · ${view.unavailable} unavailable`
        : 'No scan yet. Start with filenames or edit tags in Files.'
    );
    if (c.limited) stats.append(' Partial scan · up to 1,000 files per selection.');
    const more = line(
      button('Choose files', choose),
      button('Find by tag', () => browse())
    );
    if (c.names) {
      const assist = kind =>
        request('offer-' + kind, { revision: view.revision }, offer => {
          const ai = kind === 'ai';
          const preview = offer.preview;
          if (ai && !preview) {
            page(
              'AI assistance unavailable',
              node(
                'p',
                'This manager has no compatible provider configured. You can keep reviewing on this Mac.'
              ),
              button('Continue locally', review, true)
            );
            return;
          }
          const evidence = node(
            'pre',
            ai ? preview.system + '\n\n' + preview.payload : offer.selected.join('\n')
          );
          const confirm = button(
            ai ? 'Send once' : 'Read text once',
            () => {
              if (ai) declined = false;
              request(kind, { revision: offer.revision, approval: offer.approval }, show);
            },
            true
          );
          page(
            ai ? `Send to ${preview.provider} · ${preview.model}?` : 'Read text on this Mac?',
            node(
              'p',
              ai
                ? 'Only the instructions and evidence below will be sent. The response can suggest tags. You choose what to save.'
                : 'Read these originals once, up to 8 MiB each, including local OCR where available. Ori keeps matched words and reasons privately. No index or provider request.'
            ),
            node(
              'small',
              (offer.limited || preview?.limited ? 'Limited selection · ' : '') +
                `${offer.selected.length} files`
            ),
            evidence,
            line(confirm, button(ai ? 'Decline AI' : 'Cancel read', ai ? decline : review))
          );
        });
      more.prepend(
        view.can_read
          ? button('Review local text', () => assist('text'))
          : node('small', 'Text review needs permission to read Documents.'),
        button('Preview AI request', () => assist('ai')),
        declined ? node('small', 'Continuing locally · AI declined') : button('No AI', decline)
      );
    }
    renderReview(view, { page, request, show, close, line, check }, stats, more);
  }
  function scope(view) {
    const choices = node('fieldset');
    choices.append(node('legend', 'Top-level names'));
    const rows = (view.options || []).map(option => {
      const label = check(option.name);
      const box = label.firstChild;
      label.append(node('small', option.folder ? 'Folder' : 'Loose file'));
      choices.append(label);
      return { ...option, box };
    });
    const nested = check('Include subfolders');
    const exclude = node('textarea');
    exclude.className = 'form-control';
    exclude.placeholder = 'Filed/Private';
    exclude.rows = 2;
    const exclusions = node('label', 'Exclude locations · one path per line from Documents');
    exclusions.className = 'doc-tags-input';
    exclusions.append(exclude);
    const count = node('p');
    count.setAttribute('role', 'status');
    const next = button(
      'Check selection',
      () => {
        const selected = rows.filter(row => row.box.checked);
        const omit = exclude.value
          .split('\n')
          .map(s => s.trim())
          .filter(Boolean);
        const subfolders = nested.firstChild.checked;
        const selection = { tokens: selected.map(row => row.token), subfolders, exclude: omit };
        const summary = node('ul');
        for (const row of selected)
          summary.append(
            node(
              'li',
              row.name +
                (row.folder
                  ? subfolders
                    ? ' · including subfolders'
                    : ' · direct files only'
                  : '')
            )
          );
        if (omit.length) summary.append(node('li', `Excluded — ${omit.join(', ')}`));
        page(
          'Use filenames only?',
          summary,
          node(
            'p',
            'I’ll check names in this selection on your Mac. No text, AI, indexing or changes to originals. You can review every suggestion before saving.'
          ),
          line(
            button(
              'Review filenames',
              () => request('names', { selection, revision: view.revision }, show),
              true
            ),
            button('Edit selection', draw),
            button('Not now', close)
          )
        );
      },
      true
    );
    function update() {
      const selected = rows.filter(r => r.box.checked);
      nested.firstChild.disabled = !selected.some(r => r.folder);
      if (nested.firstChild.disabled) nested.firstChild.checked = false;
      count.textContent = `${selected.length} selected · ${nested.firstChild.checked ? 'Subfolders included' : 'Subfolders excluded'}`;
      next.disabled = !selected.length;
    }
    function draw() {
      page(
        'Where should I look?',
        node('p', 'Pick folders and loose files. Only top-level names are shown so far.'),
        choices,
        nested,
        exclusions,
        count,
        line(next, button('Not now', close))
      );
      if (view.limited)
        choices.after(
          node(
            'small',
            'Partial listing · up to 500 top-level entries. Some names are unavailable.'
          )
        );
      if (!rows.length) choices.append(node('p', 'No eligible files or folders here.'));
    }
    choices.onchange = nested.onchange = update;
    update();
    draw();
  }
  if (options.browse) browse(options.tag);
  else if (options.review) review();
  else choose();
  return dialog;
}
