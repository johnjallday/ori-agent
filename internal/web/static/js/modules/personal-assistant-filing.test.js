import test from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmFilingOffer,
  readFilingOffer,
  requestsFilingHere
} from './personal-assistant-filing.js';

const context = { surface: 'workspace_detail', workspace_id: 'a', workspace_slug: 'album' };
const project = { id: 'a', slug: 'album', name: 'Album release', kind: 'project' };
const turn = { version: 1, status: 'available', location: project, subject: project };
const add = { workspace_id: 'a', action: 'add' };
const setup = { workspace_id: 'a', action: 'setup', installed_at: 'now' };
function fixture({ location = turn, offer = add } = {}) {
  const calls = [];
  const read = async (url, opts) => {
    calls.push([url, opts?.method || 'GET']);
    if (url === '/api/home-assistant/context') return location;
    if (url === '/api/workspaces/a/file-janitor/workspace-offer') return { offer };
    assert.fail(url);
  };
  return { read, calls };
}

test('explicit requests about files here, not advice or quoted or negative requests', () => {
  assert.ok(requestsFilingHere('Help me organize incoming files here.'));
  assert.ok(requestsFilingHere('Can you sort new files in this workspace?'));
  for (const text of [
    'Please add Filing to another workspace',
    'How should I name my files?',
    'Don’t organize files here',
    'Explain “open Filing here”'
  ])
    assert.equal(requestsFilingHere(text), false, text);
});

test('only a live project matching both page identifiers can get a named offer', async () => {
  const { read, calls } = fixture();
  assert.deepEqual(await readFilingOffer(context, read), {
    id: 'a',
    slug: 'album',
    name: 'Album release',
    action: 'add',
    install: '',
    wizard: false
  });
  assert.deepEqual(calls, [
    ['/api/home-assistant/context', 'POST'],
    ['/api/workspaces/a/file-janitor/workspace-offer', 'GET']
  ]);
  for (const location of [
    { ...turn, status: 'historical' },
    { ...turn, subject: { id: 'other' } },
    ...[{ id: 'other' }, { slug: 'other' }, { kind: 'group' }, { name: '' }].map(change => ({
      ...turn,
      location: { ...project, ...change }
    }))
  ]) {
    const f = fixture({ location });
    assert.equal(await readFilingOffer(context, f.read), null);
    assert.equal(f.calls.length, 1);
  }
  for (const change of [{ surface: 'home' }, { workspace_id: '' }, { workspace_slug: '' }]) {
    const f = fixture();
    assert.equal(await readFilingOffer({ ...context, ...change }, f.read), null);
    assert.deepEqual(f.calls, []);
  }
  for (const offer of [
    {},
    { ...setup, installed_at: '' },
    { ...add, workspace_id: 'other' },
    { ...add, action: 'scan' }
  ])
    assert.equal(await readFilingOffer(context, fixture({ offer }).read), null);
});

test('a changed page, install generation or action refuses before a write or navigation', async () => {
  const original = await readFilingOffer(context, fixture().read);
  for (const [current, f, offer] of [
    [() => false, fixture(), original],
    [() => true, fixture({ offer: setup }), original],
    [() => true, fixture({ offer: setup }), { ...original, action: 'setup', install: 'older' }]
  ]) {
    await assert.rejects(
      confirmFilingOffer(offer, context, current, assert.fail, f.read),
      /changed/
    );
    assert.ok(!f.calls.some(([url]) => url.endsWith('/install')));
  }
  let live = true;
  const f = fixture();
  await assert.rejects(
    confirmFilingOffer(
      original,
      context,
      () => live,
      assert.fail,
      async (...args) => {
        const result = await f.read(...args);
        if (args[0].endsWith('/workspace-offer')) live = false;
        return result;
      }
    ),
    /changed/
  );
});

test('both installed actions navigate without a write, including an unfinished Filing wizard', async () => {
  for (const state of [setup, { ...setup, wizard: true }, { ...setup, action: 'review' }]) {
    const f = fixture({ offer: state });
    const offer = await readFilingOffer(context, f.read);
    await confirmFilingOffer(
      offer,
      context,
      () => true,
      url =>
        assert.equal(
          url,
          '/workspaces/album?' +
            (state.wizard ? 'setup=1' : 'view=details&panel=file-janitor&tab=review')
        ),
      f.read
    );
  }
});
