import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checklistReceipt } from './quick-note-checklist.js';

test('only nonempty checklist lines earn the explanation, even without tab storage', () => {
  const saved = 'Saved to My Notes → Inbox.';
  for (const text of [
    'ordinary note',
    'syntax: - [ ] example',
    '- [ ]   ',
    '```md\n- [ ] example\n```'
  ]) {
    assert.equal(checklistReceipt(saved, text), saved);
  }
  assert.match(
    checklistReceipt(saved, 'Things to do:\n  * [ ] Book tickets'),
    /Saved to My Notes → Inbox\. This is a note\./
  );
  assert.equal(checklistReceipt(saved, '- [ ] Next one'), saved);
});
