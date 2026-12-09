import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectLibraryPanel, setupLineView, songSetupReview } from './project-library.js';

// The Songs dialog is the Home's one list of songs. The count of songs with a
// workspace and the button that reviews setting up the rest together live in
// it, as one line; no second page lists the songs.

const musicHome = {
  is_station: true,
  home_provider_id: 'music-project-management',
  declaration: { id: 'music-producer-assistant' }
};

test('the line counts the songs on the map and its one button says "Put on the map"', () => {
  assert.deepEqual(setupLineView({ kept: 8, linked: 1 }), {
    visible: true,
    text: '1 of 8 on the map.',
    button: 'Put all on the map',
    disabled: false
  });
  // "N of M on the map." stays word for word: the plugin's page prints it too.
  assert.equal(setupLineView({ kept: 8, linked: 0 }).text, '0 of 8 on the map.');
  // Ticked songs are the ones taken.
  assert.equal(
    setupLineView({ kept: 8, linked: 0, selected: 3, ticked: 3 }).button,
    'Put 3 on the map'
  );
  // Ticks that the review cannot take leave nothing to press.
  assert.deepEqual(setupLineView({ kept: 8, linked: 2, selected: 2, ticked: 0 }), {
    visible: true,
    text: '2 of 8 on the map.',
    button: 'Put 0 on the map',
    disabled: true
  });
  // Only songs no app on the Base opens are left (the summary's whole-shelf
  // count says none can go): the button reviews assistants, never a dead end.
  assert.equal(
    setupLineView({ kept: 8, linked: 7, toSetUp: 0 }).button,
    'Review workspace assistants'
  );
  assert.equal(setupLineView({ kept: 8, linked: 7, toSetUp: 1 }).button, 'Put all on the map');
  assert.equal(setupLineView({ kept: 8, linked: 7 }).button, 'Put all on the map');
  // Every song has a workspace: what is left to review is their assistants.
  assert.deepEqual(setupLineView({ kept: 8, linked: 8 }), {
    visible: true,
    text: 'All 8 on the map.',
    button: 'Review workspace assistants',
    disabled: false
  });
  // A read-only Home keeps the count and offers nothing to press.
  assert.deepEqual(setupLineView({ kept: 8, linked: 1, readOnly: true }), {
    visible: true,
    text: '1 of 8 on the map.',
    button: '',
    disabled: false
  });
});

test('the line stays hidden until both counts are known and there is a song', () => {
  for (const counts of [
    {},
    { kept: 0, linked: 0 },
    { kept: 8 },
    { kept: 8, linked: null },
    { linked: 2 },
    { kept: '8', linked: 1 },
    { kept: 8, linked: -1 }
  ])
    assert.equal(setupLineView(counts).visible, false, JSON.stringify(counts));
});

test('several songs of a music Home, and any song of a marked Home, get the full review', () => {
  assert.equal(songSetupReview({ entryID: '', musicHandoff: true }), true);
  assert.equal(songSetupReview({ entryID: 'song-1', musicHandoff: true }), false);
  assert.equal(songSetupReview({ entryID: 'song-1', musicHandoff: true, songSetup: true }), true);
  assert.equal(songSetupReview({ entryID: '', songSetup: true }), true);
  // Another kind of Home keeps the plain review, one project or many.
  assert.equal(songSetupReview({ entryID: '' }), false);
  assert.equal(songSetupReview({ entryID: 'project-1' }), false);
});

function dialogPanel(t, { program = musicHome, surface = 'songs', songSetup = false } = {}) {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  const elements = {
    projectLibrarySetupLine: { hidden: true },
    projectLibrarySetupLineText: { textContent: '' },
    projectLibrarySetupStart: { hidden: true, textContent: '' },
    projectLibraryContent: { hidden: false }
  };
  globalThis.document = {
    getElementById: id => elements[id] || null,
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const panel = new ProjectLibraryPanel({ workspaceId: 'home', program, surface, songSetup });
  panel.state = { provider_read_only: false };
  panel.summary = { kept: 8 };
  const asked = [];
  panel.request = async path => {
    asked.push(path);
    return { total: 1, rows: [] };
  };
  return { panel, elements, asked };
}

test('a music Home’s dialog reads how many songs have a workspace and draws the line', async t => {
  const { panel, elements, asked } = dialogPanel(t);
  await panel.loadLinkedCount();
  panel.renderSetupLine();
  assert.deepEqual(asked, ['/projects?connection=connected&page_size=1']);
  assert.equal(elements.projectLibrarySetupLine.hidden, false);
  assert.equal(elements.projectLibrarySetupLineText.textContent, '1 of 8 on the map.');
  assert.equal(elements.projectLibrarySetupStart.textContent, 'Put all on the map');
  assert.equal(elements.projectLibrarySetupStart.hidden, false);
});

test('ticking songs makes the one button take them, and a song no app opens is not counted', async t => {
  const { panel, elements } = dialogPanel(t);
  await panel.loadLinkedCount();
  panel.projectApp = { name: 'REAPER', format: 'reaper' };
  const rows = [
    { id: 'a', name: 'Album-1', connection: 'catalog_only', format: 'reaper' },
    { id: 'b', name: 'Album-2', connection: 'catalog_only', format: 'reaper' },
    { id: 'c', name: 'Logic Sketch', connection: 'catalog_only', format: 'logic' },
    { id: 'd', name: 'On the map', connection: 'connected', format: 'reaper' }
  ];
  for (const row of rows) {
    panel.selectedProjects.add(row.id);
    panel.selectedRows.set(row.id, row);
  }
  panel.renderSetupLine();
  assert.equal(elements.projectLibrarySetupStart.textContent, 'Put 2 on the map');
  assert.equal(elements.projectLibrarySetupStart.disabled, false);
  // The review gets every ticked song not on the map; it names the one it leaves out.
  assert.deepEqual(panel.queueIds(), ['a', 'b', 'c']);
});

test('the line steps aside with the list, and a read-only Home has no button', async t => {
  const { panel, elements } = dialogPanel(t);
  await panel.loadLinkedCount();
  elements.projectLibraryContent.hidden = true;
  panel.renderSetupLine();
  assert.equal(elements.projectLibrarySetupLine.hidden, true);

  elements.projectLibraryContent.hidden = false;
  panel.tagRound = { open: true };
  panel.renderSetupLine();
  assert.equal(elements.projectLibrarySetupLine.hidden, true, 'a tagging round has the list aside');

  panel.tagRound = null;
  panel.state = { provider_read_only: true };
  panel.renderSetupLine();
  assert.equal(elements.projectLibrarySetupLine.hidden, false);
  assert.equal(elements.projectLibrarySetupStart.hidden, true);
});

test('a read that fails leaves the line hidden and the list alone', async t => {
  const { panel, elements } = dialogPanel(t);
  panel.request = async () => {
    throw new Error('offline');
  };
  await panel.loadLinkedCount();
  panel.renderSetupLine();
  assert.equal(panel.linkedCount, null);
  assert.equal(elements.projectLibrarySetupLine.hidden, true);
});

test('another kind of Home, and Team and settings, ask for nothing and draw no line', async t => {
  const other = dialogPanel(t, { program: { is_station: true, home_provider_id: 'another' } });
  await other.panel.loadLinkedCount();
  other.panel.renderSetupLine();
  assert.deepEqual(other.asked, []);
  assert.equal(other.elements.projectLibrarySetupLine.hidden, true);

  const folders = dialogPanel(t, { surface: 'folders' });
  await folders.panel.loadLinkedCount();
  folders.panel.renderSetupLine();
  assert.deepEqual(folders.asked, []);
  assert.equal(folders.elements.projectLibrarySetupLine.hidden, true);
});

// The tools review is a page-level pop-up. A modal dialog would keep it out
// of reach, so the Songs dialog steps aside for it and comes back.
function fakeDialog() {
  const dialog = { open: true, dataset: {}, events: [] };
  dialog.close = () => {
    dialog.open = false;
    dialog.events.push('close');
  };
  dialog.showModal = () => {
    dialog.open = true;
    dialog.events.push('showModal');
  };
  return dialog;
}

test('the dialog steps aside for the tools review and comes back modal', async t => {
  const { panel } = dialogPanel(t);
  const dialog = (panel.dialog = fakeDialog());
  const seen = [];
  const outcome = await panel.reviewToolsBesideDialog(
    { quest_id: 'q' },
    { canSkip: true },
    (offer, options) => {
      seen.push({ offer, options, open: dialog.open, mark: dialog.dataset.steppedAside });
      return 'continue';
    }
  );
  assert.equal(outcome, 'continue');
  assert.deepEqual(seen, [
    { offer: { quest_id: 'q' }, options: { canSkip: true }, open: false, mark: '1' }
  ]);
  assert.deepEqual(dialog.events, ['close', 'showModal']);
  assert.equal(dialog.open, true);
  assert.equal('steppedAside' in dialog.dataset, false);
});

test('a tools review that fails still brings the dialog back', async t => {
  const { panel } = dialogPanel(t);
  const dialog = (panel.dialog = fakeDialog());
  await assert.rejects(
    panel.reviewToolsBesideDialog({}, {}, async () => {
      throw new Error('The tools review could not open. Nothing was installed.');
    }),
    /Nothing was installed/
  );
  assert.equal(dialog.open, true);
  assert.equal('steppedAside' in dialog.dataset, false);
});

test('a dialog that was not open is left as it was', async t => {
  const { panel } = dialogPanel(t);
  const dialog = (panel.dialog = fakeDialog());
  dialog.open = false;
  assert.equal(await panel.reviewToolsBesideDialog({}, {}, async () => 'cancel'), 'cancel');
  assert.deepEqual(dialog.events, []);
  assert.equal(dialog.open, false);
});

test('the page’s song setup mark is the only thing the list keeps from it', t => {
  assert.equal(dialogPanel(t).panel.songSetup, false);
  assert.equal(dialogPanel(t, { songSetup: true }).panel.songSetup, true);
  assert.equal('shelfView' in dialogPanel(t).panel, false);
});
