import { node, button } from './personal-vault.js';
import { reviewRows } from './base-groups.js';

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
  status,
  request
}) {
  let catalog;
  let pending;
  const selected = new Set();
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
        'Choose materials for a first look on this device. No file contents or web pages will open. Nothing goes to your manager yet.'
      )
    );
    if (!catalog.labels.length) {
      body.append(node('p', 'Add a folder, file, link or note to get started.'));
      return;
    }
    const list = node('div', '', 'base-name-list');
    const count = node('small');
    const inspect = primary('Review selection', () => {
      const look = { snapshot: catalog.snapshot, selection: [...selected] };
      return run('Checking selection…', async signal => {
        const result = await request('look_inspect', look, undefined, signal);
        if (current()) summary(result);
      });
    });
    function update() {
      count.textContent = selected.size + ' selected · Choose up to 64';
      inspect.disabled = !selected.size;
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
    update();
  }
  function summary(result) {
    screen('On this device');
    for (const row of reviewRows(result.labels))
      body.append(node('p', row.title + ' · ' + row.detail));
    footer.replaceChildren(
      button('Change materials', choose),
      button('Done', () => leave())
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
