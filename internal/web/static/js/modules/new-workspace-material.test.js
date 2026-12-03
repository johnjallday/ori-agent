import test from 'node:test';
import assert from 'node:assert/strict';
import { copyCreationFiles } from './new-workspace-material.js';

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
