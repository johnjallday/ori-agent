import test from 'node:test';
import assert from 'node:assert/strict';
import { FOLDER_PATH_ENDPOINT } from './folder-path-entry.js';
import { copyCreationFiles, mountCreationMaterial } from './new-workspace-material.js';

test('copies once per selection and distinguishes refusal from missing or foreign receipts', async () => {
  const files = ['ok', 'refused', 'lost', 'foreign'].map(name => new File([name], name));
  const calls = [];
  const results = await copyCreationFiles('ws', files, async (url, { body }) => {
    assert.equal(url, '/api/workspaces/ws/files');
    const name = body.get('file').name;
    calls.push(name);
    if (name === 'lost') throw new Error('response lost');
    if (name === 'refused') return new Response(null, { status: 400 });
    return Response.json({
      workspace: name === 'foreign' ? 'other' : 'ws',
      attachment: { workspace_id: 'ws', id: 'copy' }
    });
  });
  assert.deepEqual(
    calls,
    files.map(f => f.name)
  );
  assert.deepEqual(
    results.map(r => r.state),
    ['Copied', 'Not copied', 'Unconfirmed', 'Unconfirmed']
  );
});

// Just enough DOM for the material controls and the path field inside them.
function fakeDocument() {
  const doc = { activeElement: null };
  doc.createElement = tag => {
    const listeners = {};
    const classes = new Set();
    const element = {
      tagName: String(tag).toUpperCase(),
      children: [],
      attributes: {},
      className: '',
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      open: false,
      classList: {
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
        contains: name => classes.has(name)
      },
      setAttribute: (name, value) => {
        element.attributes[name] = String(value);
      },
      append: (...nodes) => {
        element.children.push(...nodes);
      },
      replaceChildren: (...nodes) => {
        element.children = nodes;
      },
      querySelector: () => null,
      addEventListener: (type, listener) => {
        (listeners[type] ||= []).push(listener);
      },
      fire: (type, event = {}) =>
        Promise.all((listeners[type] || []).map(listener => listener(event))),
      focus: () => {
        doc.activeElement = element;
      }
    };
    return element;
  };
  return doc;
}

const find = (root, className) => {
  if (String(root.className).split(' ').includes(className)) return root;
  for (const child of root.children) {
    const found = find(child, className);
    if (found) return found;
  }
  return null;
};

const PICKER_MISSING =
  'Folder picker app not found. Please build it with: ./scripts/build-folder-picker.sh';

// The dialog as it stands once "Link a folder" could not open the native
// dialog: the section is open and the path field is showing. `typed(body)`
// answers a typed path with [status, body].
async function materialFixture(typed) {
  const doc = fakeDocument();
  globalThis.document = doc;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    const [status, answer] = body.path
      ? typed(body)
      : [404, { success: false, error: PICKER_MISSING }];
    return { ok: status < 400, status, json: async () => answer };
  };
  const parts = Object.fromEntries(
    [
      'details',
      '[data-copy-files]',
      '[data-create-files]',
      '[data-link-folder]',
      '[data-folder-choice]',
      '[data-pending-material]'
    ].map(selector => [selector, doc.createElement('div')])
  );
  const field = { hidden: false, querySelector: selector => parts[selector] };
  const name = doc.createElement('input');
  name.value = 'music library';
  name.maxLength = 120;
  let painted = 0;
  const material = mountCreationMaterial(field, name, () => painted++);
  material.reset();
  parts.details.open = true;
  await parts['[data-link-folder]'].onclick();
  const choice = parts['[data-folder-choice]'];
  return {
    material,
    field,
    name,
    requests,
    details: parts.details,
    choice,
    list: parts['[data-pending-material]'],
    input: find(choice.children[0], 'folder-path-entry__input'),
    note: find(choice.children[0], 'folder-path-entry__note'),
    status: find(choice.children[0], 'folder-path-entry__status'),
    painted: () => painted
  };
}

const accepted = body => [
  200,
  {
    success: true,
    selected: true,
    path: '/Users/riley/Desktop/Ori Music Demo',
    selection_token: `tok-${body.creation_id}`
  }
];

test('a path typed after the dialog failed counts only while its field is on screen', async () => {
  const { material, field, details, choice, input, status } = await materialFixture(accepted);
  // The failed dialog leaves the field open, with its error.
  assert.equal(choice.hidden, false);
  assert.equal(status.textContent, PICKER_MISSING);
  assert.equal(material.folder, null);
  assert.equal(material.typedPath, '');

  input.value = '  ~/Desktop/Ori Music Demo ';
  assert.equal(material.typedPath, '~/Desktop/Ori Music Demo');

  // Text the user can no longer see is never linked.
  details.open = false;
  assert.equal(material.typedPath, '');
  details.open = true;
  field.hidden = true;
  assert.equal(material.typedPath, '');
  field.hidden = false;
  choice.hidden = true;
  assert.equal(material.typedPath, '');
  choice.hidden = false;
  assert.equal(material.typedPath, '~/Desktop/Ori Music Demo');
});

test('accepting the typed path links the folder exactly as Use this path does', async () => {
  const { material, name, requests, list, input, painted } = await materialFixture(accepted);
  input.value = '~/Desktop/Ori Music Demo';
  const before = painted();
  assert.equal(await material.useTypedPath(), 'linked');
  assert.deepEqual(requests.at(-1), {
    url: FOLDER_PATH_ENDPOINT,
    body: { path: '~/Desktop/Ori Music Demo', creation_id: material.id }
  });
  assert.deepEqual(material.folder, { name: 'Ori Music Demo', token: `tok-${material.id}` });
  assert.equal(list.children[0].children[0].textContent, 'Link read-only · Ori Music Demo');
  // Nothing is left behind to accept twice, and a name already typed is kept.
  assert.equal(material.typedPath, '');
  assert.equal(material.picking, false);
  assert.equal(name.value, 'music library');
  assert.ok(painted() > before);
});

test('a folder that comes back with a warning is linked and says so', async () => {
  const warning = 'This folder is outside your home folder. Check that it is the one you mean.';
  const { material, choice, note, input } = await materialFixture(() => [
    200,
    {
      success: true,
      selected: true,
      path: '/Volumes/Sessions',
      selection_token: 'tok',
      warning_note: warning
    }
  ]);
  input.value = '/Volumes/Sessions';
  assert.equal(await material.useTypedPath(), 'warned');
  assert.deepEqual(material.folder, { name: 'Sessions', token: 'tok' });
  assert.equal(choice.hidden, false);
  assert.equal(note.textContent, warning);
});

test('a refused path links nothing and leaves the reason in the field', async () => {
  const refusal = 'There is no folder at /Users/riley/Desktop/Gone. Check the path and try again.';
  const { material, list, input, status } = await materialFixture(() => [
    422,
    { success: false, error: refusal }
  ]);
  input.value = '~/Desktop/Gone';
  assert.equal(await material.useTypedPath(), 'refused');
  assert.equal(material.folder, null);
  assert.deepEqual(list.children, []);
  assert.equal(status.textContent, refusal);
  assert.equal(status.classList.contains('is-error'), true);
  // What was typed is kept, to correct.
  assert.equal(material.typedPath, '~/Desktop/Gone');
});

test('a dialog closed while the path is checked links nothing', async () => {
  const { material, input } = await materialFixture(accepted);
  input.value = '~/Desktop/Ori Music Demo';
  const checking = material.useTypedPath();
  material.reset();
  assert.equal(await checking, 'refused');
  assert.equal(material.folder, null);
});
