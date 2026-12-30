import test from 'node:test';
import assert from 'node:assert/strict';
import { guideExport } from './documents-guide.js';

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
