// quest-list.js — the one Quests list, as both panels draw it.
//
// Home's Quests flyout (progression-widget.js) and Personal HQ's Quests panel
// (hq-first-visit-card.js) read the same GET /api/progression and decide what
// to show with these functions, so for the same person at the same moment they
// cannot disagree about which quests there are, their order, their ticks, their
// locks or their rewards (tasks/prd-quests-one-list.md FR1, FR20). Each page
// keeps its own look; only the content is shared.
//
// The server decides everything about a quest: which section it is in, whether
// it applies to this person (one that cannot is not in the list at all),
// whether it is done, put off or locked, and what it pays. Nothing here knows a
// quest ID or keeps a done state of its own.

// The sections, in the order they are shown, and their titles (D2).
export const QUEST_SECTIONS = Object.freeze([
  Object.freeze({ id: 'firsts', title: 'Things to try' }),
  Object.freeze({ id: 'this_week', title: 'This week' }),
  Object.freeze({ id: 'milestones', title: 'Milestones' })
]);

const FIRSTS = 'firsts';
const THIS_WEEK = 'this_week';

function questsOf(status) {
  return Array.isArray(status?.missions) ? status.missions.filter(Boolean) : [];
}

function sectionOf(quest) {
  return String(quest?.section || FIRSTS);
}

export function questDone(quest) {
  return quest?.status === 'completed';
}

/**
 * The sections that hold a quest, in order (FR17: an empty section has no
 * heading). Each carries its open rows, in list order and without the quest the
 * caller shows elsewhere (Home's "Next up" card), and its done rows, which the
 * panels fold under "N done · Show" (FR7). `done` and `total` count every quest
 * in the section, including one shown elsewhere.
 *
 * "This week" is the exception (quests-this-week FR31): its heading says when it
 * resets, and a quest earned this week keeps its place in the list, showing
 * "Earned +N", until Monday. Nothing there is folded away.
 *
 * @param {object} status GET /api/progression
 * @param {{omitID?: string}} [options]
 */
export function questSections(status, { omitID = '' } = {}) {
  const quests = questsOf(status);
  return QUEST_SECTIONS.map(section => {
    const inSection = quests.filter(quest => sectionOf(quest) === section.id);
    const done = inSection.filter(questDone);
    if (section.id === THIS_WEEK) {
      return {
        id: section.id,
        title: section.title,
        done: done.length,
        total: inSection.length,
        countText: 'resets Monday',
        open: inSection.filter(quest => !omitID || quest.id !== omitID),
        doneRows: []
      };
    }
    return {
      id: section.id,
      title: section.title,
      done: done.length,
      total: inSection.length,
      countText: `${done.length} of ${inSection.length} done`,
      open: inSection.filter(quest => !questDone(quest) && (!omitID || quest.id !== omitID)),
      doneRows: done
    };
  }).filter(section => section.total > 0);
}

/**
 * The Quests button's summary beside its "Quests" label (FR14): "· N/M", where M
 * is the firsts that apply to this person and N how many are done, or
 * "· All complete" once every one is done. `visible: false` while there is
 * nothing truthful to say (no status yet, or no first applies).
 */
export function questsSummary(status) {
  if (!status) return { visible: false, allComplete: false, text: '' };
  const firsts = questsOf(status).filter(quest => sectionOf(quest) === FIRSTS);
  if (!firsts.length) return { visible: false, allComplete: false, text: '' };
  const done = firsts.filter(questDone).length;
  if (done === firsts.length) {
    return { visible: true, allComplete: true, done, total: firsts.length, text: '· All complete' };
  }
  return {
    visible: true,
    allComplete: false,
    done,
    total: firsts.length,
    text: `· ${done}/${firsts.length}`
  };
}

/**
 * One row's rendering decision, side-effect free.
 *
 * A quest put off ("Do this later") is an ordinary open row (FR6). A locked row
 * keeps its reason under the title and, when the server names one, the button
 * that opens the lock (FR4). Every open row shows what it pays (FR8); a done
 * row does not, since the reward is already in the balance. Done and locked
 * rows carry a word for assistive technology, not only a mark (design 6).
 */
export function questRowView(quest) {
  const done = questDone(quest);
  const locked = !done && quest?.locked === true;
  const reward = Number(quest?.reward_craft || 0);
  const weekly = sectionOf(quest) === THIS_WEEK;
  // A weekly quest counted in steps shows "1 of 3" and, while open, a bar
  // (FR31). One finished by a single act has no count to show.
  const target = Number(quest?.target || 0);
  const progress = Math.min(Math.max(Number(quest?.progress || 0), 0), target);
  const counted = weekly && target > 1;
  const fix =
    locked && quest?.locked_action
      ? {
          kind: String(quest.locked_action.kind || ''),
          label: String(quest.locked_action.label || '').trim() || 'Open'
        }
      : null;
  return {
    id: String(quest?.id || ''),
    title: String(quest?.title || ''),
    done,
    locked,
    putOff: !done && quest?.status === 'skipped',
    mark: done ? '✓' : locked ? 'lock' : '○',
    stateWord: done ? 'Done' : locked ? 'Locked' : '',
    note: locked ? String(quest?.locked_reason || '').trim() : '',
    href: !done && !locked && quest?.action_url ? String(quest.action_url) : '',
    actionLabel: String(quest?.action_label || '').trim(),
    rewardText: !done && reward > 0 ? `+${reward} Craft` : '',
    // What a weekly quest earned this week, shown in place of its reward until
    // it resets. Words, so "earned" never rests on the mark's colour.
    earnedText: weekly && done && reward > 0 ? `Earned +${reward}` : '',
    progressText: counted ? `${progress} of ${target}` : '',
    // The bar's fill, 0–100, or null when the row has no bar.
    progressPercent: counted && !done ? Math.round((progress / target) * 100) : null,
    fix
  };
}

/** "N done" for the folded line of a section's finished quests (FR7). */
export function doneLineText(section) {
  return `${section?.doneRows?.length || 0} done`;
}
