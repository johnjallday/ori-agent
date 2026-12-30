import { nameIcon, reviewFolders } from './documents-names.js';

// The checked names form the request. The server supplies the exact instructions,
// model and payload, and is the only authority for a send approval.
export function nameRequest({ node, button, panel, manager, data, excludedNames, refresh }) {
  const link = (text, action) => {
    const control = button(text, action);
    control.className = 'doc-link';
    return control;
  };
  const folders = reviewFolders(data);
  const names = data.review_names || [];
  const opened = new Map();
  const toggles = new Map();
  let active = '';
  const compose = node('section', '', 'doc-request');
  const opening = node('div', '', 'doc-request-row');
  const question = node('h3', '', 'doc-request-question');
  const all = link('Clear all', () => {
    const select = !boxes.some(box => box.checked);
    for (const box of boxes) box.checked = select;
    for (const group of opened.values()) group.selected.clear();
    close();
  });
  opening.append(question, all);
  compose.append(opening);
  if (data.reused?.length)
    compose.append(
      node('small', `Earlier names available for context · ${data.reused.join(' · ')}`)
    );

  const grid = node('div', '', 'doc-request-grid');
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Folders in Documents');
  const chosen = node('div', '', 'doc-clues');
  const files = node('div', '', 'doc-request-files');
  const inside = node('section', '', 'doc-inside');
  const hint = node('p', '', 'doc-inside-hint');
  const bulk = link('', () => {
    const group = opened.get(active);
    const checked = !group.selected.size;
    for (const box of inside.querySelectorAll('input')) {
      box.checked = checked;
      if (checked) group.selected.add(box.value);
      else group.selected.delete(box.value);
    }
    refresh();
  });
  const done = link('Done', () => close(true));

  function option(name, folder, checked, onchange) {
    const label = node('label', '', 'doc-name-option');
    const input = node('input', '');
    input.type = 'checkbox';
    input.value = name;
    input.checked = checked;
    input.onchange = () => onchange(input.checked);
    const text = node('span', name);
    label.append(input, nameIcon(node, folder), text);
    return { label, input };
  }
  const boxes = names.map(name => {
    const folder = folders.has(name);
    const { label, input } = option(name, folder, !excludedNames.has(name), checked => {
      if (!checked) {
        opened.get(name)?.selected.clear();
        if (active === name) return close();
      }
      refresh();
    });
    if (folder) {
      const row = node('div', '', 'doc-request-folder');
      const toggle = button('', () => (active === name ? close() : expand(name)));
      toggle.className = 'doc-peek';
      const arrow = node('i', '', 'bi bi-chevron-right');
      arrow.setAttribute('aria-hidden', 'true');
      toggle.append(arrow);
      toggles.set(name, toggle);
      row.append(label, toggle);
      grid.append(row);
    } else {
      input.setAttribute('aria-label', name);
      if (names.length - folders.size === 1) {
        const line = node('span', 'Use the filename ');
        const filename = node('strong', '');
        filename.append(...Array.from(label.children).slice(1));
        line.append(filename, ' as a clue.');
        label.append(line);
      }
      files.append(label);
    }
    return input;
  });
  if (folders.size) compose.append(grid, chosen);
  if (files.childElementCount) {
    if (files.childElementCount > 1)
      compose.append(node('strong', 'Use these filenames as clues', 'doc-files-heading'));
    compose.append(files);
  }
  const grouping = folders.size >= 2;
  compose.append(
    node(
      'p',
      grouping
        ? 'Suggest a short name for each group and explain why the folders belong together. Leave out any you’re unsure about.'
        : 'Look for patterns in these names. Leave out any you’re unsure about.',
      'doc-request-instructions'
    )
  );

  function close(focus = false) {
    const previous = toggles.get(active);
    inside.remove();
    active = '';
    refresh();
    if (focus) previous?.focus({ preventScroll: true });
  }
  function expand(name) {
    active = name;
    const group = opened.get(name);
    const head = node('div', '', 'doc-request-row');
    const title = node('strong', `Inside ${name}`);
    title.prepend(nameIcon(node, true));
    head.append(title, bulk, done);
    hint.setAttribute('role', 'status');
    hint.textContent = 'Checking names on this device…';
    bulk.hidden = !group?.names.length;
    inside.replaceChildren(head, hint);
    inside.setAttribute('aria-label', title.textContent);
    if (group) {
      const list = node('div', '', 'doc-inside-grid');
      for (const item of group.names) {
        const { label, input } = option(
          item.name,
          item.folder,
          group.selected.has(item.name),
          checked => {
            if (checked) group.selected.add(item.name);
            else group.selected.delete(item.name);
            refresh();
          }
        );
        input.setAttribute(
          'aria-description',
          `${item.folder ? 'Folder' : 'File'} name in ${name}. Used as a clue only.`
        );
        list.append(label);
      }
      inside.append(list);
    }
    toggles.get(name).parentElement.after(inside);
    refresh();
    if (group) inside.scrollIntoView({ block: 'nearest' });
  }

  const model = node('small', '', 'doc-model');
  const meta = node('div', '', 'doc-request-row doc-request-meta');
  const privacy = node('div', '', 'doc-disclosure');
  const count = node('strong', '');
  count.setAttribute('role', 'status');
  const limits = node('span', 'File contents and full paths stay on your Mac.');
  privacy.append(count, limits);
  const exact = node('section', '', 'doc-exact');
  exact.hidden = true;
  exact.setAttribute('aria-label', 'Exact prompt');
  const showExact = link('View exact prompt', () => {
    compose.hidden = showExact.hidden = true;
    exact.hidden = false;
    edit.focus();
    exact.scrollIntoView({ block: 'start' });
  });
  const edit = link('Edit selection', () => {
    compose.hidden = showExact.hidden = false;
    exact.hidden = true;
    compose.scrollIntoView({ block: 'start' });
    showExact.focus();
  });
  const copy = button('Copy prompt', async () => {
    const text = promptText();
    try {
      await navigator.clipboard.writeText(text);
      if (text !== promptText()) return;
      copy.textContent = 'Copied';
    } catch {
      if (text !== promptText() || exact.hidden) return;
      fallback.hidden = false;
      fallback.value = text;
      fallback.select();
    }
  });
  const fallback = node('textarea', '');
  fallback.readOnly = true;
  fallback.setAttribute('aria-label', 'Prompt to copy');
  const actions = node('div', '', 'doc-request-row');
  actions.append(edit, copy);
  const instructions = node('pre', '');
  const payload = node('pre', '');
  const promptText = () => `${instructions.textContent}\n\n${payload.textContent}`;
  const summary = node('strong', '');
  exact.append(actions, summary, payload, node('strong', 'Instructions'), instructions, fallback);
  const lock = node('i', '', 'bi bi-lock');
  const code = node('i', '', 'bi bi-code-slash');
  lock.setAttribute('aria-hidden', 'true');
  code.setAttribute('aria-hidden', 'true');
  privacy.prepend(lock);
  showExact.prepend(code);
  meta.append(privacy, showExact);
  panel.append(compose, exact, meta);

  function updateInside() {
    const selected = [];
    chosen.replaceChildren();
    for (const box of boxes) {
      const folder = box.value;
      const toggle = toggles.get(folder);
      if (!toggle) continue;
      const group = opened.get(folder);
      const size = group?.selected.size || 0;
      const expanded = active === folder;
      toggle.disabled = !box.checked;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.dataset.count = size ? '+' + size : '';
      toggle.title = expanded
        ? `Close ${folder}`
        : group
          ? `Look inside ${folder}`
          : `Include names inside ${folder}`;
      toggle.setAttribute('aria-label', toggle.title);
      if (!group || !box.checked) continue;
      if (expanded) {
        bulk.textContent = size ? 'Clear' : 'Select all';
        bulk.setAttribute('aria-label', `${bulk.textContent} names inside ${folder}`);
        hint.textContent =
          (group.partial ? 'Partial listing · Up to 40 names. ' : '') +
          insideStatus(manager, folder, group.names.length, size);
      }
      if (!size) continue;
      const items = group.names.filter(item => group.selected.has(item.name));
      selected.push({ folder, snapshot: group.snapshot, names: items.map(item => item.name) });
      if (expanded) continue;
      const row = node('div', '', 'doc-clue-row');
      row.append(node('strong', `Clues from ${folder}`));
      for (const item of items) {
        const chip = button(item.name, () => {
          group.selected.delete(item.name);
          refresh();
          toggle.focus({ preventScroll: true });
        });
        chip.className = 'doc-clue';
        chip.setAttribute('aria-label', `Remove ${item.name} from ${folder}`);
        chip.prepend(nameIcon(node, item.folder));
        chip.append(node('i', '', 'bi bi-x'));
        row.append(chip);
      }
      chosen.append(row);
    }
    return selected;
  }

  return {
    model,
    prepare() {
      for (const box of boxes) {
        if (box.checked) excludedNames.delete(box.value);
        else excludedNames.add(box.value);
      }
      const roots = boxes.filter(box => box.checked).map(box => box.value);
      all.textContent = roots.length ? 'Clear all' : 'Select top level';
      const groups = updateInside();
      const inner = groups.flatMap(g => g.names);
      const total = roots.length + inner.length;
      const number = roots.filter(name => folders.has(name)).length;
      question.textContent = grouping
        ? `${manager}, which `
        : `${manager}, what stands out about these names?`;
      if (grouping) {
        if (number >= 2)
          question.append('of these ', node('strong', `${number} folders`), ' go together?');
        else question.append('folders in Documents go together?');
      }
      const amount = `${total} ${total === 1 ? 'name' : 'names'}`;
      count.textContent = !total
        ? 'No names selected.'
        : inner.length
          ? `${manager} will see ${amount}, including which folder each clue is in.`
          : `Only ${amount} ${total === 1 ? 'goes' : 'go'} to ${manager}’s model.`;
      summary.textContent =
        `Selected names · ${amount}` + (inner.length ? ` · ${inner.length} inside folders` : '');
      showExact.disabled = true;
      instructions.textContent = payload.textContent = model.textContent = fallback.value = '';
      fallback.hidden = true;
      copy.textContent = 'Copy prompt';
      const selection = groups.length ? { names: roots, inside: groups } : { names: roots };
      const description = `${count.textContent} ${limits.textContent}`;
      if (active && !opened.has(active)) return { lookup: active, description };
      const error = requestProblem(roots, inner, grouping, number);
      if (error && inner.length && active) hint.textContent = error;
      return { selection, description, error };
    },
    loaded(folder, listing) {
      // Keep the server order within each type, with subfolders first.
      listing.names.sort((a, b) => Number(Boolean(b.folder)) - Number(Boolean(a.folder)));
      opened.set(folder, { ...listing, selected: new Set(listing.names.map(item => item.name)) });
      expand(folder);
    },
    failed() {
      hint.textContent = 'Couldn’t list this folder. Check access or close it to continue.';
      const retry = link('Try again', () => expand(active));
      hint.append(retry);
    },
    show(plan, destination) {
      model.textContent = destination;
      instructions.textContent = plan.instructions;
      payload.textContent = plan.payload;
      showExact.disabled = false;
    },
    disable(disabled) {
      for (const el of panel.querySelectorAll(
        '.doc-request input,.doc-request button,.doc-exact button,.doc-request-meta button'
      ))
        el.disabled = disabled;
    }
  };
}

function insideStatus(manager, folder, total, count) {
  if (!total) return 'No eligible names in this folder.';
  if (!count) return 'No names from inside this folder are included.';
  if (total === 1) return 'One name is included. Uncheck it to leave it out.';
  if (count === total) return `All ${count} names are included. Uncheck any you want to leave out.`;
  const clues = count === 1 ? 'this name as a clue' : `these ${count} names as clues`;
  return `${manager} will use ${clues} about ${folder}.`;
}

// Match the server's cumulative budget. Never silently trim a user selection.
export function requestProblem(roots, inner, grouping, folderCount) {
  if (!roots.length) return 'Nothing selected. Nothing to send.';
  if (grouping && folderCount < 2)
    return folderCount
      ? 'Choose one more folder to see a suggestion.'
      : 'Choose at least two folders to see a suggestion.';
  if (
    roots.length + inner.length > 96 ||
    new TextEncoder().encode([...roots, ...inner].join('')).length > 12 * 1024
  )
    return 'Choose up to 96 names totaling at most 12 KiB. Uncheck some names to continue.';
  return '';
}
