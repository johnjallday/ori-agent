import assert from 'node:assert/strict';
import test from 'node:test';
import { ResourceCatalogClient } from './resource-catalog.js';
import {
  currentStudioView,
  inspectTemplateFolder,
  reviewTemplateFolder
} from './studio-template-folder.js';

const folder = { id: 'folder_123', category: 'project-files', path: '/local/Archive' };
const source = {
  source_id: folder.id,
  label: 'Archive',
  folder: true,
  category: folder.category,
  access: 'file',
  state: 'ready'
};
const review = {
  review_token: 'review-one',
  installation: { label: 'Studio 1' },
  sources: [
    { ...source, source_id: 'previous', approved: true },
    { ...source, source_id: 'scripts', category: 'scripts' },
    { ...source, source_id: 'default', folder: false },
    source
  ]
};
const ok = body => ({ ok: true, body });

test('only registration sees a path; only explicit approval inspects the chosen source', async () => {
  const calls = [];
  const responses = [
    { folder, warning_note: 'Outside home' },
    review,
    { operation: { id: 'reading', state: 'running' } },
    { operation: { state: 'published', sources: [{ source_id: folder.id, state: 'partial' }] } }
  ];
  const client = new ResourceCatalogClient({
    workspaceId: 'my-studio',
    fetchImpl: async (url, options) => {
      calls.push([url, options.method || 'GET', options.body && JSON.parse(options.body)]);
      return { ok: true, json: async () => responses.shift() };
    }
  });
  const scope = await reviewTemplateFolder(client, folder.category, folder.path);
  const base = '/api/workspaces/my-studio/resource-catalog';
  assert.equal(scope.warning_note, 'Outside home');
  assert.deepEqual(calls, [
    [`${base}/folders`, 'POST', { category: folder.category, path: folder.path }],
    [`${base}/sources/review`, 'POST', {}]
  ]);
  await inspectTemplateFolder(client, scope);
  assert.ok(calls[2][2].idempotency_key);
  assert.deepEqual(calls.slice(2), [
    [
      `${base}/sources/commit`,
      'POST',
      {
        review_token: review.review_token,
        idempotency_key: calls[2][2].idempotency_key,
        source_ids: [folder.id]
      }
    ],
    [`${base}/inspections/reading`, 'GET', undefined]
  ]);
});

test('folder refusal, missing, wrong-category, denied and non-folder sources fail closed', async () => {
  const refused = {
    addFolder: async () => ({ ok: false, body: { message: 'Invalid directory' } })
  };
  await assert.rejects(reviewTemplateFolder(refused, 'templates', '/'), /Invalid directory/);
  for (const change of [
    { source_id: 'other' },
    { category: 'scripts' },
    { state: 'denied' },
    { folder: false },
    { access: 'remote' }
  ]) {
    const client = {
      addFolder: async () => ok({ folder }),
      reviewSources: async () => ok({ ...review, sources: [{ ...source, ...change }] })
    };
    await assert.rejects(
      reviewTemplateFolder(client, folder.category, folder.path),
      /catalog|not allowed/
    );
  }
});

test('a failed or superseded inspection is not treated as a new template listing', async () => {
  for (const operation of [
    { state: 'superseded' },
    { state: 'published', sources: [{ source_id: 'other', state: 'complete' }] },
    { state: 'published', sources: [{ source_id: folder.id, state: 'denied' }] }
  ]) {
    const client = { approveSources: async () => ok({ operation }) };
    await assert.rejects(inspectTemplateFolder(client, { review, source }), /did not finish/);
  }
});

test('returning from setup may resolve a new attachment, never adopt stale edits or a replacement', async () => {
  const target = { category: 'templates', studio_id: 'mine' };
  const view = { revision: 7, studio_folder: target };
  const panel = { view, request: async () => view };
  assert.equal(await currentStudioView(panel, { category: 'templates', template_id: 'new' }), view);
  for (const update of [
    { revision: 8 },
    { read_only: true },
    { studio_folder: null },
    { studio_folder: { ...target, studio_id: 'different' } },
    { studio_folder: { ...target, category: 'samples' } }
  ]) {
    panel.request = async () => ({ ...view, ...update });
    await assert.rejects(currentStudioView(panel), { code: 'home_profile_changed' });
    assert.equal(panel.view, view);
  }
});
