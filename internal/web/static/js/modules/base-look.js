import { node, button } from './personal-vault.js';
import { reviewRows } from './base-groups.js';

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

  function screen(title) {
    status('');
    header.replaceChildren(
      node('strong', manager + ' · Base manager'),
      button('Close', () => leave())
    );
    heading.textContent = title;
    body.replaceChildren(heading);
    footer.replaceChildren(button('Skip', () => leave()));
    body.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
  function primary(label, fn) {
    const b = button(label, fn);
    b.type = 'submit';
    footer.append(b);
    return b;
  }
  async function run(message, work) {
    if (pending || !current()) return;
    const controller = new AbortController();
    pending = controller;
    body.inert = footer.inert = true;
    status(message);
    try {
      await work(controller.signal);
      if (current()) status('');
    } catch (error) {
      if (current()) status(error.message || 'Couldn’t check your materials. Try again.', true);
    } finally {
      pending = null;
      body.inert = footer.inert = false;
      if (current()) heading.focus({ preventScroll: true });
    }
  }
  function choose() {
    screen('Review my Base');
    body.append(
      node(
        'p',
        'Inspect names, dates and project markers in selected folders, up to three levels deep. Files and saved links stay closed. Nothing is sent.'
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
  function inspectMore(look) {
    return run('Checking names on this device…', async signal => {
      const result = await request('look_inspect', look, undefined, signal);
      if (!current()) return;
      const locations = lookLocations(result.labels, catalog.labels, selected);
      result.labels.forEach((row, i) => (row.location = locations[i]));
      summary(result, { ...look, pages: result.pages, inspection: result.inspection });
    });
  }
  function summary(result, look) {
    screen(result.partial ? 'Partial first look' : 'Your first look');
    const counts = node('div', '', 'guide-summary');
    counts.append(
      node('strong', lookCounts(result)),
      node('span', result.skipped + ' skipped · ' + result.unavailable + ' unavailable')
    );
    body.append(counts);
    if (result.more)
      body.append(
        node('p', 'More entries are available. Continue to inspect the next batch or stop here.')
      );
    else if (result.partial)
      body.append(
        node(
          'p',
          'Some items were unavailable or beyond the review limit. You can retry with fewer folders.'
        )
      );
    body.append(
      node('small', 'On this device only. No file contents opened.'),
      localTree(result.labels)
    );
    footer.replaceChildren(
      button('Change materials', choose),
      button('Done', () => leave())
    );
    if (result.more) primary('Continue', () => inspectMore(look));
    const share = button('Review what to share', () => preview(result, look));
    if (!result.more) share.type = 'submit';
    footer.append(share);
    if (result.unavailable)
      footer.append(button('Retry', () => inspectMore({ ...look, pages: 0, inspection: '' })));
  }
  function preview(result, inspection) {
    // A fresh listing can reorder entries. Resolve local exclusions by
    // their selected root and name chain, never an old row number.
    const omit = result.labels.flatMap((row, i) => (removed.has(row.location.key) ? [i + 1] : []));
    const look = { ...inspection, omit };
    // Discard the old Send control before starting a new preview, including
    // when the new request fails or comes back after the dialog has closed.
    screen('Review what to share');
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
          'Only names, types, hierarchy and project markers. Dates stay on this device. No paths, addresses, private drafts or file contents.'
        )
      );
      if (payload.partial)
        body.append(
          node(
            'small',
            'Partial summary. Only the listed items are included, up to 48. Removing a folder leaves out everything inside it.'
          )
        );
      const list = node('div', '', 'base-name-list');
      for (const [i, item] of payload.items.entries()) {
        const row = node('div', '', 'guide-name');
        const info = node('div');
        const { parent, title } = result.labels[plan.positions[i] - 1].location;
        info.append(
          node('strong', title),
          node(
            'small',
            [item.kind, parent && 'In ' + parent, item.marker, item.status]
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
      if (plan.positions.length) primary('Send to manager', () => suggest(result, look, plan));
    });
  }
  function suggest(result, look, plan) {
    return run('Asking ' + manager + '…', async signal => {
      // A failed or interrupted send may already have reached the provider.
      // Require another preview before sending again.
      footer.replaceChildren(
        button('Back to first look', () => summary(result, look)),
        button('Skip', () => leave())
      );
      const advice = await request('look_suggest', look, plan.review, signal);
      if (!current()) return;
      recommendations(result, look, plan, advice);
    });
  }
  function recommendations(result, look, plan, advice, saved = null) {
    screen('What stands out');
    const choices = lookChoices(advice, plan, result.labels);
    body.append(
      node(
        'small',
        'Suggestions based on the selected names and structure. Check the details before acting.'
      ),
      node('p', advice.observation),
      node('strong', advice.question),
      node('p', 'Choose a suggestion to review it. Nothing has been saved or started.')
    );
    if (advice.documents?.length) {
      const decide = button('Investigate this question', () =>
        investigate(result, look, plan, advice)
      );
      body.append(decide);
      if (saved)
        body.append(
          button('Review excerpt', () =>
            excerpt(result, look, plan, advice, saved.q, saved.preview)
          )
        );
    }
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
  function investigate(result, look, plan, advice) {
    screen('Which document could help?');
    body.append(
      node('strong', advice.question),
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
    for (const doc of advice.documents) {
      const row = items[doc.id - 1];
      const local = result.labels[plan.positions[doc.id - 1] - 1];
      const card = node('div', '', 'guide-summary look-choice');
      const q = { document: doc.id, question: advice.question, proof: doc.proof };
      card.append(
        node('strong', row.title),
        node('small', 'In ' + local.location.parent + ' · ' + local.modified),
        node('p', doc.reason),
        button('Read ' + row.title + ' locally', () =>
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
        screen('What the excerpt tells us');
        body.append(
          node('strong', data.question),
          node('p', response.answer),
          node('small', 'From ' + location.trail),
          node('blockquote', response.quote, 'look-quote')
        );
        footer.replaceChildren(
          button('Back to first look', () => summary(result, look)),
          button('Done', () => leave())
        );
      })
    );
  }

  screen('Review my Base');
  const load = () =>
    run('Checking saved materials…', async signal => {
      catalog = await request('look_sources', {}, undefined, signal);
      if (!current()) return;
      for (const item of catalog.labels.slice(0, 64)) selected.add(item.key);
      choose();
    });
  footer.append(button('Try again', load));
  void load();
}
