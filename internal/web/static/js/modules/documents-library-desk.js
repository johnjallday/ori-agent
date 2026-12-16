import { request, scopeNames } from './file-search-api.js';

export function passageLabel(p) {
  return [
    p.page ? `Page ${p.page}` : '',
    `Passage ${p.passage}`,
    p.ocr ? 'OCR · check the scan' : ''
  ]
    .filter(Boolean)
    .join(' · ');
}
export function libraryScope(folder, doc) {
  return { source: folder.id, epoch: folder.epoch, document: doc.id, version: doc.version };
}
export function libraryDesk(ui) {
  const { body, node, button, load, run, page, id, input, status, notify, show } = ui;
  const overview = ui.dialog.querySelector('[data-overview]');
  const link =
    ui.manager.linkedFolder || page.workspace?.shared_data?.anchor_directory_reference_id;
  const files = node('a', 'Manage folders in Files');
  files.href = '/?view=tree';
  const version = (parent, doc) => {
    const details = node('details', '');
    details.append(
      node('summary', 'Source version · ' + doc.version.slice(0, 12)),
      node('small', 'SHA-256 ' + doc.version)
    );
    parent.append(details);
  };
  function answer(a) {
    const article = node('article', '');
    article.append(node('strong', a.question), node('small', a.path + ' · ' + a.provider));
    article.append(
      node(
        'p',
        a.stale
          ? 'Out of date. The source changed or is unavailable.'
          : a.text || 'Insufficient evidence in the selected passages.'
      )
    );
    for (const p of a.citations || [])
      article.append(node('blockquote', p.text), node('small', passageLabel(p)));
    version(article, a);
    body.append(article);
  }
  function ask(folders, selected, passage) {
    show('desk', 'Ask your librarian');
    const select = node('select', '');
    select.setAttribute('aria-label', 'Source version');
    const options = [];
    const names = scopeNames(folders);
    select.append(new Option('Choose a copy…', ''));
    for (const f of folders)
      for (const d of f.documents || []) {
        if (!['readable', 'partial'].includes(d.status)) continue;
        options.push([f, d]);
        select.append(
          new Option(`${names.get(f.id)} / ${d.path} · ${d.version.slice(0, 8)}`, d.id)
        );
      }
    if (!options.length) {
      body.append(
        node('p', 'Index a readable document locally before asking a question.'),
        button('Folder access', access)
      );
      return;
    }
    if (selected) select.value = selected;
    const question = node('textarea', '');
    question.setAttribute('aria-label', 'Question');
    question.placeholder = 'What would you like to know?';
    question.maxLength = 400;
    function preview(summary) {
      if (!select.value) {
        status.textContent = 'Which copy should I use?';
        select.focus();
        return;
      }
      const [folder, doc] = options[select.selectedIndex - 1];
      const q = summary ? 'Summarize the supplied passages.' : question.value.trim();
      if (!q) {
        question.focus();
        return;
      }
      const params = {
        ...libraryScope(folder, doc),
        question: q,
        passage: selected === doc.id ? passage : undefined
      };
      run(
        'desk',
        'Review AI analysis',
        () => load('preview', params),
        ({ preview: p }) => {
          body.append(
            node('strong', p.provider + ' · ' + p.model),
            node(
              'p',
              `One request with the question and passages below from ${doc.path}. Your provider may retain this text. Ori saves the answer locally until access is removed.`
            )
          );
          if (p.limited)
            body.append(
              node('p', 'Only some passages are included. The answer may be incomplete.')
            );
          version(body, doc);
          body.append(
            node('pre', p.system + '\n' + p.payload),
            button('Send once', () =>
              run(
                'desk',
                'Answer',
                () => load('answer', { ...params, token: p.token }),
                result => answer(result.answers[0])
              )
            ),
            button('Decline', desk)
          );
        }
      );
    }
    body.append(
      node('p', 'Which copy should I use? Review the text and provider before anything is sent.'),
      select,
      question,
      button('Preview question', () => preview(false)),
      button('Preview summary', () => preview(true))
    );
    select.focus();
  }
  function coverage(f) {
    const docs = f.documents || [];
    if (f.state === 'unavailable') return 'Folder unavailable';
    if (!f.epoch) return 'Filenames only';
    if (f.indexing) return 'Local indexing in progress';
    if (!f.checked) return 'No completed check';
    const complete = docs.filter(d => d.status === 'readable').length;
    return `Last check · ${complete} of ${docs.length} readable${f.partial || complete < docs.length ? ' · incomplete' : ''} · ${new Date(f.checked * 1000).toLocaleString()}`;
  }
  function reviewNames() {
    run(
      'desk',
      'Filename access',
      () => request('review-link', { workspace: id, link }),
      review => {
        const target = review.matches.find(m => m.id === id && m.link === link);
        if (!target) throw Error('Check the linked Documents folder in Files.');
        body.append(
          node(
            'p',
            `Allow Files to index names and metadata in ${review.label} and its subfolders on this Mac? This leaves content search off.`
          )
        );
        if (target.verify)
          body.append(
            node('p', 'This also verifies the current folder as the one linked to this workspace.')
          );
        body.append(
          button('Allow filenames', () =>
            run(
              'desk',
              'Folder access',
              async () => {
                await request('connect', {
                  intent: review.id,
                  workspace: id,
                  link,
                  verify_current_link: !!target.verify
                });
                notify();
                return load('state');
              },
              folders
            )
          ),
          button('Cancel', desk)
        );
      }
    );
  }
  function folders(result) {
    const list = result.folders || [];
    const names = scopeNames(list);
    if (link && !list.some(f => f.workspace?.id === id && f.workspace.link === link))
      body.append(button('Review Documents filename access', reviewNames));
    body.append(
      files,
      node(
        'p',
        'Local indexing reads PDF, DOCX, text, CSV, Markdown, PNG and JPEG files on this Mac. PDF pages without usable text use local Korean and English OCR when available. Images and older Macs may use English OCR. Search text stays here. AI and Filing require separate approval.'
      )
    );
    body.append(
      node(
        'small',
        'Checks cover up to 256 files per folder, 8 MiB per file and 64 pages per PDF (up to 8 with OCR). Use Apply and check again to update an existing index. Partial or unreadable items may miss matches.'
      )
    );
    for (const f of list) {
      const row = node('details', '');
      row.append(node('summary', names.get(f.id) + ' · ' + coverage(f)));
      const exclude = node('textarea', '');
      exclude.setAttribute('aria-label', 'Excluded subfolders in ' + names.get(f.id));
      exclude.placeholder = 'Private\nProjects/Archive';
      exclude.value = (f.exclude || []).join('\n');
      const action = op =>
        run(
          'desk',
          op === 'index' ? 'Checking documents…' : 'Removing access…',
          async () => {
            const state = await load(op, {
              source: f.id,
              epoch: f.epoch,
              generation: f.generation,
              exclude: exclude.value
                .split('\n')
                .map(p => p.trim())
                .filter(Boolean)
            });
            notify();
            return state;
          },
          folders
        );
      if (f.state !== 'unavailable' && !f.indexing)
        row.append(
          node(
            'p',
            'Exclude subfolders from content indexing, one relative path per line. Changing exclusions clears the previous index and answers.'
          ),
          exclude,
          button(f.epoch ? 'Apply and check again' : 'Approve local indexing', () =>
            action('index')
          )
        );
      if (f.epoch)
        row.append(
          button('Remove content access', () => action('revoke')),
          node(
            'p',
            'Removing access clears the local index and answers. Files keeps its separate filename permission.'
          )
        );
      for (const d of f.documents || [])
        row.append(
          node(
            'p',
            d.path +
              ' · ' +
              d.status +
              (d.missing_pages?.length ? ' · unreadable pages ' + d.missing_pages.join(', ') : '') +
              (d.unprocessed_pages ? ` · ${d.unprocessed_pages} pages unprocessed` : '')
          )
        );
      body.append(row);
    }
    if (!list.length) status.textContent = 'No filename grants. Review a folder first.';
  }
  function access() {
    run('desk', 'Folder access', () => load('state'), folders);
  }
  function desk() {
    show('desk');
    input.focus();
    body.append(
      button('Folder access', access),
      button('Ask or summarize', () =>
        run(
          'desk',
          'Choose a document',
          () => load('state'),
          result => ask(result.folders || [])
        )
      ),
      button('Saved answers', () =>
        run(
          'desk',
          'Saved answers',
          () => load('answers'),
          result => {
            if (!result.answers?.length) status.textContent = 'No saved answers.';
            for (const a of result.answers || []) answer(a);
          }
        )
      )
    );
  }
  function search() {
    const term = input.value.trim();
    if (!term) return;
    run(
      'desk',
      'Search results',
      () => Promise.all([load('search', { term }), request('query', { term, workspace_id: id })]),
      ([result, filenames]) => {
        update(result);
        const list = result.folders || [],
          names = scopeNames(list);
        const grants = list.filter(f => f.epoch);
        const shelf = result.folder_shelf;
        if (shelf) {
          const match = node('article', 'Folder collection');
          match.append(button(shelf.title, () => ui.collection(shelf.id)));
          body.append(match);
        }
        for (const hit of result.hits || []) {
          const d = hit.document,
            article = node('article', '');
          article.append(
            node('strong', names.get(hit.source) + ' / ' + d.path),
            node('small', passageLabel(hit)),
            node('blockquote', hit.text),
            button('Ask about this copy', () => ask(list, d.id, hit.passage))
          );
          version(article, d);
          body.append(article);
        }
        for (const hit of filenames.hits || []) {
          const f = list.find(f => f.id === hit.source);
          if (
            !f ||
            (f.epoch &&
              !f.documents?.some(d => d.path === [hit.parent, hit.name].filter(Boolean).join('/')))
          )
            continue;
          const row = node(
            'article',
            [names.get(hit.source), hit.parent, hit.name].filter(Boolean).join(' / ')
          );
          row.append(
            button('Reveal', async () => {
              try {
                await request('reveal', { id: hit.id, generation: hit.generation });
              } catch {
                if (row.isConnected) status.textContent = 'File unavailable. Search again.';
              }
            })
          );
          body.append(row);
        }
        const incomplete = grants.some(
          f => f.partial || f.indexing || f.documents?.some(d => d.status !== 'readable')
        );
        status.textContent = [
          !body.children.length ? 'No matches.' : '',
          !list.length
            ? 'Only collection names were searched. Filename and content search are off.'
            : !grants.length
              ? 'Only filenames were searched.'
              : incomplete
                ? 'Content coverage is incomplete.'
                : 'Searched locally.',
          result.more || filenames.next
            ? 'Showing the first matches. Try a more specific phrase.'
            : ''
        ]
          .filter(Boolean)
          .join(' ');
        body.append(button('Folder access', access));
      }
    );
  }
  function update(result) {
    const grants = (result.folders || []).filter(f => f.epoch);
    overview.textContent = grants.length
      ? grants
          .map(
            f =>
              f.label +
              ' · ' +
              coverage(f) +
              (f.changes?.length ? ' · ' + f.changes.length + ' changes on the notice board' : '')
          )
          .join(' / ')
      : 'Content search is off. Review folder access at the reading desk.';
  }
  return { desk, access, search, update };
}
