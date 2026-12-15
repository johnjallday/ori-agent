import test from 'node:test';
import assert from 'node:assert/strict';
import { correctionDraft } from './documents-library-history.js';
import { savedDocumentNames, weeklyEvidence } from './documents-first-look.js';

test('a correction can draft wording but a conversion, undo or unrelated update cannot', () => {
  const suggestion = { name: 'Music', folders: ['A', 'B', 'C'] };
  const group = { name: 'Studio', folders: ['A', 'B', 'Other'], at: 'today' };
  const decision = { action: 'save_collection' };
  const data = { suggestion, group, history: [decision] };
  assert.equal(correctionDraft(data, {}), 'For “Studio”, leave C separate and include Other.');
  assert.equal(correctionDraft(data, data), '');
  assert.equal(correctionDraft(data, null), '');
  decision.undone = true;
  assert.equal(correctionDraft(data, {}), '');
  data.history = [{ action: 'convert_group' }];
  assert.equal(correctionDraft(data, {}), '');
});

test('the weekly review uses only observed names and a rolling week of non-future modification dates', () => {
  const data = {
    folders: ['Open', 'Closed'],
    files: [
      { name: 'old', modified: '2026-01-01' },
      { name: 'this week', modified: '2026-01-07' },
      { name: 'future', modified: '2026-01-11' }
    ],
    listed: {
      Open: {
        partial: true,
        names: [
          { name: 'child', modified: '2026-01-06' },
          { name: 'nested', folder: true, modified: '2026-01-07' }
        ]
      }
    }
  };
  const all = savedDocumentNames(data);
  assert.deepEqual(
    all.map(f => f.name),
    ['old', 'this week', 'future', 'Open/child']
  );
  assert.deepEqual(weeklyEvidence(data, Date.parse('2026-01-08')), {
    recent: [all[1], all[3]],
    partial: true,
    unlisted: 1
  });
  assert.deepEqual(weeklyEvidence({}), { recent: [], unlisted: 0, partial: false });
});
