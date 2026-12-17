import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  compactSummaryView,
  firstMissionView,
  firstMissionOfferView,
  renderQuestRow,
  renderQuestSections,
  diffAnnouncements
} from './progression-widget.js';
import { weekResetDelay } from './quest-list.js';

function quest(overrides) {
  return {
    id: 'q1',
    title: 'Quest',
    status: 'available',
    optional: false,
    section: 'firsts',
    ...overrides
  };
}

// board builds a status the way the server does: the missions in order, and
// next_quest picked by the server's rule (the first open one that can be
// started; one put off only when no other can be; else the first lock with a
// fix).
function board(missions, extra = {}) {
  const open = missions.filter(m => m.status !== 'completed');
  const next =
    open.find(m => m.status !== 'skipped' && !m.locked) ||
    open.find(m => m.status === 'skipped' && !m.locked) ||
    open.find(m => m.locked && m.locked_action) ||
    null;
  return { missions, next_quest: next, ...extra };
}

// The nine firsts of a fresh hired profile with an HQ: three done.
function firstsBoard() {
  return board([
    quest({ id: 'a', title: 'Meet your assistant', status: 'completed', reward_craft: 7 }),
    quest({ id: 'b', title: 'Set up your notes', status: 'completed', reward_craft: 3 }),
    quest({
      id: 'c',
      title: 'Show your assistant a folder',
      optional: true,
      action_url: '/?quest=show-folder',
      action_label: 'Start',
      why: 'Point Ori at a folder and it will tell you what it can do with it.',
      reward_craft: 7
    }),
    quest({
      id: 'd',
      title: 'See what your assistant found',
      optional: true,
      locked: true,
      locked_reason: 'After you show a folder',
      reward_craft: 7
    }),
    quest({
      id: 'e',
      title: 'Set up email',
      optional: true,
      action_url: '/?setup=email',
      reward_craft: 7
    }),
    quest({ id: 'f', title: 'Capture your first note', status: 'completed', reward_craft: 3 })
  ]);
}

// --- The Quests button ---------------------------------------------------------

test('compactSummaryView: nothing to show yet stays invisible rather than an empty summary', () => {
  assert.equal(compactSummaryView(null).visible, false);
  assert.equal(compactSummaryView({ missions: [] }).visible, false, 'no first applies');
});

test('compactSummaryView reads "· N/M" of the firsts that apply (FR14)', () => {
  const view = compactSummaryView(firstsBoard());
  assert.equal(view.visible, true);
  assert.equal(view.allComplete, false);
  assert.equal(view.text, '· 3/6');
});

test('compactSummaryView: a quest put off is not done', () => {
  const status = board([
    quest({ id: 'a', status: 'completed' }),
    quest({ id: 'b', status: 'skipped', optional: true })
  ]);
  assert.equal(compactSummaryView(status).text, '· 1/2');
});

test('compactSummaryView: every first done reads "All complete"', () => {
  const status = board([
    quest({ id: 'a', status: 'completed' }),
    quest({ id: 'b', status: 'completed' })
  ]);
  const view = compactSummaryView(status);
  assert.equal(view.allComplete, true);
  assert.equal(view.text, '· All complete');
});

test('compactSummaryView text never resembles the bare-number Updates attention badge', () => {
  const { text } = compactSummaryView(firstsBoard());
  assert.doesNotMatch(text, /^\d+$/);
  assert.doesNotMatch(text, /Mission|Tier/);
});

// --- The Next up card --------------------------------------------------------

test("firstMissionView: Next up is the server's pick, with its reward, reason and action", () => {
  const view = firstMissionView(firstsBoard());
  assert.equal(view.visible, true);
  assert.equal(view.kicker, 'Next up');
  assert.equal(view.questID, 'c');
  assert.equal(view.title, 'Show your assistant a folder');
  assert.equal(view.rewardText, '+7 Craft');
  assert.equal(view.why, 'Point Ori at a folder and it will tell you what it can do with it.');
  assert.equal(view.actionLabel, 'Start');
  assert.equal(view.actionURL, '/?quest=show-folder');
  assert.equal(view.showSkip, true, 'an optional quest offers Do this later');
  assert.equal(view.statusLabel, '', 'an open quest needs no status word beside its reward');
});

test('firstMissionView: a required quest offers no Do this later', () => {
  const view = firstMissionView(board([quest({ id: 'a', action_url: '/?quest=meet-assistant' })]));
  assert.equal(view.showSkip, false);
});

test('firstMissionView: a quest put off comes back only when nothing else can start (FR6)', () => {
  const view = firstMissionView(
    board([
      quest({
        id: 'a',
        status: 'skipped',
        optional: true,
        action_url: '/a',
        action_label: 'Start'
      }),
      quest({ id: 'b', locked: true, locked_reason: 'After you show a folder' })
    ])
  );
  assert.equal(view.questID, 'a');
  assert.equal(view.skipped, true);
  assert.equal(view.actionLabel, 'Start', 'it starts as itself, not as a "Resume"');
  assert.equal(view.showSkip, false, 'a quest already put off is not put off again');
});

test('firstMissionView: a lock with a fix shows Locked, its reason and only that fix', () => {
  const view = firstMissionView(
    board([
      quest({
        id: 'a',
        title: 'Set up your notes',
        why: 'Ori keeps what it learns.',
        optional: true,
        locked: true,
        locked_reason: 'After you build your HQ',
        locked_action: { kind: 'hq_card', label: 'Build My HQ' },
        reward_craft: 3
      })
    ])
  );
  assert.equal(view.locked, true);
  assert.equal(view.statusLabel, 'Locked');
  assert.equal(view.why, 'Ori keeps what it learns. After you build your HQ');
  assert.deepEqual(view.lockedAction, { kind: 'hq_card', label: 'Build My HQ' });
  assert.equal(view.actionLabel, 'Build My HQ');
  assert.equal(view.showSkip, false);
});

test('firstMissionView: In progress comes from the server', () => {
  const view = firstMissionView(
    board([
      quest({
        id: 'a',
        optional: true,
        in_progress: true,
        action_url: '/x',
        action_label: 'Resume'
      })
    ])
  );
  assert.equal(view.inProgress, true);
  assert.equal(view.statusLabel, 'In progress');
  assert.equal(view.actionLabel, 'Resume');
});

test('firstMissionView: the first-look action runs in place', () => {
  const view = firstMissionView(
    board([
      quest({
        id: 'a',
        optional: true,
        action_url: '/?quest=folder-first-look',
        action_label: 'Start first look'
      })
    ])
  );
  assert.equal(view.inPlace, true);
});

test('firstMissionView: no card once nothing is open', () => {
  assert.equal(firstMissionView(board([quest({ status: 'completed' })])).visible, false);
  assert.equal(firstMissionView({ missions: [] }).visible, false);
  assert.equal(firstMissionView(null).visible, false);
});

// --- The list ----------------------------------------------------------------

// A minimal document: enough of createElement for the row and section builders.
function stubDocument() {
  const make = tag => ({
    tag,
    className: '',
    textContent: '',
    attributes: {},
    dataset: {},
    style: {},
    children: [],
    listeners: {},
    setAttribute(k, v) {
      this.attributes[k] = v;
    },
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    appendChild(node) {
      this.children.push(node);
    },
    replaceChildren() {
      this.children = [];
    }
  });
  return { createElement: make };
}

function text(node) {
  if (typeof node === 'string') return node;
  return (node.textContent || '') + (node.children || []).map(text).join('');
}

test('renderQuestRow: an open row links to its action and shows its reward', () => {
  const li = renderQuestRow(
    quest({
      title: 'Show your assistant a folder',
      action_url: '/?quest=show-folder',
      reward_craft: 7
    }),
    { doc: stubDocument() }
  );
  const [mark, copy, reward] = li.children;
  assert.equal(mark.textContent, '○');
  const [title] = copy.children;
  assert.equal(title.tag, 'a');
  assert.equal(title.href, '/?quest=show-folder');
  assert.equal(text(title), 'Show your assistant a folder');
  assert.equal(reward.textContent, '+7 Craft');
  assert.equal(li.children.length, 3, 'no Skip or Resume on a row');
});

test('renderQuestRow: a quest put off is an ordinary open row (FR6)', () => {
  const li = renderQuestRow(
    quest({ status: 'skipped', optional: true, action_url: '/x', reward_craft: 3 }),
    { doc: stubDocument() }
  );
  assert.doesNotMatch(li.className, /skipped/);
  const [mark, copy, reward] = li.children;
  assert.equal(mark.textContent, '○');
  assert.equal(copy.children[0].tag, 'a');
  assert.equal(reward.textContent, '+3 Craft');
});

test('renderQuestRow: a locked row says why under its title, keeps its reward, and offers its fix', () => {
  const fixes = [];
  const li = renderQuestRow(
    quest({
      title: 'Read your first Daily Brief',
      action_url: '/x',
      locked: true,
      locked_reason: 'After you build your HQ',
      locked_action: { kind: 'hq_card', label: 'Build My HQ' },
      reward_craft: 7
    }),
    { doc: stubDocument(), onFix: fix => fixes.push(fix.kind) }
  );
  assert.match(li.className, /quest-item-locked/);
  const [, copy, fix, reward] = li.children;
  const [title, note] = copy.children;
  assert.equal(title.tag, 'span', 'a locked title is not a link');
  assert.equal(text(title), 'Locked: Read your first Daily Brief', 'the state is said in words');
  assert.equal(note.textContent, 'After you build your HQ');
  assert.equal(fix.textContent, 'Build My HQ');
  fix.listeners.click();
  assert.deepEqual(fixes, ['hq_card']);
  assert.match(reward.className, /quest-reward-locked/);
  assert.equal(reward.textContent, '+7 Craft');
});

test('renderQuestRow: a done row has a tick, no link and no reward', () => {
  const li = renderQuestRow(quest({ status: 'completed', action_url: '/x', reward_craft: 7 }), {
    doc: stubDocument()
  });
  const [mark, copy, ...rest] = li.children;
  assert.equal(mark.textContent, '✓');
  assert.equal(copy.children[0].tag, 'span');
  assert.equal(text(copy.children[0]), 'Done: Quest');
  assert.deepEqual(rest, []);
});

// --- This week (quests-this-week FR31) ----------------------------------------

function weekly(overrides) {
  return quest({ section: 'this_week', reward_craft: 5, target: 2, progress: 0, ...overrides });
}

test('compactSummaryView counts the week once a weekly quest applies (FR34)', () => {
  const status = firstsBoard();
  status.missions.push(
    weekly({ id: 'w1', status: 'completed', progress: 2 }),
    weekly({ id: 'w2' }),
    weekly({ id: 'w3', target: 1 })
  );
  const view = compactSummaryView(status);
  assert.equal(view.visible, true);
  assert.equal(view.text, '· 1/3 this week');
  assert.equal(view.label, '1 of 3 done this week');
  assert.equal(view.allComplete, false);
});

test('compactSummaryView: everything earned this week reads "3/3 this week"', () => {
  const status = firstsBoard();
  status.missions.push(
    weekly({ id: 'w1', status: 'completed' }),
    weekly({ id: 'w2', status: 'completed' }),
    weekly({ id: 'w3', status: 'completed' })
  );
  const view = compactSummaryView(status);
  assert.equal(view.text, '· 3/3 this week');
  assert.equal(view.allComplete, true);
});

test('compactSummaryView keeps the firsts count with no weekly quest (FR38)', () => {
  const view = compactSummaryView(firstsBoard());
  assert.equal(view.text, '· 3/6');
  assert.equal(view.label, '3 of 6 done');
});

test('weekResetDelay: a panel left open re-reads just after the week turns', () => {
  const now = Date.parse('2026-12-06T23:59:00Z');
  const status = { week: { resets_at: '2026-12-07T00:00:00Z' } };
  assert.equal(weekResetDelay(status, now), 61000);
  assert.equal(weekResetDelay({}, now), null, 'no weekly quest, no timer');
  assert.equal(weekResetDelay({ week: { resets_at: 'soon' } }, now), null);
  // A browser clock that disagrees with the server's sets no timer, so a
  // re-read cannot loop on the same week.
  assert.equal(weekResetDelay(status, Date.parse('2026-12-07T00:00:01Z')), null);
  assert.equal(weekResetDelay(status, Date.parse('2026-11-20T00:00:00Z')), null);
});

test('renderQuestRow: an open weekly quest shows "1 of 3", a bar and its reward', () => {
  const li = renderQuestRow(
    weekly({ title: 'Read three Daily Briefs', target: 3, progress: 1, action_url: '/brief' }),
    { doc: stubDocument() }
  );
  const [mark, copy, reward] = li.children;
  assert.equal(mark.textContent, '○');
  const [title, count, bar] = copy.children;
  assert.equal(title.tag, 'a');
  assert.equal(count.textContent, '1 of 3', 'the count is said in words');
  assert.equal(bar.className, 'quest-progress');
  assert.equal(bar.attributes['aria-hidden'], 'true');
  assert.equal(bar.children[0].style.width, '33%');
  assert.equal(reward.textContent, '+5 Craft');
  assert.equal(li.children.length, 3);
});

test('renderQuestRow: a weekly quest earned this week keeps its count and says "Earned +5"', () => {
  const li = renderQuestRow(
    weekly({ title: 'Finish two tickets', status: 'completed', progress: 2 }),
    {
      doc: stubDocument()
    }
  );
  const [mark, copy, earned, ...rest] = li.children;
  assert.equal(mark.textContent, '✓');
  assert.equal(text(copy.children[0]), 'Done: Finish two tickets');
  assert.equal(copy.children[0].tag, 'span', 'nothing left to start this week');
  assert.equal(copy.children[1].textContent, '2 of 2');
  assert.equal(copy.children.length, 2, 'no bar once earned');
  assert.equal(earned.className, 'quest-earned');
  assert.equal(earned.textContent, 'Earned +5');
  assert.deepEqual(rest, [], 'no reward chip beside it');
});

test('renderQuestRow: a weekly quest finished by one act has no count to show', () => {
  const li = renderQuestRow(weekly({ title: "Review a Farm's results", target: 1 }), {
    doc: stubDocument()
  });
  const [, copy, reward] = li.children;
  assert.equal(copy.children.length, 1);
  assert.equal(reward.textContent, '+5 Craft');
});

test('renderQuestSections: "This week · resets Monday" follows the firsts, earned rows in place', () => {
  const doc = stubDocument();
  const container = doc.createElement('div');
  const status = firstsBoard();
  status.missions.push(
    weekly({ id: 'w1', title: 'Read three Daily Briefs', target: 3, progress: 1 }),
    weekly({ id: 'w2', title: 'Finish two tickets', status: 'completed', progress: 2 })
  );
  renderQuestSections(container, status, { doc, omitID: 'c' });
  assert.deepEqual(
    container.children.map(section => section.dataset.section),
    ['firsts', 'this_week']
  );
  const [head, list] = container.children[1].children;
  assert.equal(text(head.children[0]), 'This week');
  assert.equal(text(head.children[1]), 'resets Monday');
  assert.deepEqual(
    list.children.map(row => row.dataset.questId),
    ['w1', 'w2'],
    'an earned weekly quest is not folded away'
  );
  assert.equal(
    text(container.children[0].children[0].children[1]),
    '3 of 6 done',
    'firsts count alone'
  );
});

test('renderQuestSections: no "This week" heading when no weekly quest applies (FR17)', () => {
  const doc = stubDocument();
  const container = doc.createElement('div');
  renderQuestSections(container, firstsBoard(), { doc });
  assert.deepEqual(
    container.children.map(section => section.dataset.section),
    ['firsts']
  );
});

// --- Milestones (quests-milestones FR41) ---------------------------------------

function milestone(overrides) {
  return quest({ section: 'milestones', reward_craft: 5, ...overrides });
}

test('renderQuestRow: an open counted milestone shows "4 of 10", a bar and its reward', () => {
  const li = renderQuestRow(
    milestone({ title: 'Finish 10 tickets', reward_craft: 10, target: 10, progress: 4 }),
    { doc: stubDocument() }
  );
  const [mark, copy, reward] = li.children;
  assert.equal(mark.textContent, '○');
  const [title, count, bar] = copy.children;
  assert.equal(title.tag, 'span', 'a milestone with no action is not a link');
  assert.equal(count.textContent, '4 of 10');
  assert.equal(bar.children[0].style.width, '40%');
  assert.equal(reward.textContent, '+10 Craft');
});

test('renderQuestRow: a counted milestone whose count is unknown shows no count', () => {
  const li = renderQuestRow(milestone({ title: 'Finish 10 tickets', reward_craft: 10 }), {
    doc: stubDocument()
  });
  const [, copy, reward] = li.children;
  assert.equal(copy.children.length, 1, 'no count and no bar');
  assert.equal(reward.textContent, '+10 Craft');
});

test('renderQuestRow: a reached milestone says "Reached" and what it paid, if anything', () => {
  const paid = renderQuestRow(
    milestone({
      title: 'Finish 10 tickets',
      status: 'completed',
      reward_craft: 10,
      earned_craft: 10,
      target: 10,
      progress: 10
    }),
    { doc: stubDocument() }
  );
  const [mark, copy, earned, ...rest] = paid.children;
  assert.equal(mark.textContent, '✓');
  assert.equal(text(copy.children[0]), 'Reached: Finish 10 tickets');
  assert.equal(copy.children[1].textContent, '10 of 10');
  assert.equal(copy.children.length, 2, 'no bar once reached');
  assert.equal(earned.textContent, 'Earned +10');
  assert.deepEqual(rest, []);

  // Reached before milestones paid: a tick, and no amount it never earned (D14).
  const unpaid = renderQuestRow(milestone({ title: 'Add a second agent', status: 'completed' }), {
    doc: stubDocument()
  });
  assert.equal(unpaid.children.length, 2, 'no reward chip and no "Earned"');
});

test('renderQuestSections: "Milestones · N reached" comes last, the reached ones folded on their own', () => {
  const doc = stubDocument();
  const container = doc.createElement('div');
  const status = firstsBoard();
  status.missions.push(
    weekly({ id: 'w1', title: 'Finish two tickets' }),
    milestone({ id: 'm1', title: 'Finish 10 tickets', reward_craft: 10, target: 10, progress: 4 }),
    milestone({ id: 'm2', title: 'Add a second agent' }),
    milestone({ id: 'm3', title: 'Enable a skill', status: 'completed', earned_craft: 5 })
  );
  const toggled = [];
  const draw = () =>
    renderQuestSections(container, status, {
      doc,
      omitID: 'c',
      onToggleDone: id => toggled.push(id)
    });
  draw();
  assert.deepEqual(
    container.children.map(section => section.dataset.section),
    ['firsts', 'this_week', 'milestones']
  );
  const [head, list] = container.children[2].children;
  assert.equal(text(head.children[0]), 'Milestones');
  assert.equal(text(head.children[1]), '1 reached');
  const rows = list.children;
  assert.deepEqual(
    rows.slice(0, 2).map(row => row.dataset.questId),
    ['m1', 'm2']
  );
  const doneLine = rows[2];
  assert.equal(text(doneLine.children[1]), '1 reached');
  assert.equal(rows.length, 3, 'the reached one is folded');

  // Showing the reached milestones leaves the finished firsts folded.
  doneLine.children[2].listeners.click();
  assert.deepEqual(toggled, ['milestones'], 'the redraw is told which section to focus');
  draw();
  const milestoneRows = container.children[2].children[1].children;
  assert.deepEqual(milestoneRows.map(row => row.dataset.questId).filter(Boolean), [
    'm1',
    'm2',
    'm3'
  ]);
  const firstsRows = container.children[0].children[1].children;
  assert.equal(firstsRows[firstsRows.length - 1].children[2].textContent, 'Show');
  milestoneRows[2].children[2].listeners.click();
});

test('renderQuestSections: every milestone reached leaves only "N reached · Show"', () => {
  const doc = stubDocument();
  const container = doc.createElement('div');
  const status = firstsBoard();
  status.missions.push(
    milestone({ id: 'm1', status: 'completed', earned_craft: 10, target: 10, progress: 10 }),
    milestone({ id: 'm2', status: 'completed' })
  );
  renderQuestSections(container, status, { doc, omitID: 'c' });
  const [head, list] = container.children[1].children;
  assert.equal(text(head.children[1]), '2 reached');
  assert.equal(list.children.length, 1, 'no open row, only the folded line');
  assert.equal(text(list.children[0].children[1]), '2 reached');
});

test('diffAnnouncements marks a milestone so its toast says it was reached', () => {
  const status = board([milestone({ id: 'm1', status: 'completed', title: 'Finish 10 tickets' })]);
  assert.deepEqual(diffAnnouncements(status, new Set()).newCompletions, [
    { id: 'm1', title: 'Finish 10 tickets', milestone: true }
  ]);
});

test('renderQuestSections: "Things to try" with its count, open rows, and the done ones folded', () => {
  const doc = stubDocument();
  const container = doc.createElement('div');
  let redraws = 0;
  const status = firstsBoard();
  const draw = () =>
    renderQuestSections(container, status, { doc, omitID: 'c', onToggleDone: () => redraws++ });
  draw();
  assert.equal(container.children.length, 1, 'only sections that hold a quest (FR17)');
  const [section] = container.children;
  assert.equal(section.dataset.section, 'firsts');
  const [head, list] = section.children;
  assert.equal(text(head.children[0]), 'Things to try');
  assert.equal(text(head.children[1]), '3 of 6 done');
  const rows = list.children;
  assert.deepEqual(
    rows.slice(0, -1).map(row => row.dataset.questId),
    ['d', 'e'],
    'open rows in list order, without the quest on the card'
  );
  const doneLine = rows[rows.length - 1];
  assert.equal(text(doneLine.children[1]), '3 done');
  const toggle = doneLine.children[2];
  assert.equal(toggle.textContent, 'Show');
  toggle.listeners.click();
  assert.equal(redraws, 1);
  draw();
  const shown = container.children[0].children[1].children;
  assert.deepEqual(
    shown.slice(-3).map(row => row.dataset.questId),
    ['a', 'b', 'f'],
    'Show opens the done ones in place'
  );
  assert.equal(shown[shown.length - 4].children[2].textContent, 'Hide');
  shown[shown.length - 4].children[2].listeners.click();
});

test('progression-widget.js contains no quest ID literals and no mission or tier words', () => {
  const source = readFileSync(new URL('./progression-widget.js', import.meta.url), 'utf8');
  for (const pattern of [/['"`]t\d-[a-z-]+['"`]/, /['"`]pa-[a-z-]+['"`]/]) {
    assert.doesNotMatch(source, pattern);
  }
  assert.doesNotMatch(source, /FIRST_MISSION_QUEST_ID|featuredMissionIDs/);
  // FR26: in the panel and its toast a quest is a quest.
  assert.doesNotMatch(source, /['"`][^'"`\n]*\bMissions?\b[^'"`\n]*['"`]/);
  assert.doesNotMatch(source, /['"`][^'"`\n]*\bTier \d/);
});

test('the Home flyout template has no tier header, meter or "Mission 01"', () => {
  const template = readFileSync(
    new URL('../../../templates/components/dashboard.tmpl', import.meta.url),
    'utf8'
  );
  const flyout = template.slice(
    template.indexOf('id="questLog"'),
    template.indexOf('id="learningMissions"')
  );
  assert.ok(flyout.length > 0);
  for (const gone of [
    'Getting Started',
    'tier-insignia',
    'quest-log-meter',
    'Mission 01',
    'Quest log'
  ]) {
    assert.doesNotMatch(flyout, new RegExp(gone), gone);
  }
  assert.match(flyout, />Next up</);
  assert.match(flyout, /data-role="sections"/);
});

// --- The folder offer inside the card (FR16) ------------------------------------

// The folder mission's card carries the assistant's pending offer, with the
// chooser's own copy and buttons (FR21). Other missions never show it.
const folderMission = {
  id: 'pa-show-folder',
  order: 3,
  title: 'Show your assistant a folder',
  status: 'available',
  optional: true,
  action_url: '/?quest=show-folder',
  action_label: 'Start'
};
const pendingProjectOffer = {
  id: 'offer-1',
  status: 'pending',
  verdict: 'project',
  folder: 'Documents',
  subject: { name: 'Thesis' },
  reason: '14 LaTeX files, edited yesterday',
  remember: true
};

test('firstMissionOfferView: the folder mission shows a pending offer inline', () => {
  const view = firstMissionView(board([folderMission]));
  const offer = firstMissionOfferView(view, pendingProjectOffer);
  assert.equal(offer.visible, true);
  assert.equal(offer.verdict, 'project');
  assert.equal(offer.headline.map(part => part.text).join(''), 'Thesis looks like a project.');
  assert.match(offer.question, /Set up a workspace for Thesis\?/);
  assert.equal(offer.reason, '14 LaTeX files, edited yesterday');
  assert.deepEqual(
    offer.actions.map(action => action.id),
    ['yes', 'no', 'later']
  );
  assert.equal(offer.note, '');

  // With the server-side setup the card offers Set up and Adjust…, and a
  // mixed offer's confirm card follows the chooser's state.
  const setup = firstMissionOfferView(view, { ...pendingProjectOffer, create_available: true });
  assert.deepEqual(
    setup.actions.map(action => action.id),
    ['setup', 'adjust', 'no', 'later']
  );
  const mixed = { ...pendingProjectOffer, verdict: 'mixed', projects_count: 3, loose_files: 40 };
  assert.equal(firstMissionOfferView(view, mixed).confirming, false);
  assert.equal(firstMissionOfferView(view, mixed, 'project').confirming, true);
  const dump = { ...pendingProjectOffer, verdict: 'dump', loose_files: 25, loose_kinds: 6 };
  assert.equal(firstMissionOfferView(view, dump, 'tidy').actions[0].id, 'another');
});

// A first folder's plan that names a hire is the same hire on the mission card:
// its question is asked there too, and Adjust follows the card's own actions.
test('firstMissionOfferView: a hire keeps its question and Adjust on the mission card', () => {
  const view = firstMissionView(board([folderMission]));
  const offer = firstMissionOfferView(view, {
    ...pendingProjectOffer,
    subject: { name: 'My Song' },
    capability: { recognized: 'REAPER song', workspace: 'REAPER Song workspace' },
    plan: {
      digest: 'abc',
      lines: [{ kind: 'workspace', name: 'Creates a REAPER Song workspace named My Song' }],
      hire: { mode: 'create', agent_name: 'Song Assistant', role_label: 'Producer' },
      brief_default: "Understand this song's project and suggest the next production step."
    }
  });
  assert.equal(offer.headline.map(part => part.text).join(''), 'Hire Song Assistant for My Song');
  assert.equal(offer.hire.brief.label, 'What should it do with it?');
  assert.deepEqual(
    offer.actions.map(action => action.label),
    ['Hire & build', 'Not now', 'Adjust']
  );
});

// A first folder is shown on the mission card, which says the folder card's
// Recognized and Needs lines too.
test('firstMissionOfferView: a recognized song says what it is and what its plan needs', () => {
  const view = firstMissionView(board([folderMission]));
  const offer = firstMissionOfferView(view, {
    ...pendingProjectOffer,
    subject: { name: 'Ori Music Demo', kind: 'project' },
    capability: { recognized: 'REAPER', workspace: 'REAPER Song workspace' },
    recognition: { verdict: 'project', label: 'REAPER project' },
    needs: [
      { kind: 'integration', name: 'REAPER integration', state: 'ready' },
      { kind: 'provider', name: 'Music Project Management', state: 'install' }
    ],
    plan: { digest: 'd', lines: [{ kind: 'home', name: 'Creates Home “Music Production Home”' }] }
  });
  assert.equal(offer.recognitionLine, 'Recognized: REAPER project');
  assert.equal(
    offer.needsLine,
    'Needs: REAPER integration (installed) · Music Project Management (install)'
  );
});

test('firstMissionOfferView: a decided offer keeps its note and drops the buttons', () => {
  const view = firstMissionView(board([folderMission]));
  const offer = firstMissionOfferView(view, {
    ...pendingProjectOffer,
    status: 'later',
    outcome: {}
  });
  assert.equal(offer.visible, true);
  assert.equal(offer.decided, true);
  assert.deepEqual(offer.actions, []);
  assert.ok(offer.note, 'a decided offer explains what happened');
});

test('firstMissionOfferView: hidden without an offer, on other quests, and once done or put off', () => {
  const view = firstMissionView(board([folderMission]));
  assert.equal(firstMissionOfferView(view, null).visible, false, 'no offer');
  assert.equal(
    firstMissionOfferView(view, { verdict: 'unknown' }).visible,
    false,
    'unknown verdict'
  );

  const other = firstMissionView(
    board([{ ...folderMission, id: 't2-build-hq', action_url: '/?quest=build-hq' }])
  );
  assert.equal(firstMissionOfferView(other, pendingProjectOffer).visible, false, 'other quest');

  for (const status of ['completed', 'skipped']) {
    const resolved = firstMissionView(board([{ ...folderMission, status }]));
    assert.equal(firstMissionOfferView(resolved, pendingProjectOffer).visible, false, status);
  }
  assert.equal(firstMissionOfferView({ visible: false }, pendingProjectOffer).visible, false);
});

// --- Toasts --------------------------------------------------------------------

test('diffAnnouncements is silent on the very first load (knownCompleted === null)', () => {
  const status = board([quest({ id: 'a', status: 'completed' })]);
  const diff = diffAnnouncements(status, null);
  assert.deepEqual(diff.newCompletions, []);
  assert.equal(
    diff.completedNow.has('a'),
    true,
    'the baseline must still be recorded for next time'
  );
});

test('diffAnnouncements reports a newly completed quest by its title', () => {
  const status = board([quest({ id: 'a', status: 'completed', title: 'Scan recent apps' })]);
  const diff = diffAnnouncements(status, new Set());
  assert.deepEqual(diff.newCompletions, [{ id: 'a', title: 'Scan recent apps', milestone: false }]);
});

test('HQ-owned completions stay recorded without duplicate toasts or a later replay', () => {
  const routes = ['/?quest=build-hq', '/?quest=second-brain'];
  const status = board([
    quest({ id: 'hq', status: 'completed', action_url: routes[0] }),
    quest({ id: 'notes', status: 'completed', action_url: routes[1] }),
    quest({ id: 'other', title: 'Another result', status: 'completed' })
  ]);
  const diff = diffAnnouncements(status, new Set(), routes);
  assert.deepEqual([...diff.completedNow], ['hq', 'notes', 'other']);
  assert.deepEqual(diff.newCompletions, [
    { id: 'other', title: 'Another result', milestone: false }
  ]);
  assert.deepEqual(diffAnnouncements(status, diff.completedNow).newCompletions, []);
});

test('diffAnnouncements never reports a quest put off as a completion', () => {
  const status = board([quest({ id: 'a', status: 'skipped', optional: true })]);
  assert.deepEqual(diffAnnouncements(status, new Set()).newCompletions, []);
});
