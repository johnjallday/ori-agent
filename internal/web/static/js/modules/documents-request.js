import { canGroupNames, nameIcon, reviewFolders } from './documents-names.js';

// The checked names form the request. The server supplies the exact instructions,
// model and payload, and is the only authority for a send approval.
export function nameRequest({
  node,
  button,
  panel,
  manager,
  data,
  excludedNames,
  refresh,
  guide = false
}) {
  const link = (text, action) => {
    const control = button(text, action);
    control.className = 'doc-link';
    return control;
  };
  const folders = reviewFolders(data);
  const names = data.review_names || [];
  const listings = new Map();
  const unavailable = new Set();
  let includeInside = true;
  const toggles = new Map();
  let active = '';
  const compose = node('section', '', 'doc-request');
  const opening = node('div', '', 'doc-request-row');
  const question = node('h3', '', 'doc-request-question');
  const all = link('Clear all', () => {
    const select = !boxes.some(box => box.checked);
    for (const box of boxes) box.checked = select;
    if (select) setInside(true);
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
  const scope = node('div', '', 'doc-request-row doc-inside-scope');
  const scopeText = node('small', '');
  const scopeAction = link('', () => {
    setInside(!includeInside);
    close();
  });
  scope.append(scopeText, scopeAction);
  function setInside(include) {
    includeInside = include;
    unavailable.clear();
    for (const group of listings.values())
      group.selected = new Set(include ? group.names.map(item => item.name) : []);
  }
  const files = node('div', '', 'doc-request-files');
  const inside = node('section', '', 'doc-inside');
  const hint = node('p', '', 'doc-inside-hint');
  const bulk = link('', () => {
    const group = listings.get(active);
    const checked = !group.selected.size;
    if (checked) includeInside = true;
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
      if (!checked && active === name) return close();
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
        const line = node('span', 'Include the filename ');
        const filename = node('strong', '');
        filename.append(...Array.from(label.children).slice(1));
        line.append(filename, '.');
        label.append(line);
      }
      files.append(label);
    }
    return input;
  });
  if (folders.size) compose.append(grid, scope);
  if (files.childElementCount) {
    if (files.childElementCount > 1)
      compose.append(node('strong', 'Include these filenames', 'doc-files-heading'));
    compose.append(files);
  }
  // Switching the purpose keeps the checked names but requires a new preview.
  const grouping = folders.size >= 2;
  const purpose = link('', () => {
    guide = !guide;
    refresh();
  });
  const prompt = node('p', '', 'doc-request-instructions');
  compose.append(prompt);
  if (guide && canGroupNames(data) && !data.names_checked) compose.append(purpose);
  function describeRequest() {
    purpose.textContent = guide ? 'Suggest tags instead' : 'Draft BASE.md instead';
    prompt.textContent = guide
      ? 'Explain what these names suggest about Documents. Group items by purpose and how to handle them. Flag possible app dependencies, loose files and similar versions. Show your evidence, distinguish guesses and ask up to three questions where the names leave a choice open. Leave everything in place.'
      : grouping
        ? 'Based on these names, suggest a few meaningful tags to help me find related folders. For each tag, list the folders it fits and briefly explain why.'
        : 'Look for patterns in these names. Leave out any you’re unsure about.';
  }

  function close(focus = false) {
    const previous = toggles.get(active);
    inside.remove();
    active = '';
    refresh();
    if (focus) previous?.focus({ preventScroll: true });
  }
  function expand(name) {
    active = name;
    unavailable.delete(name);
    const group = listings.get(name);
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
            if (checked) {
              includeInside = true;
              group.selected.add(item.name);
            } else group.selected.delete(item.name);
            refresh();
          }
        );
        input.setAttribute(
          'aria-description',
          `${item.folder ? 'Folder' : 'File'} name in ${name}.`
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
    for (const box of boxes) {
      const folder = box.value;
      const toggle = toggles.get(folder);
      if (!toggle) continue;
      const group = listings.get(folder);
      const size = box.checked ? group?.selected.size || 0 : 0;
      const expanded = active === folder;
      toggle.disabled = !box.checked;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.dataset.count = size ? '+' + size : box.checked && unavailable.has(folder) ? '!' : '';
      if (size)
        toggle.setAttribute(
          'aria-description',
          `${size} ${size === 1 ? 'name' : 'names'} selected inside.`
        );
      else toggle.removeAttribute('aria-description');
      toggle.title = expanded ? `Close ${folder}` : `Look inside ${folder}`;
      toggle.setAttribute('aria-label', toggle.title);
      if (!group || !box.checked) continue;
      if (expanded) {
        bulk.textContent = size ? 'Clear' : 'Select all';
        bulk.setAttribute('aria-label', `${bulk.textContent} names inside ${folder}`);
        hint.textContent =
          (group.partial ? 'Partial listing · Up to 40 names. ' : '') +
          insideStatus(group.names.length, size);
      }
      if (!size) continue;
      const items = group.names.filter(item => group.selected.has(item.name));
      selected.push({ folder, snapshot: group.snapshot, names: items.map(item => item.name) });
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
      all.textContent = roots.length ? 'Clear all' : 'Select all';
      const groups = updateInside();
      const inner = groups.flatMap(g => g.names);
      const total = roots.length + inner.length;
      const parents = roots.filter(name => folders.has(name));
      const number = parents.length;
      describeRequest();
      question.textContent = guide
        ? `${manager}, draft a short BASE.md guide for Documents.`
        : grouping
          ? `${manager}, help me organize `
          : `${manager}, what stands out about these names?`;
      if (!guide && grouping) {
        if (number >= 2) question.append('these ', node('strong', `${number} folders`), '.');
        else question.append('my folders.');
      }
      const amount = `${total} ${total === 1 ? 'name' : 'names'}`;
      count.textContent = !total
        ? 'No names selected.'
        : inner.length
          ? `${manager} will see ${amount} and which folders they’re in.`
          : `Only ${amount} ${total === 1 ? 'goes' : 'go'} to ${manager}’s model.`;
      summary.textContent =
        `Selected names · ${amount}` + (inner.length ? ` · ${inner.length} inside folders` : '');
      showExact.disabled = true;
      instructions.textContent = payload.textContent = model.textContent = fallback.value = '';
      fallback.hidden = true;
      copy.textContent = 'Copy prompt';
      const selection = groups.length ? { names: roots, inside: groups } : { names: roots };
      if (guide) selection.guide = true;
      const describe = () => `${count.textContent} ${limits.textContent}`;
      const lookup = parents.filter(
        name => (includeInside || name === active) && !listings.has(name) && !unavailable.has(name)
      );
      const missing = parents.filter(
        name => unavailable.has(name) && (includeInside || name === active)
      );
      const partial = parents.some(name => listings.get(name)?.partial);
      scope.hidden =
        !parents.length ||
        (includeInside &&
          !lookup.length &&
          !missing.length &&
          !partial &&
          !parents.some(name => listings.get(name)?.names.length));
      scopeAction.textContent = includeInside ? 'Top level only' : 'Include all inside';
      scopeText.textContent = includeInside
        ? `Includes ${inner.length} ${inner.length === 1 ? 'name' : 'names'} from inside folders${partial ? ' · Partial listing' : ''}`
        : 'Only top-level names selected';
      if (lookup.length) {
        scopeText.textContent = 'Checking names inside folders…';
        count.textContent = 'Checking names on this device…';
        return { lookup, description: count.textContent };
      }
      if (missing.length) {
        if (unavailable.has(active)) hint.textContent = 'Couldn’t list this folder.';
        return {
          description: describe(),
          error: `Couldn’t list names inside ${missing.length === 1 ? missing[0] : missing.length + ' folders'}. ${includeInside ? 'Retry or choose Top level only.' : 'Retry or close the folder.'}`,
          retry: () => {
            unavailable.clear();
            refresh();
          }
        };
      }
      const error = requestProblem(roots, inner, !guide && grouping, number);
      if (error && inner.length) count.textContent = `${amount} selected.`;
      if (error && inner.length && active) hint.textContent = error;
      return { selection, description: describe(), error };
    },
    loaded(lookup, results) {
      for (const folder of lookup) {
        if (!Object.hasOwn(results, folder)) {
          unavailable.add(folder);
          continue;
        }
        const listing = results[folder];
        listing.names.sort((a, b) => Number(Boolean(b.folder)) - Number(Boolean(a.folder)));
        listings.set(folder, {
          ...listing,
          selected: new Set(includeInside ? listing.names.map(item => item.name) : [])
        });
      }
      if (active && lookup.includes(active) && listings.has(active)) expand(active);
      else refresh();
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
      if (!disabled) updateInside();
    }
  };
}

function insideStatus(total, count) {
  if (!total) return 'No eligible names in this folder.';
  if (!count) return 'No names from inside this folder are included.';
  if (total === 1) return 'One name is included. Uncheck it to leave it out.';
  if (count === total) return `All ${count} names are included. Uncheck any you want to leave out.`;
  return `${count} of ${total} names selected.`;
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
