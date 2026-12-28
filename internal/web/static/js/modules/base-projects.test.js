import test from 'node:test';
import assert from 'node:assert/strict';
import { projectAccess, projectRequest } from './base-projects.js';

test('projects disclose existing access and cannot accept a partial link receipt', async () => {
  assert.match(
    projectAccess({ marker: 'Go module', existing: true, access: 'write' }),
    /Already linked · Agents can already change files/
  );
  assert.equal(projectAccess({ marker: 'Rust crate', access: 'read' }), 'Rust crate · Read only');
  await assert.rejects(
    projectRequest('a/b', { link: [{}, {}] }, async (url, init) => {
      assert.equal(url, '/api/workspaces/a%2Fb/base-projects');
      assert.equal(init.cache, 'no-store');
      return Response.json({ linked: 1 });
    }),
    /confirm/
  );
});
