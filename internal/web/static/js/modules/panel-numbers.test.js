import test from 'node:test';
import assert from 'node:assert/strict';
import { numberPanels, panelName } from './panel-numbers.js';

function panel(text, hidden = false) {
  const index = { textContent: text };
  return { hidden, querySelector: () => index, index };
}

test('the shown panels are numbered in order and none is skipped (B13)', () => {
  const panels = [
    panel('01 / ROSTER'),
    panel('02 / PROGRESSION'),
    panel('03 / PROJECTS'),
    panel('04 / LEARNING'),
    panel('05 / PROFILE', true),
    panel('06 / FOLDERS'),
    panel('07 / SAMPLE LIBRARY', true),
    panel('08 / SUGGESTIONS')
  ];
  const root = { querySelectorAll: () => panels };
  assert.equal(numberPanels(root), 6);
  assert.deepEqual(
    panels.filter(p => !p.hidden).map(p => p.index.textContent),
    [
      '01 / ROSTER',
      '02 / PROGRESSION',
      '03 / PROJECTS',
      '04 / LEARNING',
      '05 / FOLDERS',
      '06 / SUGGESTIONS'
    ]
  );
  // A panel that appears later takes its place, and the rest move up.
  panels[4].hidden = false;
  numberPanels(root);
  assert.equal(panels[4].index.textContent, '05 / PROFILE');
  assert.equal(panels[5].index.textContent, '06 / FOLDERS');
  assert.equal(panels[7].index.textContent, '07 / SUGGESTIONS');
});

test('a name keeps its words and loses only the number', () => {
  assert.equal(panelName('07 / SAMPLE LIBRARY'), 'SAMPLE LIBRARY');
  assert.equal(panelName('FOLDERS'), 'FOLDERS');
  assert.equal(numberPanels(null), 0);
});
