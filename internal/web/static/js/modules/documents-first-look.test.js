import test from 'node:test';
import assert from 'node:assert/strict';
import { correctionDraft } from './documents-library-history.js';
import { focusSuggestion } from './documents-library-folders.js';
import { canGroupNames, reviewFolders } from './documents-names.js';

test('the grouping example needs two reviewable folders in the current batch', () => {
  const report = {
    can_ask: true,
    folders: ['Flights', 'Hotels', 'Earlier'],
    review_names: ['Flights', 'Notes.txt']
  };
  assert.deepEqual([...reviewFolders(report)], ['Flights']);
  assert.equal(canGroupNames(report), false);
  report.review_names.push('Hotels');
  assert.equal(canGroupNames(report), true);
  assert.equal(canGroupNames({ ...report, can_ask: false }), false);
  assert.equal(canGroupNames({}), false);
});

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

import { reportGroups, overviewLead } from './documents-overview.js';

test('a quote extends a pending suggestion without overwriting a decision or the saved report', () => {
  const original = { id: 'a', folders: ['Music', 'Recordings'], name: 'Studio' };
  const source = {
    name: 'Overview.txt',
    folders: ['Music', 'Notes'],
    quote: 'Music drafts in Notes'
  };
  const data = {
    folders: ['Music', 'Recordings', 'Notes'],
    suggestions: [original],
    ungrouped_status: { Notes: 'unmatched' }
  };
  const groups = reportGroups(data, [source]);
  assert.match(overviewLead(data, groups), /3 of 3/);
  assert.deepEqual(groups[0].options, ['Music', 'Recordings', 'Notes']);
  assert.deepEqual(original.folders, ['Music', 'Recordings']);
  assert.equal(groups[0].id, original.id);
  assert.deepEqual(reportGroups(data, [])[0].options, original.folders);
  data.ungrouped_status.Notes = 'separate';
  assert.deepEqual(reportGroups(data, [source])[0].options, original.folders);
  original.group = { action: 'dismiss' };
  assert.deepEqual(reportGroups(data, [source])[0].sources, []);
});

test('only undecided model suggestions are introduced as tags', () => {
  const data = { names_checked: 3, folders: ['Flights', 'Hotels', 'Recipes'] };
  const idea = { options: ['Flights', 'Hotels'] };
  assert.match(overviewLead(data, [idea]), /suggest 1 tag for 2 of 3 folders/);
  for (const other of [{ local: true }, { manual: true }, { group: { folders: idea.options } }]) {
    assert.doesNotMatch(overviewLead(data, [idea, { ...idea, ...other }]), /suggest|tags/);
  }
});

test('distinct folder totals account for overlap, exclusions and skipped collections', () => {
  const data = {
    folders: ['A', 'B', 'C', 'D'],
    suggestions: [
      { folders: ['A', 'B'] },
      { folders: ['B', 'C'] },
      { folders: ['C', 'D'], group: { action: 'dismiss' } }
    ]
  };
  const groups = reportGroups(data, []);
  data.overview = 'A looks related to B.';
  assert.equal(overviewLead(data, groups), 'I see 2 collections across 3 of 4 listed folders.');
  groups[0].group = { folders: ['A', 'D'], collection_id: 'kept' };
  assert.match(overviewLead(data, groups), /across 4 of 4/);
});
