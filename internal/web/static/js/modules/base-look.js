import { introductionOptions, projectGuideFlow } from './base-project-guide.js';
import { node, button } from './personal-vault.js';
import { reviewRows } from './base-groups.js';
import {
  chooseFolders,
  directCounts,
  folderOptions,
  folderSignals,
  showFolders,
  showHighlights
} from './base-look-overview.js';

export function lookCounts(result) {
  const counts = new Map();
  for (const row of result.labels) {
    if (['Unavailable', 'Skipped', 'Pending', 'Depth limit'].includes(row.status)) continue;
    counts.set(row.kind, (counts.get(row.kind) || 0) + 1);
  }
  return (
    [...counts]
      .map(([name, n]) => n + ' ' + name.toLowerCase() + (n === 1 ? '' : 's'))
      .join(' · ') || 'No inspected items'
  );
}

// Keep the room's stable ordinal on duplicate top-level labels and the
// full local ancestry when two projects have e.g. Docs / Roadmap.md.
// These display labels are never part of the manager's request.
export function lookLocations(labels, catalog, selected) {
  const roots = reviewRows(catalog).filter(row => selected.has(row.key));
  const locations = [];
  for (const [i, row] of labels.entries()) {
    const detail = roots[i]?.detail;
    const title = detail && detail !== row.kind ? row.title + ' (' + detail + ')' : row.title;
    const owner = row.parent ? locations[row.parent - 1] : null;
    const parent = owner?.trail || '';
    // This key stays local. File names cannot contain NUL.
    const key = owner ? owner.key + '\0' + row.title : roots[i].key;
    locations.push({ key, title, parent, trail: parent ? parent + ' › ' + title : title });
  }
  return locations;
}

function localTree(labels) {
  const tree = node('div', '', 'look-tree');
  const children = new Map();
  for (const [index, row] of labels.entries()) {
    const parent = row.parent || 0;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(index + 1);
  }
  function branch(id) {
    const row = labels[id - 1];
    const items = children.get(id);
    const block = node(items ? 'details' : 'div', '', 'look-item');
    const name = node(items ? 'summary' : 'div');
    const suffix = row.kind === 'File' && row.title.match(/\.([a-z0-9]{1,8})$/i)?.[1];
    const detail = [
      suffix ? suffix.toUpperCase() + ' file' : row.kind,
      row.marker,
      row.modified,
      row.status,
      items && items.length + ' listed'
    ];
    name.append(
      node('strong', row.location.title),
      node('small', detail.filter(Boolean).join(' · '))
    );
    block.append(name);
    if (items) {
      block.open = !row.parent || labels.length < 30;
      for (const child of items) block.append(branch(child));
    }
    return block;
  }
  for (const root of children.get(0) || []) tree.append(branch(root));
  return tree;
}

function disclosure(body, plan) {
  body.append(
    node(
      'p',
      'Send only the reviewed information below to ' + plan.provider + ' · ' + plan.model + '.'
    )
  );
  if (plan.codex_cli)
    body.append(
      node(
        'small',
        'Uses your Codex sign-in without tools. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout is 45 seconds. Replies up to 16 KiB.'
      )
    );
  const details = node('details', '', 'look-payload');
  details.append(
    node('summary', 'Exact request'),
    node('h3', 'Information to send'),
    node('pre', plan.payload),
    node('h3', 'Manager instructions'),
    node('pre', plan.instructions)
  );
  body.append(details);
}

// Map the model's 1-based citations back through the reviewed subset.
// No provider value ever becomes an item key, a command or a URL.
export function lookChoices(advice, plan, labels) {
  return advice.choices.map(choice => ({
    ...choice,
    titles: choice.evidence.map(id => labels[plan.positions[id - 1] - 1].location.trail)
  }));
}

// All review data belongs to this dialog. No guide draft, browser storage or
// conversation is used to resume a review after closing or changing Bases.
export function reviewBase({
  dialog,
  header,
  body,
  heading,
  footer,
  manager,
  linkedFolder,
  openSaved,
  savedGuide,
  saveGuide,
  active,
  leave,
  groups,
  draft,
  status,
  request
}) {
  let catalog;
  let pending;
  let exclusions = '';
  const selected = new Set();
  const removed = new Set();
  const current = () => active() && dialog.open;
  dialog.addEventListener('close', () => pending?.abort(), { once: true });

  function subject() {
    const rows = catalog?.labels.filter(row => selected.has(row.key)) || [];
    return rows.length === 1 ? rows[0].title : 'your Base';
  }
  // This line describes the current local selection. It is never executed
  // as a command, included in the model request or used to resolve a path.
  function initLine(phase) {
    const line = node('div', '', 'init-line');
    const target = node('code');
    target.append(node('b', '/init'), ' ', node('bdi', subject()));
    line.append(target, node('span', phase));
    body.prepend(line);
    return target.lastChild;
  }
  function screen(title, phase) {
    status('');
    header.replaceChildren(
      node('strong', manager + ' · Base manager'),
      button('Close', () => leave())
    );
    heading.textContent = title;
    body.replaceChildren(heading);
    if (phase) initLine(phase);
    footer.replaceChildren(button('Skip', () => leave()));
    footer.inert = Boolean(pending);
    body.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
  function progress(phase, done, now) {
    screen('Getting to know ' + subject(), phase);
    const lines = node('div', '', 'init-progress');
    for (const text of done) lines.append(node('p', text));
    lines.append(node('p', now));
    body.append(lines);
  }
  function primary(label, fn) {
    const b = button(label, fn);
    b.type = 'submit';
    footer.append(b);
    return b;
  }
  async function run(message, work, stoppable = false) {
    if (pending || !current()) return;
    const controller = new AbortController();
    pending = controller;
    body.inert = true;
    footer.inert = !stoppable;
    if (stoppable) {
      const stop = button('Stop', () => controller.abort());
      footer.replaceChildren(stop);
      stop.focus();
    }
    status(message);
    try {
      await work(controller.signal);
      if (current()) status('');
    } catch (error) {
      if (current() && !controller.signal.aborted)
        status(error.message || 'Couldn’t check your materials. Try again.', true);
    } finally {
      pending = null;
      body.inert = footer.inert = false;
      if (current()) heading.focus({ preventScroll: true });
    }
  }
  function choose() {
    screen('Review my Base');
    const target = initLine('Ready');
    if (linkedFolder) body.append(node('small', linkedFolder.message, 'look-safety'));
    body.append(
      node(
        'p',
        'I’ll explain what each project does, how they connect and where to start. First I’ll check names and dates up to three levels deep. I’ll ask before opening files or sending anything.'
      )
    );
    if (!catalog.labels.length) {
      body.append(node('p', 'Add a folder, file, link or note to get started.'));
      return;
    }
    const list = node('div', '', 'base-name-list');
    const count = node('small');
    const exclude = node('label', 'Skip inside folders (optional)', 'look-exclude');
    const field = node('textarea');
    field.rows = 2;
    field.placeholder = 'One folder or file name per line';
    field.value = exclusions;
    field.autocomplete = 'off';
    field.oninput = () => {
      exclusions = field.value;
      update();
    };
    exclude.append(
      field,
      node(
        'small',
        'Enter one name per line to skip it everywhere. Hidden items, symlinks and generated folders are left out.'
      )
    );
    const skipped = () =>
      exclusions
        .split('\n')
        .map(name => name.trim())
        .filter(Boolean);
    const inspect = primary('Inspect on this device', () =>
      inspectMore({ snapshot: catalog.snapshot, selection: [...selected], exclude: skipped() })
    );
    function update() {
      target.textContent = subject();
      count.textContent = selected.size + ' selected · Choose up to 64';
      const names = skipped();
      const invalid =
        names.length > 20 ||
        new Set(names.map(name => name.toLowerCase())).size !== names.length ||
        names.some(n => /[\\/]/.test(n) || [...n].length > 255);
      inspect.disabled = !selected.size || invalid;
      status(invalid ? 'Use up to 20 different names without paths.' : '', invalid);
      for (const check of list.querySelectorAll('input'))
        check.disabled = !check.checked && selected.size >= 64;
    }
    for (const row of reviewRows(catalog.labels)) {
      const label = node('label');
      const check = node('input');
      check.type = 'checkbox';
      check.checked = selected.has(row.key);
      check.onchange = () => {
        if (check.checked) selected.add(row.key);
        else selected.delete(row.key);
        update();
      };
      label.append(check, node('span', row.title), node('small', row.detail));
      list.append(label);
    }
    body.append(count, list);
    if (catalog.labels.some(row => row.kind === 'Folder')) body.append(exclude);
    update();
  }
  function inspectMore(look, previous) {
    if (pending || !current()) return;
    progress('Inspecting…', [], 'Looking at the folder structure…');
    return run(
      'Checking names on this device…',
      async signal => {
        let result = previous;
        try {
          do {
            const batch = await request('look_inspect', look, undefined, signal);
            if (!current() || signal.aborted) break;
            if (batch.more && batch.pages <= (look.pages || 0))
              throw Error('Inspection stalled. Try again.');
            result = batch;
            look = { ...look, pages: result.pages, inspection: result.inspection };
            if (result.more) status(lookCounts(result) + ' found so far. Checking more folders…');
          } while (result.more);
        } finally {
          if (current()) {
            if (result) {
              const locations = lookLocations(result.labels, catalog.labels, selected);
              result.labels.forEach((row, i) => (row.location = locations[i]));
              summary(result, look);
            } else choose();
          }
        }
      },
      true
    );
  }
  function exclusionsFor(result) {
    // A fresh listing can reorder entries. Use the selected root and
    // descendant names to recover removals for both kinds of preview.
    return result.labels.flatMap((row, i) => (removed.has(row.location.key) ? [i + 1] : []));
  }
  function summary(result, look, selectedSources) {
    const inspection = { ...look, omit: exclusionsFor(result) };
    const proposal = introductionOptions(result, inspection);
    const roots = result.labels.filter(row => !row.parent);
    const title =
      roots.length === 1 && roots[0].kind === 'Folder'
        ? 'Inside ' + roots[0].title
        : 'Your materials';
    screen(
      proposal ? 'Getting to know ' + subject() : title,
      result.more ? 'Paused' : proposal ? 'Ready to read' : 'Local review'
    );
    const options = folderOptions(result);
    const counts = node('div', '', 'look-stats');
    counts.append(
      node('strong', lookCounts(result)),
      node('small', result.skipped + ' skipped · ' + result.unavailable + ' unavailable')
    );
    if (result.more || result.unavailable) {
      const coverage = node('div', '', 'look-coverage');
      coverage.append(
        node(
          'small',
          result.more
            ? 'Partial overview. Inspection stopped early.'
            : result.unavailable + ' unavailable. Some items couldn’t be inspected.'
        )
      );
      if (result.more)
        coverage.append(button('Resume inspection', () => inspectMore(look, result)));
      if (result.unavailable)
        coverage.append(
          button('Retry', () =>
            inspectMore({
              snapshot: look.snapshot,
              selection: look.selection,
              exclude: look.exclude
            })
          )
        );
      body.append(coverage);
    }
    const select = () => {
      screen('Choose folders to summarize');
      // A resumed inspection can reveal projects inside a previously
      // selectable parent. Never preselect an invisible checkbox.
      const selection = new Set(
        options.filter(row => look.focus?.includes(row.id)).map(row => row.id)
      );
      footer.replaceChildren(button('Back to first look', () => summary(result, look)));
      const next = primary('Review selection', () =>
        preview(result, { ...look, focus: [...selection] })
      );
      chooseFolders(body, result, options, selection, next);
    };
    if (proposal) {
      footer.replaceChildren(
        button('Change materials', choose),
        button('Done', () => leave())
      );
      projectGuide.begin(
        proposal,
        inspection,
        selection => summary(result, look, selection),
        result.partial,
        selectedSources
      );
    } else {
      body.append(
        node(
          'p',
          options.length
            ? 'No readable project introduction in this selection. I can still review the folder names and project markers.'
            : lookCounts(result) + ' available for a names-only review.'
        )
      );
    }
    const details = node('details', '', 'look-inspection');
    details.append(
      node('summary', 'View inspection details' + (result.partial ? ' · Partial coverage' : '')),
      counts
    );
    if (result.partial && !result.more) {
      const depth = result.labels.some(row => row.status === 'Depth limit');
      const pending = result.labels.some(
        row => row.status === 'Pending' || row.status === 'Partial'
      );
      if (depth || (pending && !result.unavailable))
        details.append(
          node(
            'small',
            depth
              ? 'Inspection stopped at three levels. Deeper folders may contain more projects.'
              : 'Inspection reached its limit. More items may exist.'
          )
        );
    }
    if (proposal) {
      const names = node('div', '', 'guide-names-only');
      names.append(
        node('strong', 'Use names only'),
        node('small', 'Preview names, counts and project markers without reading any files.')
      );
      if (options.length > 1 || options.some(row => result.labels[row.id - 1].parent))
        names.append(button('Choose projects', select));
      names.append(button('Ask ' + manager + ' to summarize', () => preview(result, look)));
      details.append(names);
    }
    if (!proposal) showFolders(details, result, options, select);
    details.ontoggle = () => {
      if (details.open && !details.querySelector('.look-tree'))
        details.append(localTree(result.labels));
    };
    body.append(details);
    if (look.focus?.length)
      body.append(
        button('Use all materials', () => summary(result, { ...look, focus: undefined }))
      );
    if (proposal) return;
    footer.replaceChildren(
      node(
        'small',
        look.focus?.length
          ? 'Still on this device. Next, review the selected folders before sending.'
          : 'Still on this device. Next, preview what to share before sending.',
        'look-safety'
      ),
      button('Change materials', choose),
      button('Done', () => leave())
    );
    if (result.labels.some(row => !['Unavailable', 'Skipped', 'Pending'].includes(row.status)))
      primary('Ask ' + manager + ' to summarize', () => preview(result, look));
  }
  function preview(result, inspection) {
    const look = { ...inspection, omit: exclusionsFor(result) };
    // Discard the old Send control before starting a new preview, including
    // when the new request fails or comes back after the dialog has closed.
    screen('Review what to share', 'Names only');
    footer.prepend(button('Back to first look', () => summary(result, look)));
    footer.append(button('Try again', () => preview(result, look)));
    return run('Checking the manager and your selection…', async signal => {
      const plan = await request('look_preview', look, undefined, signal);
      if (!current()) return;
      const payload = JSON.parse(plan.payload);
      if (!Array.isArray(payload.items) || payload.items.length !== plan.positions.length)
        throw Error('Couldn’t verify this summary. Check your first look.');
      footer.lastElementChild.remove();
      disclosure(body, plan);
      body.append(
        node(
          'p',
          'Your manager will summarize the folders and suggest next steps using the names, counts and project markers below. Dates, paths, addresses, private drafts and file contents stay on this device.'
        )
      );
      if (payload.partial)
        body.append(
          node(
            'small',
            'Partial summary. Counts cover direct entries seen. Up to 48 names are sampled across folders. Removing a folder also removes its contents.'
          )
        );
      const list = node('div', '', 'base-name-list');
      for (const [i, item] of payload.items.entries()) {
        const row = node('div', '', 'guide-name');
        const info = node('div');
        const { parent, title } = result.labels[plan.positions[i] - 1].location;
        const brief = payload.folders?.find(folder => folder.id === item.id);
        info.append(
          node('strong', title),
          node(
            'small',
            [
              item.kind,
              item.parent && parent && 'In ' + parent,
              item.marker,
              brief && folderSignals(brief),
              brief && directCounts(brief)
            ]
              .filter(Boolean)
              .join(' · ')
          )
        );
        const remove = button('Remove', () => {
          removed.add(result.labels[plan.positions[i] - 1].location.key);
          preview(result, look);
        });
        remove.setAttribute('aria-label', 'Remove ' + title + ' from summary');
        row.append(info, remove);
        list.append(row);
      }
      if (!plan.positions.length)
        body.append(
          node('p', 'No shareable names remain. Choose other materials or keep your review local.')
        );
      body.append(list);
      if (removed.size)
        body.append(
          button('Restore removed items', () => {
            removed.clear();
            preview(result, look);
          })
        );
      if (plan.positions.length) primary('Send and summarize', () => suggest(result, look, plan));
    });
  }
  // Stopping can't recall a request that has already reached the model.
  // Ignore late answers and never reuse the Send button after an interruption.
  function runManagerReview(action, look, plan, recovery, render) {
    const destination = plan.positions.length + ' approved · ' + plan.provider + ' · ' + plan.model;
    return run(
      destination,
      async signal => {
        let complete = false;
        try {
          const answer = await request(action, look, plan.review, signal);
          if (!current() || signal.aborted) return;
          render(answer);
          complete = true;
        } finally {
          if (current() && !complete) {
            screen(
              signal.aborted ? 'Review stopped' : 'Review interrupted',
              signal.aborted ? 'Stopped' : 'Interrupted'
            );
            body.append(
              node(
                'p',
                'Nothing was saved. The approved request may already have reached ' +
                  plan.provider +
                  '.'
              )
            );
            footer.replaceChildren(...recovery);
          }
        }
      },
      true
    );
  }
  function suggest(result, look, plan) {
    progress(
      'Reviewing…',
      ['Checked names on this device'],
      'Looking for patterns in the approved names…'
    );
    return runManagerReview(
      'look_suggest',
      look,
      plan,
      [button('Back to first look', () => summary(result, look)), button('Skip', () => leave())],
      advice => recommendations(result, look, plan, advice)
    );
  }
  function recommendations(result, look, plan, advice, saved = null) {
    screen('What I found in ' + subject(), 'Names only');
    const choices = lookChoices(advice, plan, result.labels);
    if (advice.observation) body.append(node('p', advice.observation, 'look-intro'));
    body.append(
      node(
        'small',
        'Based on the names and structure you shared. Counts cover visible entries only. No file contents were used.'
      )
    );
    showHighlights(body, result, plan, advice);
    if (advice.guides?.length)
      body.append(
        button('Summarize from a document', () => investigate(result, look, plan, advice, true))
      );
    if (saved)
      body.append(
        button('Review excerpt', () => excerpt(result, look, plan, advice, saved.q, saved.preview))
      );
    body.append(node('h3', advice.question));
    if (advice.documents?.length)
      body.append(
        button('Investigate this question', () => investigate(result, look, plan, advice))
      );
    body.append(
      node('h3', 'Possible next steps'),
      node('small', 'Choose a suggestion to review it. Nothing has been saved or started.')
    );
    const top = catalog.labels.filter(row => selected.has(row.key));
    const keys = plan.positions.filter(n => n <= top.length).map(n => top[n - 1].key);
    for (const choice of choices) {
      const block = node('div', '', 'guide-summary look-choice');
      const grouped = choice.action === 'group';
      const title = grouped
        ? 'Group related items'
        : choice.action === 'prioritize'
          ? 'Choose a priority'
          : 'Explore a project';
      block.append(
        node('strong', title),
        node('p', choice.reason),
        node('small', 'Based on ' + choice.titles.join(' · '))
      );
      if (grouped && keys.length > 1) {
        block.append(button('Review names', () => groups(keys)));
      } else {
        const note = button(
          grouped
            ? 'Draft a grouping idea'
            : choice.action === 'prioritize'
              ? 'Draft a priority note'
              : 'Draft a question',
          () => {
            if (!current()) return;
            draft(note, {
              title: Array.from(title + ' · ' + choice.titles[0])
                .slice(0, 110)
                .join(''),
              text: choice.reason + '\n\n' + advice.question + '\n\n' + choice.titles.join('\n')
            });
          }
        );
        block.append(note);
      }
      body.append(block);
    }
    footer.replaceChildren(
      button('Back to first look', () => summary(result, look)),
      button('Dismiss', () => leave())
    );
  }
  function investigate(result, look, plan, advice, guides = false) {
    screen(guides ? 'Understand a project' : 'Which document could help?');
    const documents = guides ? advice.guides : advice.documents;
    const question = guides ? documents[0].question : advice.question;
    body.append(
      node('strong', question),
      node(
        'p',
        'Choose one document to read locally. Ori reads up to 1 MiB and shows up to 1,536 bytes of text. Sharing is a separate choice.'
      )
    );
    const { items } = JSON.parse(plan.payload);
    const back = () => recommendations(result, look, plan, advice);
    footer.replaceChildren(
      button('Back to suggestions', back),
      button('Back to first look', () => summary(result, look))
    );
    for (const doc of documents) {
      const row = items[doc.id - 1];
      const local = result.labels[plan.positions[doc.id - 1] - 1];
      const card = node('div', '', 'guide-summary look-choice');
      const q = { document: doc.id, question, proof: doc.proof };
      card.append(
        node('strong', row.title),
        node('small', 'In ' + local.location.parent + ' · ' + local.modified),
        node('p', doc.reason),
        button('Read ' + (guides ? local.location.trail : row.title) + ' locally', () =>
          run('Reading only ' + row.title + '…', async signal => {
            const preview = await request(
              'look_read',
              { ...look, investigate: q },
              plan.review,
              signal
            );
            if (current()) excerpt(result, look, plan, advice, q, preview);
          })
        )
      );
      body.append(card);
    }
  }
  function excerpt(result, look, plan, advice, q, preview) {
    screen('Your local excerpt');
    const data = JSON.parse(preview.payload);
    const { excerpt: text, truncated } = data;
    if (
      !text ||
      data.question !== q.question ||
      preview.positions[0] !== plan.positions[q.document - 1] ||
      data.title !== JSON.parse(plan.payload).items[q.document - 1].title
    )
      throw Error('Couldn’t verify this excerpt. Return to your first look.');
    const location = result.labels[preview.positions[0] - 1].location;
    body.append(
      node('strong', data.title),
      node('small', 'In ' + location.parent),
      node('p', data.question),
      node('blockquote', text, 'look-quote'),
      node('small', truncated ? 'Truncated · Only the beginning is shown.' : 'End of excerpt')
    );
    body.append(
      node(
        'p',
        'Check for private details. Only this question, document name and excerpt will be shared. No other documents or earlier summary.'
      )
    );
    disclosure(body, preview);
    const back = () => recommendations(result, look, plan, advice, { q, preview });
    footer.replaceChildren(button('Keep on this device', back));
    primary('Share this excerpt', () =>
      run('Asking ' + manager + ' about this excerpt…', async signal => {
        footer.replaceChildren(
          button('Back to suggestions', back),
          button('Back to first look', () => summary(result, look))
        );
        const response = await request(
          'look_follow',
          { ...look, investigate: { ...q, excerpt: text, truncated } },
          preview.review,
          signal
        );
        if (!current()) return;
        screen(q.question === advice.question ? 'What the excerpt tells us' : 'Project summary');
        body.append(
          node('strong', data.question),
          node('p', response.answer),
          node('small', 'From ' + location.trail),
          node('blockquote', response.quote, 'look-quote')
        );
        footer.replaceChildren(
          button('Back to summary', () => recommendations(result, look, plan, advice)),
          button('Back to first look', () => summary(result, look)),
          button('Done', () => leave())
        );
      })
    );
  }

  const projectGuide = projectGuideFlow({
    body,
    footer,
    screen,
    primary,
    run,
    current,
    subject,
    progress,
    runManagerReview,
    request,
    disclosure,
    leave,
    manager,
    savedGuide,
    saveGuide,
    refresh: load
  });

  function load() {
    screen('Review my Base');
    footer.append(button('Try again', load));
    return run('Checking saved materials…', async signal => {
      const fresh = await request('look_sources', {}, undefined, signal);
      if (!current()) return;
      if (!catalog && linkedFolder) {
        // Match the link receipt, never a title or a fallback selection.
        if (!fresh.labels.some(row => row.kind === 'Folder' && row.key === linkedFolder.key))
          throw Error('This folder isn’t available for review. Check its link in Files.');
        selected.add(linkedFolder.key);
      } else if (!catalog) {
        for (const item of fresh.labels.slice(0, 64)) selected.add(item.key);
      } else
        for (const id of selected)
          if (!fresh.labels.some(row => row.key === id)) selected.delete(id);
      catalog = fresh;
      choose();
    });
  }
  if (openSaved) projectGuide.open();
  else void load();
}
