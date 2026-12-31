import test from 'node:test';
import assert from 'node:assert/strict';
import { guideExport, titleProblem } from './documents-guide.js';

test('a guide holds six sections and a new one needs its own plain title', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    title: `S${i}`,
    body: 'Keep.',
    checked: true
  }));
  assert.match(guideExport(rows).error, /up to 6/);
  rows[0].checked = false;
  assert.ok(guideExport(rows).text);
  assert.equal(titleProblem('Invoices', ['Mixes']), '');
  assert.match(titleProblem('mixes', ['Mixes']), /already/);
  for (const bad of [
    '',
    '  ',
    'a/b',
    'x'.repeat(81),
    'Taxes: 2026',
    'Records (Notes.md)',
    'studio.example'
  ])
    assert.ok(titleProblem(bad, []));
});

test('the BASE.md preview and start section use only checked guidance', () => {
  const rows = [
    { title: 'Private', body: 'Omit me', checked: false },
    { title: 'Audio & video', body: '- Check *versions*\n## Original', checked: true }
  ];
  assert.equal(
    guideExport(rows).text,
    '# Base guide · Documents\n\nHow to handle the selected folders in Documents.\n\n## Projects\n\n### Audio \\& video\n\n\\- Check \\*versions\\* \\#\\# Original\n\n## Start with Audio \\& video\n\nReview this guidance before changing related files.\n'
  );
  rows[1].checked = false;
  assert.match(guideExport(rows).error, /Choose/);
});
test('each selected section must fit the Base reader without truncating edits', () => {
  const row = { title: 'Records', checked: true, body: '\n ' };
  assert.match(guideExport([row]).error, /Records/);
  row.body = '🌱'.repeat(240);
  assert.ok(guideExport([row]).text);
  row.body += '!';
  assert.match(guideExport([row]).error, /240/);
});

test('reopening a guide preserves the approved overview, links and starting section', () => {
  const original = {
    name: 'Documents',
    scope: 'context',
    overview: 'Studio projects',
    projects: [
      { title: 'Tools', description: 'Keep presets.' },
      { title: 'Notes', description: 'Read first.' }
    ],
    connections: 'Notes describe the tools.',
    first: 2,
    reason: 'Check notes before editing.'
  };
  const rows = original.projects.map(p => ({ title: p.title, body: p.description, checked: true }));
  assert.deepEqual(guideExport(rows, original).guide, original);
  rows[1].checked = false;
  const update = guideExport(rows, original);
  assert.equal(update.guide.first, 1);
  assert.doesNotMatch(update.text, /Notes|How they connect|Check notes/);
  assert.match(update.text, /## Start with Tools/);
});
