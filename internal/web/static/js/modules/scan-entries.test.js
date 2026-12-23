import test from 'node:test';
import assert from 'node:assert/strict';

// Just enough DOM to draw the scan form. A selector asked of an element that
// was filled from HTML answers with one stand-in per selector.
function element(tag) {
  const found = new Map();
  const el = {
    tag,
    children: [],
    attributes: {},
    dataset: {},
    style: {},
    value: '',
    textContent: '',
    checked: false,
    disabled: false,
    hidden: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    append: (...nodes) => el.children.push(...nodes),
    prepend: (...nodes) => el.children.unshift(...nodes),
    replaceChildren: (...nodes) => {
      el.children = nodes;
    },
    add: option => el.children.push(option),
    setAttribute: (name, value) => {
      el.attributes[name] = String(value);
    },
    addEventListener() {},
    removeEventListener() {},
    contains: () => false,
    querySelector: selector => {
      if (!found.has(selector)) found.set(selector, element(selector));
      return found.get(selector);
    },
    querySelectorAll: () => [],
    focus: () => {
      document.activeElement = el;
    },
    remove() {},
    showModal: () => {
      el.open = true;
    },
    close: () => {
      el.open = false;
      el.onclose?.();
    }
  };
  return el;
}

let local = true;
globalThis.document = {
  createElement: element,
  body: element('body'),
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
  getElementById: () => null,
  querySelector: selector =>
    selector === '#searchPaletteFiles' && local ? element('section') : null
};
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.Option = function (text, value) {
  return { ...element('option'), textContent: text, value };
};

const { openScanner } = await import('./file-scanner.js');
const { mountWorkspaceFilesSearch } = await import('./workspace-files-search.js');

const all = el => [el, ...(el.children || []).flatMap(child => (child?.tag ? all(child) : []))];
const settle = () => new Promise(resolve => setTimeout(resolve));
const options = {
  revision: 'r1',
  folders: [
    { key: 'documents', proof: 'a', manager: 'Robin', workspace: 'docs' },
    { key: 'downloads', proof: 'b', manager: 'Arthur', workspace: 'mail' },
    { key: 'desktop', workspace: 'desk', problem: 'Local folder unavailable or protected.' }
  ]
};

/** Opens the scanner and reads its form; `answer` stands in for the server. */
async function open(initial, answer = () => options) {
  const sent = [];
  document.activeElement = document.body;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    const view = answer(body);
    return { ok: !!view, status: view ? 200 : 409, json: async () => view };
  };
  openScanner(initial);
  await settle();
  const dialog = document.body.children.at(-1);
  const labelled = text => all(dialog).find(el => el.tag === 'label' && el.textContent === text);
  const box = text =>
    all(dialog)
      .find(el => el.tag === 'label' && el.children[1]?.textContent?.startsWith(text))
      ?.children.at(0);
  return {
    sent,
    dialog,
    question: () => labelled('What should Ori find? (optional)').children[0].value,
    term: name => labelled(name).children[0].value,
    ticked: name => box(`${name} ·`).checked,
    reading: name =>
      all(dialog).find(el => el.attributes['aria-label'] === `Read contents locally for ${name}`),
    press: async text => {
      const button = all(dialog).find(el => el.tag === 'button' && el.textContent === text);
      assert.ok(button, text);
      assert.equal(button.disabled, false, text);
      button.onclick();
      await settle();
    }
  };
}

test('search words and a workspace fill in the form, and nothing is started', async () => {
  const form = await open({ question: '2025 invoices', workspace: 'docs' });
  assert.equal(form.question(), '2025 invoices');
  assert.equal(form.term('Document types'), 'invoice');
  assert.equal(form.term('Dates · YYYY or YYYY-MM-DD'), '2025');
  assert.equal(form.ticked('Documents'), true);
  assert.equal(form.ticked('Downloads'), false);
  assert.equal(form.reading('Documents').checked, false);
  assert.equal(form.reading('Documents').disabled, false);
  await form.press('Review scan');
  assert.deepEqual(form.sent, [{ action: 'scan-options' }]);
});

test('no folder is ticked for another workspace, an unavailable folder or Home', async () => {
  for (const initial of [{ workspace: 'other' }, { workspace: 'desk' }, { question: 'tax' }, {}]) {
    const form = await open(initial);
    assert.equal(form.ticked('Documents'), false);
    assert.equal(form.ticked('Downloads'), false);
  }
  const plain = await open(undefined);
  assert.equal(plain.question(), '');
});

test('a refused start keeps the words and the folder for the next try', async () => {
  let refuse = true;
  const answer = body => {
    if (body.action === 'scan') {
      if (refuse) return null;
      return { revision: 'r2', review: 'v1', state: 'paused', scan: true, reason: '', folders: [] };
    }
    return options;
  };
  const form = await open({ question: '2025 invoices', workspace: 'docs' }, answer);
  await form.press('Review scan');
  await form.press('Start scan');
  await form.press('Check again');
  assert.equal(form.question(), '2025 invoices');
  assert.equal(form.ticked('Documents'), true);
  assert.equal(form.reading('Documents').checked, false);

  refuse = false;
  await form.press('Review scan');
  await form.press('Start scan');
  const start = form.sent.at(-1);
  assert.deepEqual(start.selected, [{ key: 'documents', proof: 'a', contents: false }]);
  assert.deepEqual(start.criteria.types, ['invoice']);
});

test('closing returns to the opener only when focus was lost', async () => {
  const replacement = element('button');
  const kept = element('button');
  const form = await open({ question: 'tax', opener: () => replacement });
  document.activeElement = kept; // The browser put it back.
  form.dialog.close();
  assert.equal(document.activeElement, kept);

  const lost = await open({ question: 'tax', opener: () => replacement });
  document.activeElement = document.body;
  lost.dialog.close();
  assert.equal(document.activeElement, replacement);
});

test('a workspace offers Scan files only on the Mac that runs Ori', () => {
  const labels = here => {
    local = here;
    const host = element('main');
    const stop = new AbortController();
    mountWorkspaceFilesSearch(host, { id: 'docs', kind: 'workspace' }, { signal: stop.signal });
    stop.abort();
    return all(host).map(el => el.textContent);
  };
  assert.ok(labels(true).includes('Scan files'));
  assert.ok(!labels(false).includes('Scan files'));
});
