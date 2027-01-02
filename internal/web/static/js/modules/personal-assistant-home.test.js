import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  backupCoverageControls,
  declineBackupCoverage,
  dismissSecondBrainWeek,
  dismissSecondBrainNudge,
  secondBrainRefresher,
  MEETING_BADGES,
  meetingsSectionView,
  modelUnavailableBanner,
  needsHireBanner,
  partialTodaySummary,
  personalAssistantLauncherCue,
  personalAssistantLauncherCueTone,
  personalAssistantTodayView,
  progressRowText,
  progressRowVisible,
  resumeWorkspaceBuild,
  revealFolderReview,
  safeTodayRoute,
  specialistSetupView,
  studioSectionView,
  todayStripView,
  todayLabel,
  todaySectionItems,
  discardWorkspaceBuild,
  todayThreeSectionView,
  todaySectionRows
} from './personal-assistant-home.js';

test('folder blocker reveals and focuses exactly its Home card with Needs you folded', async () => {
  let expanded = false;
  const calls = [];
  const card = { hidden: false, focus: () => calls.push('focus') };
  const win = {
    PersonalAssistantFolder: {
      showHomeReview: async id => {
        calls.push(id);
        return true;
      },
      current: () => ({ id: 'offer-5' })
    },
    document: { getElementById: () => card },
    PersonalAssistantToday: {
      reveal: (reason, options) => {
        assert.equal(reason, 'folder-review');
        assert.equal(options.item, card);
        expanded = true;
        return true;
      }
    }
  };
  assert.equal(await revealFolderReview('offer-5', () => true, win), true);
  assert.equal(expanded, true);
  assert.equal(card.tabIndex, -1);
  assert.deepEqual(calls, ['offer-5', 'focus']);
  expanded = false;
  assert.equal(await revealFolderReview('other', () => true, win), false);
  assert.equal(await revealFolderReview('offer-5', () => false, win), false);
  assert.equal(expanded, false);
  win.PersonalAssistantFolder.current = () => ({ id: 'offer-5', conversation_id: 'chat' });
  assert.equal(await revealFolderReview('offer-5', () => true, win), false);
});

test('a requested project review in a workspace drawer is revealed in the thread', async () => {
  const calls = [];
  const card = { dataset: { placement: 'thread' }, focus: () => calls.push('focus') };
  const win = {
    PersonalAssistantFolder: {
      showHomeReview: async () => true,
      current: () => ({ id: 'project' })
    },
    document: { getElementById: () => card },
    PersonalAssistantTranscript: {
      revealControl: (item, atStart) => {
        assert.equal(item, card);
        assert.equal(atStart, true);
        calls.push('reveal');
      }
    }
  };
  assert.equal(await revealFolderReview('project', () => true, win), true);
  assert.deepEqual(calls, ['reveal', 'focus']);
});

test('partial assistant requests retain canonical identity and deduplicate only within an owner', () => {
  const item = {
    id: 'same',
    kind: 'ticket',
    title: 'Respond',
    route: '/workspaces/hq?ticket=same',
    ref: { workspace_id: 'hq', entity_type: 'task', entity_id: 'same' }
  };
  const section = {
    health: { status: 'unavailable' },
    items: [
      item,
      { ...item, kind: 'brief' },
      { ...item, ref: { ...item.ref, workspace_id: 'other' } }
    ]
  };
  const rows = todaySectionItems(section);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].ref, item.ref);
  assert.equal(rows[0].route, item.route);
  assert.equal(
    todaySectionRows(section).length,
    4,
    'legacy rows retain verified facts with a warning'
  );
});

test('backup needs-you stays one grounded link with an independent incomplete-source footer', () => {
  const item = {
    id: 'backup_observation:ws:gen',
    kind: 'backup_observation',
    title: 'Review stale stored backup evidence',
    detail: 'Stored metadata, not proof of backup success or recovery.',
    route: '/workspaces/ws?panel=backup-recovery&tab=overview',
    ref: { workspace_id: 'ws', entity_type: 'backup_observation', entity_id: 'gen' }
  };
  const view = todayThreeSectionView({
    needs_you: { health: { status: 'partial' }, items: [item, { ...item }] },
    unavailable_sources: ['Backup & Recovery', 'Backup & Recovery']
  });
  assert.equal(view.needs.length, 1);
  assert.equal(view.needs[0].route, item.route);
  assert.equal(view.footer, "Couldn't read: Backup & Recovery.");
  assert.ok(!('actions' in view.needs[0]));
  const rows = todaySectionRows({ health: { status: 'partial' }, items: [item] });
  assert.ok(rows[0].title.includes('grounded'));
  assert.ok(!rows[0].title.includes('verified'));
});

test('an unfinished build keeps its id and only the controls Today knows', () => {
  const [build, other] = todaySectionItems({
    items: [
      {
        id: 'build-1',
        kind: 'workspace_build',
        title: 'Finish building Newsletter Desk',
        version: 4,
        actions: ['resume', 'discard', 'delete_everything']
      },
      { id: 'o1', kind: 'folder_offer', title: 'Look at Documents', actions: ['resume'] }
    ]
  });
  assert.equal(build.id, 'build-1');
  assert.deepEqual(build.actions, ['resume', 'discard']);
  assert.equal(build.version, 4);
  assert.equal('actions' in other, false, 'other rows stay links');
  assert.equal(other.id, 'o1');
});

test('Discard names the build version the row carried', async () => {
  let sent;
  const ok = await discardWorkspaceBuild(
    'build-1',
    null,
    4,
    async (url, init) => {
      sent = { url, body: JSON.parse(init.body) };
      return { ok: true };
    },
    () => {}
  );
  assert.equal(ok, true);
  assert.match(sent.url, /build-sessions\/build-1\/abandon$/);
  assert.deepEqual(sent.body, { version: 4 });
});

test('the protection line offers Check protection and a quiet Not now, nothing else', () => {
  const [line] = todaySectionItems({
    items: [
      {
        id: 'backup-coverage',
        kind: 'backup_coverage',
        title: '1 project folder has no backup Ori can see',
        detail: 'Song 1',
        attribution: 'Backup & Recovery',
        route: '/?create=1&blueprint=backup-and-recovery',
        actions: ['not_now', 'start_backup'],
        ref: { workspace_id: 'hq', entity_type: 'backup_coverage', entity_id: 'adopted_folders' }
      }
    ]
  });
  assert.deepEqual(line.actions, ['not_now']);
  assert.equal(line.attribution, 'Backup & Recovery');
  assert.deepEqual(backupCoverageControls(line), [
    {
      kind: 'link',
      label: 'Check protection',
      href: '/?create=1&blueprint=backup-and-recovery',
      primary: true
    },
    { kind: 'button', label: 'Not now', action: 'not_now', primary: false }
  ]);
  const [unsafe] = todaySectionItems({
    items: [{ kind: 'backup_coverage', title: 'x', route: 'https://elsewhere.example' }]
  });
  assert.deepEqual(backupCoverageControls(unsafe), [], 'no foreign route and no unlisted control');
});

test('Not now posts no data and reports only success', async () => {
  const calls = [];
  const ok = await declineBackupCoverage(async (url, init) => {
    calls.push({ url, init });
    return { ok: true };
  });
  assert.equal(ok, true);
  assert.equal(calls[0].url, '/api/personal-assistant/today/backup-coverage/decline');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, '{}');
  assert.equal(await declineBackupCoverage(async () => ({ ok: false })), false);
  assert.equal(
    await declineBackupCoverage(async () => {
      throw new Error('offline');
    }),
    false
  );
});

test('the first-week recap keeps its route to My Notes Inbox and only a Dismiss', () => {
  const [recap, other] = todaySectionItems({
    items: [
      {
        id: 'second-brain-week-20261108',
        kind: 'second_brain_week',
        title: 'This week your notes gained 4 facts, 2 people, 1 project and 5 captures.',
        route: '/my-notes?view=inbox',
        actions: ['dismiss', 'delete_everything']
      },
      {
        id: 'second-brain-written-1',
        kind: 'second_brain_written',
        title: 'Ori added a person',
        actions: ['dismiss']
      }
    ]
  });
  assert.deepEqual(recap.actions, ['dismiss'], 'an unlisted control is dropped');
  assert.equal(recap.route, '/my-notes?view=inbox');
  assert.equal(other.actions, undefined, 'only the recap has a Dismiss');
});

test('the notes ask row keeps its route to the ask', () => {
  const [ask] = todaySectionItems({
    items: [
      {
        id: 'second-brain-ask',
        kind: 'second_brain_ask',
        title: 'Set up your notes',
        route: '/my-notes'
      }
    ]
  });
  assert.equal(ask.kind, 'second_brain_ask');
  assert.equal(ask.title, 'Set up your notes');
  assert.equal(ask.route, '/my-notes');
  assert.equal(ask.actions, undefined, 'the row has no controls of its own');
});

test('Dismiss on the recap posts a request id and reports only success', async () => {
  const calls = [];
  const ok = await dismissSecondBrainWeek(async (url, init) => {
    calls.push({ url, init });
    return { ok: true };
  });
  assert.equal(ok, true);
  assert.equal(calls[0].url, '/api/personal-assistant/second-brain/week/dismiss');
  assert.equal(calls[0].init.method, 'POST');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(Object.keys(body), ['request_id']);
  assert.match(body.request_id, /^week-[A-Za-z0-9-]{8,}$/);
  assert.equal(await dismissSecondBrainWeek(async () => ({ ok: false })), false);
  assert.equal(
    await dismissSecondBrainWeek(async () => {
      throw new Error('offline');
    }),
    false
  );
});

test('Resume opens the dialog in build mode, or goes Home where the dialog is', () => {
  const opened = [];
  const withDialog = {
    sessionManager: { showAddWorkspaceModal: options => opened.push(options) },
    document: { getElementById: id => (id === 'addFolderModal' ? {} : null) },
    PersonalAssistantPanel: { close() {} },
    location: { href: '/agents' }
  };
  assert.equal(resumeWorkspaceBuild(withDialog), 'opened');
  assert.deepEqual(opened, [{ entryPoint: 'personal_assistant_ask', buildResume: true }]);

  const withoutDialog = { document: { getElementById: () => null }, location: { href: '/agents' } };
  assert.equal(resumeWorkspaceBuild(withoutDialog), 'navigated');
  assert.equal(withoutDialog.location.href, '/?build=resume');
});

test('three Today sections hide empty rows and report unavailable sources only once in the footer', () => {
  assert.equal(todayLabel('waiting_for_choice'), 'Waiting for your choice');
  assert.equal(todayLabel('future_status'), 'Future status');
  assert.deepEqual(todaySectionItems({ health: { status: 'unavailable' }, items: [] }), []);
  const view = todayThreeSectionView({
    working_on: {
      items: [
        {
          kind: 'hq_status',
          title: 'Personal HQ',
          detail: 'waiting_for_choice',
          route: '/workspaces/my-hq'
        }
      ]
    },
    needs_you: { items: [] },
    done: { items: [] },
    unavailable_sources: ['follow-ups', 'follow-ups', 'decisions']
  });
  assert.equal(view.working[0].detail, 'Waiting for your choice');
  assert.deepEqual(view.needs, []);
  assert.equal(view.footer, "Couldn't read: follow-ups, decisions.");
  // The HQ's own status line is listed under Working on but is not work.
  assert.equal(view.inProgress, 0);
  assert.equal(view.doneToday, 0);
});

test('the progress row counts work in progress and what was done today', () => {
  const now = new Date(2026, 9, 7, 15, 0, 0);
  const at = (day, hour) => new Date(2026, 9, day, hour, 0, 0).toISOString();
  const view = todayThreeSectionView(
    {
      working_on: {
        items: [
          { kind: 'hq_status', title: 'My HQ' },
          { kind: 'folder_workspace', title: 'Song Sketches' },
          { kind: 'janitor_work', title: 'File Janitor' }
        ]
      },
      done: {
        items: [
          { kind: 'task_result', title: 'Sorted Samples', source_at: at(7, 9) },
          { kind: 'task_result', title: 'Drafted a reply', source_at: at(7, 14) },
          // Done keeps a week of results; yesterday's is not "done today".
          { kind: 'task_result', title: 'Last night', source_at: at(6, 23) },
          { kind: 'hq_setup', title: 'Set up My HQ', source_at: '0001-01-01T00:00:00Z' },
          { kind: 'follow_up', title: 'No timestamp' }
        ]
      }
    },
    now
  );
  assert.equal(view.inProgress, 2);
  assert.equal(view.doneToday, 2);
  assert.equal(view.done.length, 5, 'the Done list itself still shows every item');
  assert.equal(progressRowText(view.inProgress, view.doneToday), '2 in progress · 2 done today');

  assert.equal(progressRowText(0, 0), '0 in progress · 0 done today');
  assert.equal(progressRowText(1, 12), '1 in progress · 12 done today');
  assert.equal(progressRowText(undefined, -3), '0 in progress · 0 done today');
});

test('the progress row is hidden only when there is no work, nothing done today and no meetings', () => {
  assert.equal(progressRowVisible({ working: 0, done: 0, meetings: false }), false);
  assert.equal(progressRowVisible({ working: 1, done: 0, meetings: false }), true);
  assert.equal(progressRowVisible({ working: 0, done: 3, meetings: false }), true);
  // Today's meetings are listed under Working on, so the row still expands.
  assert.equal(progressRowVisible({ working: 0, done: 0, meetings: true }), true);
});

test('the strip reads "Needs you · N" or "Today", and shows only when there is something (FR12, FR16)', () => {
  assert.deepEqual(todayStripView({ count: 2, hasBrief: true, hasProgress: true }), {
    visible: true,
    label: 'Needs you · 2',
    expanded: false,
    sectionsHidden: true,
    toggleLabel: 'Show'
  });
  assert.deepEqual(todayStripView({ count: 1, expanded: true }), {
    visible: true,
    label: 'Needs you · 1',
    expanded: true,
    sectionsHidden: false,
    toggleLabel: 'Hide'
  });
  // Nothing needs the user: a brief row or a progress row is still worth a line.
  assert.equal(todayStripView({ hasBrief: true }).label, 'Today');
  assert.equal(todayStripView({ hasProgress: true }).label, 'Today');
  assert.equal(todayStripView({ count: 0, hasBrief: true }).visible, true);
  // Nothing at all: no strip, and nothing under it shows either.
  for (const empty of [{}, { count: 0 }, { count: -1 }, { count: 'x' }, undefined]) {
    const view = todayStripView(empty);
    assert.equal(view.visible, false);
    assert.equal(view.label, '');
    assert.equal(view.sectionsHidden, true);
  }
  assert.equal(todayStripView({ expanded: true }).expanded, false);
  // Unreadable sources keep a line, which says so: folded is never an all-clear.
  assert.equal(todayStripView({ unavailable: true }).label, 'Today · sources unavailable');
  assert.equal(
    todayStripView({ count: 3, unavailable: true }).label,
    'Needs you · 3 · sources unavailable'
  );
  assert.equal(todayStripView({ count: 2.7 }).label, 'Needs you · 2');
});

test('the strip is one control in the Today frame, wired to the sections it folds', () => {
  const template = readFileSync(
    new URL('../../../templates/components/personal-assistant-today.tmpl', import.meta.url),
    'utf8'
  );
  assert.match(
    template,
    /id="personalAssistantTodayStripToggle"[^>]*aria-expanded="false"[^>]*aria-controls="personalAssistantTodaySections"/
  );
  assert.match(template, /id="personalAssistantTodayStripText"/);
  assert.doesNotMatch(template, /id="personalAssistantSummary/);
  // The strip comes before what it stands for, after the banner.
  assert.ok(
    template.indexOf('id="personalAssistantTodayBanner"') <
      template.indexOf('id="personalAssistantTodayStrip"')
  );
  assert.ok(
    template.indexOf('id="personalAssistantTodayStrip"') <
      template.indexOf('id="personalAssistantTodaySections"')
  );
});

test('the strip folds on every opening, and only this tab opens it by itself (FR13, FR14)', () => {
  const home = readFileSync(new URL('./personal-assistant-home.js', import.meta.url), 'utf8');
  // Opening the drawer folds it, unless a reveal waited for that opening or the
  // opening came from a link to what needs the user (`/?panel=today`). Opening
  // a drawer that is already open changes nothing.
  assert.match(
    home,
    /addEventListener\('personal-assistant:opened', event => \{\s*if \(event\.detail\?\.reopened === true\) return;/
  );
  assert.match(home, /setStripExpanded\(state\.revealOnOpen \|\| requested\);/);
  // Today may load after the drawer opened from the link: it asks then too.
  assert.match(
    home,
    /if \(window\.PersonalAssistantPanel\?\.todayRequested\?\.\(\) === true\) setStripExpanded\(true\);/
  );
  // Show and Hide only flip it; nothing else closes it while the drawer is open.
  assert.match(home, /setStripExpanded\(!state\.stripExpanded\)/);
  assert.doesNotMatch(home, /personal-assistant:sent/);
  // An arriving item opens it only through the per-tab claim record.
  assert.match(home, /if \(key && !takeNeedsReveal\(key\)\) return false;/);
  assert.match(home, /reveal\('report', \{ key: reportRevealKey\(card\), item: card \}\)/);
  assert.match(home, /revealOwnReports\(list\);/);
  // The old fold is gone: one fold mechanism, and no slot under the line.
  for (const gone of [
    'summaryStripView',
    'todayFolded',
    'foldedNeedsSlot',
    'needsHost',
    'NeedsFolded'
  ])
    assert.doesNotMatch(home, new RegExp(gone), gone);
  // The count is what Needs you holds: cards, reports and the queue.
  assert.match(home, /const count = cards \+ reported \+ queued;/);
});

test('Today view distinguishes active, paused, partial, no-model, empty, and fatal states', () => {
  assert.equal(personalAssistantTodayView({ state: 'active' }).active, true);
  assert.equal(personalAssistantTodayView({ state: 'paused' }).paused, true);
  assert.equal(personalAssistantTodayView({ state: 'partial' }).partial, true);
  assert.equal(personalAssistantTodayView({ state: 'model_unavailable' }).modelUnavailable, true);
  // An assistant hired with no model says so, and offers the one way out.
  assert.deepEqual(modelUnavailableBanner(), {
    text: 'Hired — choose a model to chat.',
    buttonLabel: 'Choose a model'
  });
  // Before the HQ exists, and beside a source that could not be read, too.
  const none = { available: false, status: 'not_configured' };
  for (const state of ['needs_hq', 'partial']) {
    assert.equal(personalAssistantTodayView({ state, model: none }).modelUnavailable, true, state);
    assert.equal(
      personalAssistantTodayView({ state, model: { available: true } }).modelUnavailable,
      false,
      state
    );
  }
  // A check that failed says nothing about the model.
  assert.equal(
    personalAssistantTodayView({
      state: 'needs_hq',
      model: { available: false, status: 'dependency_error' }
    }).modelUnavailable,
    false
  );
  // A model that is chosen but down is not a missing choice.
  assert.equal(
    modelUnavailableBanner({ model: { available: false, status: 'unavailable' } }).text,
    'Ori’s Default model isn’t available right now.'
  );
  assert.equal(personalAssistantTodayView({ state: 'healthy_empty' }).active, true);
  assert.equal(personalAssistantTodayView({ state: 'unavailable' }).unavailable, true);
});

test('partial Today always names the limitation even without a source list or generated opening', () => {
  assert.match(partialTodaySummary({ state: 'partial' }), /sources are unavailable.*no all-clear/);
  assert.match(
    partialTodaySummary({ brief: { opening_summary: 'Prior records are still stored.' } }),
    /unavailable.*Prior records are still stored/
  );
  // Folded behind the strip, the limitation is still on the line.
  assert.match(
    todayStripView({ hasBrief: true, unavailable: true }).label,
    /Today · sources unavailable/
  );
});

test('Today distinguishes a hired assistant with no HQ from needs_hire and does not claim active/paused', () => {
  const view = personalAssistantTodayView({ state: 'needs_hq', display_name: 'Atlas' });
  assert.equal(view.needsHQ, true);
  assert.equal(view.needsHire, false);
  assert.equal(view.active, false);
  assert.equal(view.paused, false);
  assert.equal(view.partial, false);
  assert.equal(view.displayName, 'Atlas');
});

// Before the hire, Today is quiet: one sentence, one link, to Mission 01
// (meet-your-assistant FR8). No other call to action competes with it.
test('before the hire Today says only "Meet your assistant to start Today."', () => {
  const banner = needsHireBanner();
  assert.equal(`${banner.linkText}${banner.trail}`, 'Meet your assistant to start Today.');
  // The walkthrough from its first step, which points at the Agents nav entry.
  assert.equal(banner.href, '/?quest=meet-assistant');
  assert.deepEqual(Object.keys(banner).sort(), ['href', 'linkText', 'trail']);
});

test('Home never links to the retired /?hire=1', () => {
  const source = readFileSync(new URL('./personal-assistant-home.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /hire=1/);
  assert.doesNotMatch(source, /Hire your personal assistant/);
});

test('launcher cues are textual, bounded, and derived only from canonical states', () => {
  assert.equal(personalAssistantLauncherCue({ state: 'active' }, null), 'Loading Today');
  assert.equal(
    personalAssistantLauncherCue({ state: 'active' }, { state: 'healthy_empty' }),
    'Today ready'
  );
  assert.equal(personalAssistantLauncherCue({ state: 'paused' }, { state: 'active' }), 'Paused');
  assert.equal(personalAssistantLauncherCue({ state: 'needs_hq' }, null), '');
  assert.equal(
    personalAssistantLauncherCue({ state: 'active' }, { state: 'partial' }),
    'Sources unavailable'
  );
  assert.equal(
    personalAssistantLauncherCue({ state: 'active' }, { state: 'unavailable' }),
    'Sources unavailable'
  );
  assert.equal(
    personalAssistantLauncherCue({ state: 'active' }, { state: 'model_unavailable' }),
    'Choose a model to chat'
  );
  // Beside the HQ line before the HQ exists, and gone once a model is saved.
  const noModel = { state: 'needs_hq', model: { available: false, status: 'not_configured' } };
  assert.equal(
    personalAssistantLauncherCue({ state: 'needs_hq' }, noModel),
    'Choose a model to chat'
  );
  assert.equal(
    personalAssistantLauncherCue(
      { state: 'needs_hq' },
      { state: 'needs_hq', model: { available: true } }
    ),
    ''
  );
  assert.equal(
    personalAssistantLauncherCue(
      { state: 'active' },
      { state: 'model_unavailable', model: { available: false, status: 'unavailable' } }
    ),
    'Model unavailable'
  );
  assert.equal(personalAssistantLauncherCue({ state: 'repair_needed' }, null), 'Repair needed');
  assert.equal(personalAssistantLauncherCue(null, null), '');
});

test('only routine progress cues may rest on the compact Home launcher', () => {
  // Every cue the launcher can produce, classified. Anything that asks the
  // user to act must stay visible at rest (home-workspace-map-ui-refresh 3.5).
  const cues = [
    [{ state: 'active' }, null],
    [{ state: 'active' }, { state: 'healthy_empty' }],
    [{ state: 'active' }, { state: 'active' }],
    [{ state: 'paused' }, null],
    [{ state: 'needs_hq' }, null],
    [{ state: 'provisioning_hq' }, null],
    [{ state: 'repair_needed' }, null],
    [{ state: 'active' }, { state: 'partial' }],
    [{ state: 'active' }, { state: 'model_unavailable' }],
    [
      { state: 'active' },
      { state: 'model_unavailable', model: { available: false, status: 'unavailable' } }
    ]
  ].map(([relationship, today]) => personalAssistantLauncherCue(relationship, today));
  const tones = Object.fromEntries(cues.map(cue => [cue, personalAssistantLauncherCueTone(cue)]));
  assert.deepEqual(tones, {
    'Loading Today': 'info',
    'Today ready': 'info',
    Paused: 'action',
    '': '',
    'Build HQ': 'action',
    'Repair needed': 'action',
    'Sources unavailable': 'action',
    'Choose a model to chat': 'action',
    'Model unavailable': 'action'
  });
  assert.equal(personalAssistantLauncherCueTone(''), '');
  // An unknown future cue defaults to visible rather than silently hidden.
  assert.equal(personalAssistantLauncherCueTone('Something new'), 'action');
});

test('reviewed Today recap distinguishes current fact links, existing next actions and unavailable sources', () => {
  const rows = todaySectionRows({
    health: { status: 'available' },
    items: [
      {
        kind: 'reviewed_memory',
        title: 'Finish my portfolio',
        route: '/profile#personalHQKnowledge'
      },
      {
        kind: 'existing_next_action',
        title: 'Next from Today: Morning briefing',
        route: '/workspaces/my-hq?ticket=123'
      }
    ]
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, 'Finish my portfolio');
  assert.equal(rows[0].route, '/profile#personalHQKnowledge');
  assert.equal(rows[1].route, '/workspaces/my-hq?ticket=123');
  assert.match(
    todaySectionRows({ health: { status: 'unavailable' }, items: [] })[0].title,
    /unavailable/i
  );
});

test('Today section never turns unavailable into a healthy empty all-clear', () => {
  assert.match(
    todaySectionRows({ health: { status: 'unavailable' }, items: [] })[0].title,
    /unavailable/
  );
  assert.match(
    todaySectionRows({ health: { status: 'healthy_empty' }, items: [] })[0].title,
    /Nothing here/
  );
});

test('partial follow-up sections retain healthy Email Ops rows with a source warning', () => {
  const rows = todaySectionRows({
    health: { status: 'partial', reason: 'some_sources_unavailable' },
    items: [
      {
        kind: 'follow_up',
        title: 'Waiting for Alex’s signed agreement',
        route: '/workspaces/email-ops?follow_up=follow-1'
      },
      {
        kind: 'follow_up',
        title: 'Unsafe owner route',
        route: '//evil.example/workspaces/email-ops?follow_up=follow-2'
      }
    ]
  });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].kind, 'status');
  assert.match(rows[0].title, /Some sources are unavailable/i);
  assert.equal(rows[1].route, '/workspaces/email-ops?follow_up=follow-1');
  assert.equal(rows[2].route, '');
});

test('Today section caps records and only preserves server-owned internal routes', () => {
  const items = Array.from({ length: 15 }, (_, index) => ({
    kind: 'ticket',
    title: `Ticket ${index}`,
    route: `/workspaces/personal-hq?ticket=${index}`
  }));
  const rows = todaySectionRows({ health: { status: 'available' }, items });
  assert.equal(rows.length, 10);
  assert.ok(rows.every(row => safeTodayRoute(row.route)));

  for (const route of [
    'https://evil.example',
    '//evil.example',
    'javascript:alert(1)',
    'workspaces/x',
    '/workspaces/../settings',
    '/workspaces/%2e%2e/settings',
    '/workspaces/email-ops\\settings',
    '/workspaces/%zz'
  ]) {
    assert.equal(safeTodayRoute(route), false, route);
  }
});

test('Today rows carry who did the work, by name, only when the record says so', () => {
  const rows = todaySectionRows({
    health: { status: 'available' },
    items: [
      { title: 'Rough mix of Ivory', attribution: 'Reaper Producer', route: '/workspaces/ivory' },
      { title: 'Archived the stems', route: '/workspaces/ivory' }
    ]
  });
  assert.equal(rows[0].attribution, 'Reaper Producer');
  assert.equal(rows[1].attribution, '');
});

test('the studio section is absent unless the server reports one', () => {
  for (const studio of [null, undefined]) {
    assert.equal(studioSectionView(studio).visible, false);
  }
});

test('the studio section reports and points at the specialist without claiming to direct it', () => {
  const view = studioSectionView({
    health: { status: 'available' },
    domain: 'music projects',
    specialist_name: 'Reaper Producer',
    workspace_name: 'Ivory',
    route: '/workspaces/ivory',
    items: [{ title: 'Rough mix', attribution: 'Reaper Producer' }]
  });

  assert.equal(view.visible, true);
  assert.equal(view.heading, 'From Ivory');
  assert.equal(view.route, '/workspaces/ivory');
  assert.equal(view.linkLabel, 'Open Ivory');
  // Addressing the specialist directly is offered plainly, and nothing claims
  // the assistant can hand it work — it cannot.
  assert.match(view.note, /ask Reaper Producer directly/i);
  assert.doesNotMatch(view.note, /assign|delegate|instruct|hand off|on your behalf/i);
  assert.doesNotMatch(view.note, /instead|workaround|advanced|fall ?back/i);
  assert.equal(view.section.items.length, 1);
});

test('the studio section degrades safely without a name, a workspace, or a usable route', () => {
  const noRoute = studioSectionView({
    health: { status: 'unavailable' },
    specialist_name: 'Reaper Producer',
    route: 'https://evil.example',
    items: []
  });
  assert.equal(noRoute.route, '');
  assert.match(noRoute.note, /works in its own workspace/i);

  const bare = studioSectionView({ health: { status: 'available' }, items: [] });
  assert.equal(bare.visible, true);
  assert.equal(bare.heading, 'From your studio');
  assert.equal(bare.linkLabel, 'Open the workspace');
  assert.match(bare.note, /your specialist/i);
});

test('specialist setup reports exact project and child status with closed actions', () => {
  const view = specialistSetupView({
    health: { status: 'available' },
    title: 'Set up a domain',
    lifecycle: 'ready',
    connected_project_count: 2,
    child_run_count: 1,
    unfinished_child_count: 1,
    runs: [
      { run_kind: 'root', lifecycle: 'ready', project_name: 'First project' },
      { run_kind: 'child', lifecycle: 'needs_attention', project_name: 'Second project' }
    ],
    sample_library: {
      state: 'active',
      active_root_count: 2,
      indexed_root_count: 1
    },
    actions: [
      { id: 'review_setup', label: 'Review setup' },
      { id: 'connect_another', label: 'Connect another project' },
      { id: 'open_home', label: 'Open Home', route: '/workspaces/home/assistant' },
      { id: 'open_project', label: 'Unsafe', route: 'https://evil.example' },
      { id: 'made_up', label: 'Made up action', route: '/plugins' }
    ]
  });
  assert.equal(view.visible, true);
  assert.match(view.status, /2 connected projects/i);
  assert.match(view.status, /1 later setup needs attention/i);
  assert.deepEqual(view.runs, ['First project — ready', 'Second project — Needs attention']);
  assert.match(view.sampleStatus, /2 approved folders, 1 indexed/i);
  assert.deepEqual(
    view.actions.map(action => action.id),
    ['review_setup', 'connect_another', 'open_home']
  );
});

test('specialist setup keeps unavailable distinct from an empty setup', () => {
  assert.equal(specialistSetupView(null).visible, false);
  const unavailable = specialistSetupView({
    health: { status: 'unavailable' },
    lifecycle: 'not_started',
    connected_project_count: 0,
    actions: []
  });
  assert.match(unavailable.status, /temporarily unavailable/i);
  assert.doesNotMatch(unavailable.status, /ready/i);
});

test('the meetings section is absent unless the server reports one', () => {
  for (const meetings of [undefined, null, 'ready']) {
    assert.equal(meetingsSectionView(meetings).visible, false);
  }
});

test('a calendar that is not connected is a nudge to Mission 04, never an empty agenda', () => {
  const view = meetingsSectionView({
    state: 'not_connected',
    health: { status: 'healthy_empty', reason: 'not_connected' },
    setup_route: '/?create=1&blueprint=calendar-ops',
    setup_label: 'Connect your calendar',
    items: []
  });
  assert.equal(view.visible, true);
  assert.deepEqual(view.rows, []);
  assert.match(view.note, /Connect a calendar/);
  assert.equal(view.noteRoute, '/?create=1&blueprint=calendar-ops');
  assert.equal(view.noteLinkLabel, 'Connect your calendar');
});

test('a connection that needs setup routes to the workspace that owns it', () => {
  const view = meetingsSectionView({
    state: 'needs_setup',
    health: { status: 'healthy_empty', reason: 'connection_not_ready' },
    setup_route: '/workspaces/calendar-ops?panel=calendar',
    setup_label: 'Finish Calendar Ops setup'
  });
  assert.match(view.note, /needs attention/);
  assert.equal(view.noteRoute, '/workspaces/calendar-ops?panel=calendar');
  assert.equal(view.noteLinkLabel, 'Finish Calendar Ops setup');
});

test('ready meetings render as rows with badges, counts, and the console route', () => {
  const view = meetingsSectionView({
    state: 'ready',
    health: { status: 'available' },
    route: '/workspaces/calendar-ops?panel=calendar',
    conflict_count: 2,
    back_to_back_count: 1,
    more_count: 3,
    items: [
      {
        id: 'design',
        title: 'Design review',
        detail: '11:00 AM–12:00 PM',
        state: 'conflict',
        route: '/workspaces/calendar-ops?calendar=primary&event=design&panel=calendar'
      },
      { id: 'standup', title: 'Standup', detail: '9:00–9:30 AM · Room 2', state: 'needs_prep' },
      { id: 'lunch', title: 'Lunch', state: 'back_to_back' },
      { id: 'prepped', title: 'Board prep', state: 'prep_ready' },
      { id: 'running', title: 'Hiring sync', state: 'prep_pending' },
      { id: 'private', title: 'Private event', state: '' },
      { id: 'odd', title: 'Odd', state: 'toString' }
    ]
  });
  assert.equal(view.heading, 'Meetings · 2 overlaps · 1 back-to-back');
  assert.deepEqual(
    view.rows.map(row => row.badge),
    ['Overlaps', 'Prepare', 'Back-to-back', 'Prep ready', 'Preparing…', '', '']
  );
  assert.equal(
    view.rows[0].route,
    '/workspaces/calendar-ops?calendar=primary&event=design&panel=calendar'
  );
  assert.equal(view.rows[1].detail, '9:00–9:30 AM · Room 2');
  assert.equal(view.note, '3 more meetings today.');
  assert.equal(view.noteRoute, '/workspaces/calendar-ops?panel=calendar');
  assert.equal(view.noteLinkLabel, 'Open calendar');
  assert.equal(Object.isFrozen(MEETING_BADGES), true);
});

test('a ready calendar with nothing today says so plainly', () => {
  const view = meetingsSectionView({
    state: 'ready',
    health: { status: 'healthy_empty' },
    route: '/workspaces/calendar-ops?panel=calendar',
    items: []
  });
  assert.deepEqual(
    view.rows.map(row => [row.kind, row.title]),
    [['status', 'Nothing scheduled today.']]
  );
  assert.equal(view.heading, 'Meetings');
  assert.equal(view.note, '');
});

test('an unreadable calendar is named, never an empty day', () => {
  const failed = meetingsSectionView({
    state: 'unavailable',
    health: { status: 'unavailable', reason: 'read_failed' },
    items: []
  });
  assert.equal(failed.rows.length, 1);
  assert.equal(failed.rows[0].kind, 'status');
  assert.match(failed.rows[0].title, /could not be read/);
  assert.doesNotMatch(failed.rows[0].title, /Nothing scheduled/);

  const timedOut = meetingsSectionView({
    state: 'unavailable',
    health: { status: 'unavailable', reason: 'timed_out' }
  });
  assert.match(timedOut.rows[0].title, /did not answer in time/);
});

test('some calendars failing keeps the readable meetings behind a warning', () => {
  const view = meetingsSectionView({
    state: 'ready',
    health: { status: 'partial', reason: 'some_calendars_unavailable' },
    items: [{ id: 'standup', title: 'Standup', detail: '9:00–9:30 AM', state: '' }]
  });
  assert.deepEqual(
    view.rows.map(row => row.kind),
    ['status', 'meeting']
  );
  assert.match(view.rows[0].title, /Some calendars could not be read/);
});

test('meeting routes that leave the app are dropped', () => {
  const view = meetingsSectionView({
    state: 'ready',
    health: { status: 'available' },
    route: 'https://evil.example/calendar',
    setup_route: '//evil.example',
    items: [
      { id: 'a', title: 'A', route: 'https://evil.example/a' },
      { id: 'b', title: 'B', route: '//evil.example/b' },
      { id: 'c', title: 'C', route: 'javascript:alert(1)' }
    ]
  });
  assert.deepEqual(
    view.rows.map(row => row.route),
    ['', '', '']
  );
  assert.equal(view.noteRoute, '');
  assert.equal(view.noteLinkLabel, '');

  const nudge = meetingsSectionView({
    state: 'not_connected',
    health: { status: 'healthy_empty' },
    setup_route: 'https://evil.example/create',
    setup_label: 'Connect your calendar'
  });
  assert.equal(nudge.noteRoute, '');
  assert.equal(nudge.noteLinkLabel, '');
});

test('the stale-notes nudge keeps its route to the Notes panel and only a Not now', () => {
  const [nudge] = todaySectionItems({
    items: [
      {
        id: 'second-brain-stale-look-1',
        kind: 'second_brain_stale',
        title: 'Your notes were last read 8 days ago',
        route: '/my-notes?view=loops',
        actions: ['not_now', 'disconnect']
      }
    ]
  });
  assert.deepEqual(nudge.actions, ['not_now'], 'an unlisted control is dropped');
  assert.equal(nudge.route, '/my-notes?view=loops');
});

test('Not now on the nudge posts only a request id and reports only success', async () => {
  const calls = [];
  const ok = await dismissSecondBrainNudge(async (url, init) => {
    calls.push({ url, init });
    return { ok: true };
  });
  assert.equal(ok, true);
  assert.equal(calls[0].url, '/api/personal-assistant/second-brain/nudge/dismiss');
  assert.equal(calls[0].init.method, 'POST');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(Object.keys(body), ['request_id']);
  assert.match(body.request_id, /^nudge-[A-Za-z0-9-]{8,}$/);
  assert.equal(await dismissSecondBrainNudge(async () => ({ ok: false })), false);
  assert.equal(
    await dismissSecondBrainNudge(async () => {
      throw new Error('offline');
    }),
    false
  );
});

test('a burst of second-brain announcements is one Today read', async () => {
  let reads = 0;
  const pending = new Map();
  let next = 0;
  const timers = {
    setTimeout: (fn, ms) => {
      next += 1;
      pending.set(next, { fn, ms });
      return next;
    },
    clearTimeout: id => pending.delete(id)
  };
  const announce = secondBrainRefresher(() => (reads += 1), 300, timers);
  announce();
  announce();
  announce();
  assert.equal(pending.size, 1, 'only the last announcement keeps a timer');
  const [{ fn, ms }] = pending.values();
  assert.equal(ms, 300);
  fn();
  assert.equal(reads, 1);
  announce();
  [...pending.values()].at(-1).fn();
  assert.equal(reads, 2, 'a later change reads again');
});
