import test from 'node:test';
import assert from 'node:assert/strict';
import { baseKind, roomHTML, studyObjects } from './base-room.js';

test('only a verified current group gets Base landmarks', () => {
  const group = { id: 'one', name: 'Travel', kind: 'group' };
  const page = { membersPanel: { group }, interestBase: true };
  const c = { page, workspaceId: () => 'one' };
  for (const kind of ['', 'provider', 'documents']) {
    group.navigation_kind = kind;
    assert.equal(baseKind(c), '');
  }
  group.navigation_kind = 'base';
  assert.equal(baseKind(c), 'study');
  page.interestBase = false;
  assert.equal(baseKind(c), '');
  group.navigation_kind = 'music';
  assert.equal(baseKind(c), 'studio');
  page.membersPanel.readFailed = true;
  assert.equal(baseKind(c), '');
  page.membersPanel.readFailed = false;
  group.id = 'two';
  assert.equal(baseKind(c), '');
});

test('every object has a text control, even without matching artwork', () => {
  const options = { objects: studyObjects, title: 'Study', art: '', actions: '' };
  for (const markers of [true, false]) {
    const html = roomHTML({ ...options, markers });
    for (const [key] of studyObjects) {
      assert.ok(html.includes('link-' + key));
      assert.equal(html.includes('spot-' + key), markers);
    }
  }
});
