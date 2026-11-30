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
const filing = { definition: { id: 'file-janitor' }, available: true, installed: false };
const installed = {
  ...filing,
  installed: true,
  record: { installed_at: 'now' },
  status: { state: 'ready', configured: true }
};
function fixture({ location = turn, item = filing, state = 'no_candidate' } = {}) {
  const calls = [];
  const read = async (url, opts) => {
    calls.push([url, opts?.method || 'GET']);
    if (url === '/api/home-assistant/context') return location;
    if (url === '/api/workspaces/a/capabilities') return { capabilities: [item] };
    if (url === '/api/workspaces/a/file-janitor/setup-review')
      return { review: { workspace_id: 'a', state } };
    assert.fail(url);
  };
  return { read, calls };
}

test('explicit requests about files here, not advice or quoted or negative requests', () => {
  for (const text of [
    'Help me organize incoming files here.',
    'Please add Filing to another workspace',
    'How should I name my files?',
    'Don’t organize files here',
    'Explain “open Filing here”'
  ])
    assert.equal(requestsFilingHere(text), text.startsWith('Help me'), text);
  assert.ok(requestsFilingHere('Can you sort new files in this workspace?'));
});

test('only a live project matching both page identifiers can get a named offer', async () => {
  const { read, calls } = fixture();
  assert.deepEqual(await readFilingOffer(context, read), {
    id: 'a',
    slug: 'album',
    name: 'Album release',
    action: 'add',
    install: ''
  });
  assert.deepEqual(calls, [
    ['/api/home-assistant/context', 'POST'],
    ['/api/workspaces/a/capabilities', 'GET']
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
});

test('incomplete preparation wins over configured access; ambiguous data is not an install offer', async () => {
  for (const [state, action] of [
    ['preparation_incomplete', 'setup'],
    ['no_candidate', 'setup'],
    ['review', 'setup'],
    ['prepared', 'review'],
    ['configured', 'review'],
    ['result_unavailable', null]
  ]) {
    const offer = await readFilingOffer(context, fixture({ item: installed, state }).read);
    assert.equal(offer?.action || null, action);
  }
  for (const item of [
    {},
    { ...filing, available: false },
    { ...filing, installed: undefined },
    { ...installed, status: { state: 'unavailable' } }
  ]) {
    assert.equal(await readFilingOffer(context, fixture({ item }).read), null);
  }
});

test('a changed page, install generation or action refuses before a write or navigation', async () => {
  const original = await readFilingOffer(context, fixture().read);
  for (const [current, f, offer] of [
    [() => false, fixture(), original],
    [() => true, fixture({ item: installed }), original],
    [() => true, fixture({ item: installed }), { ...original, action: 'setup', install: 'older' }]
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
        if (args[0].endsWith('/capabilities')) live = false;
        return result;
      }
    ),
    /changed/
  );
});

test('the existing Filing wizard resumes an unfinished blueprint step, not a different wizard', async () => {
  for (const adapter of ['downloads_janitor', 'unrelated']) {
    const f = fixture({
      item: { ...installed, record: { ...installed.record, source: 'blueprint' } },
      state: 'configured'
    });
    const read = (url, opts) =>
      url.endsWith('/setup-wizard')
        ? {
            setup: {
              workspace_id: 'a',
              applicable: true,
              state: 'in_progress',
              steps: [{ adapter }]
            }
          }
        : f.read(url, opts);
    const offer = await readFilingOffer(context, read);
    assert.equal(offer.action, adapter === 'unrelated' ? 'review' : 'setup');
    await confirmFilingOffer(
      offer,
      context,
      () => true,
      url =>
        assert.equal(
          url,
          '/workspaces/album?' +
            (adapter === 'unrelated' ? 'view=details&panel=file-janitor&tab=review' : 'setup=1')
        ),
      read
    );
  }
});
