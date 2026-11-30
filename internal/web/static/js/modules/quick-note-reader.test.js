import assert from 'node:assert/strict';
import test from 'node:test';
import { lineToTodo } from './quick-note-reader.js';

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
