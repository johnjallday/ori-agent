import test from 'node:test';
import assert from 'node:assert/strict';
import { correctionDraft } from './documents-library-history.js';
import { focusSuggestion } from './documents-library-folders.js';

test('switching suggestions keeps the revision and never carries corrections across collections', () => {
  const original = { id: 'a', name: 'Travel', folders: ['Flights', 'Hotels'], reason: 'Bookings' };
  const report = {
    revision: 'snapshot',
    suggestion: original,
    group: { name: 'Trips', folders: original.folders, at: 'yesterday' },
    history: [{ action: 'save_collection' }]
  };
  const pending = focusSuggestion(report, {
    id: 'b',
    name: 'Records',
    folders: ['Hotels', 'Invoices'],
    reason: 'Expenses'
  });
  assert.equal(pending.revision, report.revision);
  assert.equal(pending.group, undefined);
  assert.equal(pending.history, undefined);
  assert.equal(pending.observation, 'Expenses');
  const saved = focusSuggestion(pending, {
    ...pending.suggestion,
    group: { name: 'Receipts', folders: pending.members, at: 'today' },
    history: [{ action: 'save_collection' }]
  });
  assert.equal(correctionDraft(saved, report), '');
  assert.match(correctionDraft(saved, pending), /Receipts/);
  assert.equal(report.group.name, 'Trips');
});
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
