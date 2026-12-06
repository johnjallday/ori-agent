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
const MILESTONES = 'milestones';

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
 * "Milestones" counts what is reached, "N reached" (quests-milestones FR41), and
 * folds the reached ones under "N reached · Show" the way finished firsts are,
 * so a long list stays readable.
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
      countText:
        section.id === MILESTONES
          ? `${done.length} reached`
          : `${done.length} of ${inSection.length} done`,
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
 *
 * Once a weekly quest applies, the button counts the week instead
 * (quests-this-week FR34): "· 1/3 this week", the weekly quests earned this
 * week of those shown. With none applying it keeps the firsts' count (FR38).
 * `label` is the same in words, for the button's accessible name.
 */
export function questsSummary(status) {
  if (!status) return { visible: false, allComplete: false, text: '' };
  const weekly = questsOf(status).filter(quest => sectionOf(quest) === THIS_WEEK);
  if (weekly.length) {
    const earned = weekly.filter(questDone).length;
    return {
      visible: true,
      weekly: true,
      allComplete: earned === weekly.length,
      done: earned,
      total: weekly.length,
      text: `· ${earned}/${weekly.length} this week`,
      label: `${earned} of ${weekly.length} done this week`
    };
  }
  const firsts = questsOf(status).filter(quest => sectionOf(quest) === FIRSTS);
  if (!firsts.length) return { visible: false, allComplete: false, text: '' };
  const done = firsts.filter(questDone).length;
  if (done === firsts.length) {
    return {
      visible: true,
      allComplete: true,
      done,
      total: firsts.length,
      text: '· All complete',
      label: 'all complete'
    };
  }
  return {
    visible: true,
    allComplete: false,
    done,
    total: firsts.length,
    text: `· ${done}/${firsts.length}`,
    label: `${done} of ${firsts.length} done`
  };
}

/**
 * How long until this week's quests open again, in milliseconds, for a panel
 * that stays open across Monday 00:00 (quests-this-week FR36): the server says
 * when (`week.resets_at`), and the panel reads the list again a second after.
 * Null when no weekly quest applies, the time is unreadable, or this browser's
 * clock disagrees with the server's (the reset already passed here, or is more
 * than a week away): a re-read then would only find the same week again.
 */
export function weekResetDelay(status, now = Date.now()) {
  const at = Date.parse(String(status?.week?.resets_at || ''));
  if (!Number.isFinite(at) || at <= now || at - now > WEEK_MS) return null;
  return at - now + 1000;
}

// A week and a day: the longest a week can still have to run, with room for a
// daylight-saving hour.
const WEEK_MS = 8 * 24 * 60 * 60 * 1000;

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
  const milestone = sectionOf(quest) === MILESTONES;
  // A weekly quest or a milestone counted in steps shows "1 of 3" and, while
  // open, a bar (FR31, quests-milestones FR41). One finished by a single act has
  // no count to show, and neither has a count the server could not read.
  const target = Number(quest?.target || 0);
  const progress = Math.min(Math.max(Number(quest?.progress || 0), 0), target);
  const counted = (weekly || milestone) && target > 1;
  // What a reached milestone actually paid. One reached before milestones paid
  // shows its tick and no amount (quests-milestones D14).
  const earned = milestone ? Number(quest?.earned_craft || 0) : weekly ? reward : 0;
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
    stateWord: done ? (milestone ? 'Reached' : 'Done') : locked ? 'Locked' : '',
    note: locked ? String(quest?.locked_reason || '').trim() : '',
    href: !done && !locked && quest?.action_url ? String(quest.action_url) : '',
    actionLabel: String(quest?.action_label || '').trim(),
    rewardText: !done && reward > 0 ? `+${reward} Craft` : '',
    // What a weekly quest earned this week, shown in place of its reward until
    // it resets, or what reaching a milestone paid. Words, so "earned" never
    // rests on the mark's colour.
    earnedText: done && earned > 0 ? `Earned +${earned}` : '',
    progressText: counted ? `${progress} of ${target}` : '',
    // The bar's fill, 0–100, or null when the row has no bar.
    progressPercent: counted && !done ? Math.round((progress / target) * 100) : null,
    fix
  };
}

/**
 * "N done" for the folded line of a section's finished quests (FR7); "N
 * reached" for the milestones.
 */
export function doneLineText(section) {
  const count = section?.doneRows?.length || 0;
  return section?.id === MILESTONES ? `${count} reached` : `${count} done`;
}

/** Whether a quest is a milestone, for the toast that says it was reached. */
export function questIsMilestone(quest) {
  return sectionOf(quest) === MILESTONES;
}
