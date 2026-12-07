import test from 'node:test';
import assert from 'node:assert/strict';
import { mapSongSuggestions } from './map-song-suggestions.js';

test('only ready project-review proposals for selectable entries appear; an agent never picks a file', () => {
  const proposal = {
    kind: 'project_review',
    entry_id: 'song',
    reason: 'Start here',
    agent_name: 'Manager'
  };
  const ready = { status: 'ready', proposal };
  const rows = [
    ready,
    ready,
    { ...ready, status: 'dismissed' },
    { ...ready, proposal: { ...proposal, entry_id: 'other' } },
    { ...ready, proposal: { ...proposal, kind: 'session_goal' } },
    { ...ready, proposal: { ...proposal, entry_id: 'connected' } }
  ];
  const items = [
    { id: 'song', name: 'Song', file: '', checkable: true },
    { id: 'connected', name: 'Song', file: 'x', checkable: false }
  ];
  assert.deepEqual(mapSongSuggestions({ rows }, items), [
    { id: 'song', name: 'Song', reason: 'Start here', agent: 'Manager', file: '' }
  ]);
});
