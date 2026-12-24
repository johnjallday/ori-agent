import test from 'node:test';
import assert from 'node:assert/strict';
import { otherPlaces, pressWords } from './team-report.js';
import { teamReportItems } from './personal-assistant-home.js';
import { assistantPanelOpenIntent } from './personal-assistant-panel.js';
import {
  renderWorkspaceUpdateMapMarkers,
  renderWorkspaceUpdateSignals,
  safeSignalRoute,
  teamReportSignal,
  workspaceUpdateBadgeText
} from './workspace-update-signals.js';

test('every place without a row is said once, by what became of it', () => {
  const place = (workspace_id, state) => ({ workspace_id, state });
  const said = otherPlaces({
    rows: [{ workspace_id: 'beats' }],
    more: [{ workspace_id: 'code' }],
    places: [
      place('beats', 'done'),
      place('code', 'done'),
      place('downloads', 'done'),
      place('music', 'failed'),
      place('notes', 'model_changed'),
      place('photos', 'not_looked'),
      place('films', 'looking'),
      place('vault', 'left_out')
    ]
  });
  const ids = Object.fromEntries(
    Object.entries(said).map(([kind, rows]) => [kind, rows.map(row => row.workspace_id)])
  );
  assert.deepEqual(ids, {
    quiet: ['downloads'],
    unfinished: ['music', 'notes'],
    waiting: ['photos'],
    looking: ['films'],
    leftOut: ['vault']
  });
  assert.deepEqual(otherPlaces({}).quiet, []);
});

test('a press lists what it installs and who it hires, and nothing empty', () => {
  const said = pressWords({
    steps: ['Make Beats a group'],
    installs: ['Ori REAPER 0.15.0'],
    hires: []
  });
  assert.deepEqual(said, [
    { title: 'This press', items: ['Make Beats a group'] },
    { title: 'Installs', items: ['Ori REAPER 0.15.0'] }
  ]);
  assert.deepEqual(pressWords(undefined), []);
});

test('Today keeps the places of the report under its one row', () => {
  const item = id => ({ kind: 'folder_agent_report', folder_agent: { workspace_id: id } });
  const row = { kind: 'team_report', team_report: { workspaces: ['a', 'b'] } };
  const { covered, others, row: found } = teamReportItems([row, item('b'), item('c'), item('a')]);
  assert.equal(found, row);
  assert.deepEqual(
    covered.map(i => i.folder_agent.workspace_id),
    ['b', 'a']
  );
  assert.deepEqual(others, [row, item('c')]);
  assert.deepEqual(teamReportItems([item('a')]), { row: null, covered: [], others: [item('a')] });
  assert.equal(teamReportItems(null).row, null);
});

test('My HQ says Read new message, and leads to that message alone', () => {
  const view = teamReportSignal('hq');
  assert.match(renderWorkspaceUpdateMapMarkers(view), /Read new message/);
  assert.match(
    renderWorkspaceUpdateMapMarkers(view),
    /data-map-update-route="\/\?panel=team-report"/
  );
  assert.match(renderWorkspaceUpdateSignals(view), /href="\/\?panel=team-report"/);
  assert.equal(workspaceUpdateBadgeText({ state: 'ready' }, [view]), 'New message');
  for (const route of ['//evil.test', '/?panel=team-report&x=1', 'javascript:alert(1)', undefined])
    assert.equal(safeSignalRoute(view, { kind: 'team_report', route }), '');
  assert.equal(safeSignalRoute(view, { kind: 'welcome', route: '/?panel=team-report' }), '');
});

test('the message’s link opens the drawer on Home and nowhere else', () => {
  assert.deepEqual(assistantPanelOpenIntent('?panel=team-report', true), {
    requestedOpen: true,
    restoreAllowed: true,
    revealToday: false,
    consumes: 'team-report'
  });
  assert.equal(
    assistantPanelOpenIntent('?panel=team-report', false, '/workspaces/x').requestedOpen,
    false
  );
});
