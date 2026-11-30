import assert from 'node:assert/strict';
import test from 'node:test';
import { checklistItems } from './quick-note-checklist.js';
import { lineToTodo } from './quick-note-reader.js';

test('checklist offsets distinguish duplicates and preserve code, Unicode, and CRLF', () => {
  const text =
    '🌲 prose\r\n  * [ ] repeat  \r\n~~~md\n```\n+ [ ] example\n~~~\n2) [X] repeat\r\n- [ ]   ';
  const items = checklistItems(text);
  assert.deepEqual(
    items.map(({ label, checked }) => [label, checked]),
    [
      ['repeat', false],
      ['repeat', true]
    ]
  );
  const { marker } = items[1];
  assert.equal(
    text.slice(0, marker) + ' ' + text.slice(marker + 1),
    text.replace('2) [X]', '2) [ ]')
  );
});

test('convert the caret line without retyping prose, doubling a bullet or closing a to-do', () => {
  const text = 'keep\n  * Buy mac mini\n- [x] Done';
  const edit = lineToTodo(text, 13);
  assert.equal(
    text.slice(0, edit.start) + edit.replacement + text.slice(edit.end),
    'keep\n  - [ ] Buy mac mini\n- [x] Done'
  );
  assert.equal(lineToTodo(text, text.length), null);
  assert.equal(lineToTodo(' \n', 0), null);
});
