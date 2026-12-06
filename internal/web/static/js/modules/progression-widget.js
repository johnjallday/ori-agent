// progression-widget.js — the Quests flyout content, driven by Progression.
//
// Fetches GET /api/progression and draws Home's Quests flyout: the "Next up"
// card, then the list's sections ("Things to try" in PR 1) from quest-list.js,
// the same functions Personal HQ's Quests panel draws from. Shows a toast when
// a quest newly completes, and lets the card's optional quest be put off
// (POST /api/progression/skip, "Do this later"). Purely additive: no-op on
// pages without the #questLog element (tasks/prd-quests-one-list.md).
//
// Issue #334: the compact #cockpitQuestsToggle header button is this
// widget's own always-available entry point — home-workspace-cockpit.js owns
// opening/closing the #cockpitQuestsFlyout it sits beside (one shared header
// panel state for Updates/Quests/Quick Capture), while this module owns
// everything inside: the compact summary text, the full tier content, and
// quest actions. The two coordinate through the narrow window.OriHomeCockpit
// seam rather than a direct import, matching how this module already reads
// #questLog's DOM instead of exporting a controller.
//
// The server-side `dismissed` field and its /api/progression/dismiss
// endpoint stay wired for backward compatibility (a prior collapsed value
// must never hide the compact trigger — FR33), but no longer gate anything
// here: a fresh Home load is compact-only because the FLYOUT starts closed,
// not because content is dismissed. Collapsing now closes the flyout instead
// of persisting a dismissed preference (FR34: no new persisted preference is
// required, and none is added).
//
// Pure helpers are exported (loaded as type="module") so progression-widget.test.js
// can exercise the compact-summary, card, row and toast decisions without a
// DOM.

import { loadOnboardingStatus, onboardingGateDecision } from './onboarding-gate.js';
import {
  doneLineText,
  questIsMilestone,
  questRowView,
  questSections,
  questsSummary
} from './quest-list.js';
import {
  confirmFilingExpansion,
  filingExpansionView,
  filingPurchaseNotice,
  renderFilingExpansion
} from './filing-expansion.js';
import { ECONOMY_CHANGED_EVENT, notifyEconomyChanged } from './economy-harvest.js';
import {
  FOLDER_QUEST_ACTION_URL,
  folderOfferView,
  folderOutcomeNote,
  handoffNames,
  renderSetupLines
} from './personal-assistant-folder.js';

/**
 * The compact summary shown on the always-available Quests header button
 * (Issue #334; tasks/prd-quests-one-list.md FR14): "Quests · N/M", or
 * "Quests · All complete". The "Quests" label is the button's own; this is the
 * text beside it.
 *
 * `visible: false` means there is nothing truthful to show yet (onboarding
 * gate not open, fetch not landed, or a malformed/empty response) — the
 * caller keeps the trigger hidden rather than showing an empty summary.
 * Deliberately a done/total reading distinct in both shape and wording from
 * the Updates attention badge's bare number, so achievement progress and
 * items-needing-attention can never be confused (FR28 of #334).
 */
export function compactSummaryView(status) {
  return questsSummary(status);
}

// FIRST_LOOK_ACTION_URL is the prefix of the server-supplied action that runs in
// place (Start first look, Try again) instead of navigating.
export const FIRST_LOOK_ACTION_URL = '/?quest=folder-first-look';

/**
 * The "Next up" card (FR16). The server picks the quest (`next_quest`): the
 * first open one in list order that can be started; one put off only when no
 * other can be (FR6); and, when nothing can be started, the first lock with a
 * fix, which the card offers. The card shows that quest as the list resolves
 * it, with its reward, its reason, its action and, for an optional quest not
 * yet put off, "Do this later". No quest open: no card. This module knows no
 * quest IDs.
 */
export function firstMissionView(status) {
  const pick = status?.next_quest;
  if (!pick?.id) return { visible: false };
  const missions = Array.isArray(status?.missions) ? status.missions : [];
  const quest = missions.find(mission => mission?.id === pick.id) || pick;
  if (quest.status === 'completed') return { visible: false };

  const putOff = quest.status === 'skipped';
  const locked = quest.locked === true && !!quest.locked_action;
  const held = quest.locked === true && !locked;
  const inProgress = !locked && !held && !!quest.in_progress;
  const actionURL = locked ? '/?panel=today' : held ? '' : quest.action_url || '';
  const reward = Number(quest.reward_craft || 0);

  return {
    visible: true,
    questID: quest.id,
    kicker: 'Next up',
    completed: false,
    skipped: putOff,
    inProgress,
    locked,
    // What opens the lock, as the server names it: {kind, label}.
    lockedAction: locked
      ? {
          kind: String(quest.locked_action.kind || ''),
          label: String(quest.locked_action.label || '').trim() || 'Open'
        }
      : null,
    title: quest.title,
    why:
      locked || held ? [quest.why, quest.locked_reason].filter(Boolean).join(' ') : quest.why || '',
    rewardText: reward > 0 ? `+${reward} Craft` : '',
    // Only a state worth a word: the reward chip already says the rest.
    statusLabel: locked || held ? 'Locked' : inProgress ? 'In progress' : '',
    actionLabel: locked
      ? String(quest.locked_action.label || '').trim() || 'Open'
      : quest.action_label || 'Start',
    actionURL,
    // An action the card performs itself, with no page change.
    inPlace: actionURL.indexOf(FIRST_LOOK_ACTION_URL) === 0,
    showAction: !!actionURL,
    // A locked card offers one action only, and a quest already put off is not
    // put off again.
    showSkip: !!quest.optional && !putOff && !locked && !held
  };
}

// firstMissionOfferView decides whether the assistant's folder offer renders
// inline on the card (FR21): only while the card's mission is the one whose
// Start opens the folder chooser, and only while that mission is open. The
// offer's copy and actions are the chooser's own, so a user who lives in the
// mission list answers the same question with the same buttons. A decided
// offer keeps its outcome note until the mission moves on.
export function firstMissionOfferView(view, offer, confirm = '') {
  if (!view?.visible || view.completed || view.skipped) return { visible: false };
  if (String(view.actionURL || '').indexOf(FOLDER_QUEST_ACTION_URL) !== 0) {
    return { visible: false };
  }
  const offerView = folderOfferView(offer, { confirm });
  if (!offerView.visible) return { visible: false };
  // A one-card setup run keeps its question (progress or what stopped it) and,
  // when stopped, its actions, even though the offer is already decided.
  const inRun = Boolean(offerView.setup);
  // A hire's Adjust sits beside its lines on the drawer's card; here it joins
  // the card's own actions, after them.
  const hire = inRun ? null : offerView.hire || null;
  const actions = offerView.decided && !inRun ? [] : offerView.actions || [];
  return {
    ...offerView,
    inRun,
    hire,
    actions: hire?.adjust ? [...actions, hire.adjust] : actions,
    note: offerView.decided ? folderOutcomeNote(offer) : ''
  };
}

// LOCK_PATH draws the lock mark of a locked row (the reason under the title
// says the same in words, so the mark is decoration).
const LOCK_PATH = 'M8 11V8a4 4 0 0 1 8 0v3M6 11h12v9H6z';

function lockMark(doc) {
  if (typeof doc.createElementNS !== 'function') return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', LOCK_PATH);
  svg.appendChild(path);
  return svg;
}

/**
 * Builds one row of the Quests list from quest-list.js's questRowView: the
 * mark, the title (a link to the quest's action while it can be started), a
 * second line only for a lock's reason, the lock's fix when the server names
 * one, and the reward on every row not yet done.
 *
 * options.doc is the document to build in (a test passes a stub);
 * options.onFix(fix, button) runs a lock's fix.
 */
export function renderQuestRow(q, { doc = document, onFix = () => {} } = {}) {
  const view = questRowView(q);
  const li = doc.createElement('li');
  li.className =
    'quest-item' +
    (view.done ? ' quest-item-done' : '') +
    (view.locked ? ' quest-item-locked' : '');
  li.dataset.questId = view.id;

  const mark = doc.createElement('span');
  mark.className = 'quest-mark';
  mark.setAttribute('aria-hidden', 'true');
  // Distinct mark per state, never colour alone.
  const lock = view.locked ? lockMark(doc) : null;
  if (lock) mark.appendChild(lock);
  else mark.textContent = view.locked ? '🔒' : view.mark;

  const copy = doc.createElement('span');
  copy.className = 'quest-copy';
  const title = doc.createElement(view.href ? 'a' : 'span');
  if (view.href) {
    title.href = view.href;
    if (view.actionLabel && view.actionLabel !== view.title) title.title = view.actionLabel;
  }
  title.className = 'quest-title';
  if (view.stateWord) {
    const word = doc.createElement('span');
    word.className = 'visually-hidden';
    word.textContent = `${view.stateWord}: `;
    title.append(word);
  }
  title.append(view.title);
  copy.append(title);
  if (view.note) {
    const note = doc.createElement('small');
    note.className = 'quest-note';
    note.textContent = view.note;
    copy.append(note);
  }
  // A weekly quest's count, "1 of 3", and its bar while open. The words say
  // the count; the bar only draws it.
  if (view.progressText) {
    const count = doc.createElement('small');
    count.className = 'quest-note quest-progress-text';
    count.textContent = view.progressText;
    copy.append(count);
  }
  if (view.progressPercent !== null) {
    const bar = doc.createElement('span');
    bar.className = 'quest-progress';
    bar.setAttribute('aria-hidden', 'true');
    const fill = doc.createElement('i');
    fill.style.width = `${view.progressPercent}%`;
    bar.append(fill);
    copy.append(bar);
  }
  li.append(mark, copy);

  if (view.fix) {
    const fix = doc.createElement('button');
    fix.type = 'button';
    fix.className = 'quest-fix';
    fix.textContent = view.fix.label;
    fix.addEventListener('click', () => onFix(view.fix, fix));
    li.append(fix);
  }
  if (view.rewardText) {
    const badge = doc.createElement('span');
    badge.className = 'quest-reward' + (view.locked ? ' quest-reward-locked' : '');
    badge.textContent = view.rewardText;
    badge.title = 'Finishing this earns Craft, which builds Farms';
    li.append(badge);
  }
  if (view.earnedText) {
    const earned = doc.createElement('span');
    earned.className = 'quest-earned';
    earned.textContent = view.earnedText;
    li.append(earned);
  }
  return li;
}

// diffAnnouncements is the pure diff between the previously known state and
// an incoming status: which quests newly completed, driving what
// announceChanges() below actually toasts. A quest put off is not a
// completion and never toasts.
export function diffAnnouncements(status, knownCompleted, quietActionURLs = []) {
  const quests = Array.isArray(status?.missions) ? status.missions : [];
  const completedNow = new Set(quests.filter(q => q.status === 'completed').map(q => q.id));
  const newCompletions = [];
  if (knownCompleted !== null) {
    quests.forEach(q => {
      if (
        q.status === 'completed' &&
        !knownCompleted.has(q.id) &&
        !quietActionURLs.includes(q.action_url)
      ) {
        newCompletions.push({ id: q.id, title: q.title, milestone: questIsMilestone(q) });
      }
    });
  }
  return { completedNow, newCompletions };
}

// showDoneRows holds the sections whose "N done · Show" has been pressed: each
// section opens on its own, so showing the finished firsts does not also open
// every reached milestone. It lives only as long as the page (FR7: the choice
// is not remembered between visits).
const showDoneRows = new Set();

/**
 * Builds the list's sections (FR15, FR17): each one's heading with "N of M
 * done", its open rows in list order without the quest on the "Next up" card,
 * and its finished quests folded into one "N done · Show" line that opens them
 * in place (FR7). options.onFix runs a lock's fix; options.onToggleDone re-draws
 * after Show or Hide.
 */
export function renderQuestSections(
  container,
  status,
  { doc = document, omitID = '', onFix = () => {}, onToggleDone = () => {} } = {}
) {
  container.replaceChildren();
  for (const section of questSections(status, { omitID })) {
    const box = doc.createElement('section');
    box.className = 'quest-section';
    box.dataset.section = section.id;
    const headingID = `questSection-${section.id}`;
    box.setAttribute('aria-labelledby', headingID);

    const head = doc.createElement('div');
    head.className = 'quest-section-head';
    const heading = doc.createElement('h3');
    heading.id = headingID;
    heading.className = 'quest-section-title';
    heading.textContent = section.title;
    const count = doc.createElement('span');
    count.className = 'quest-section-count';
    count.textContent = section.countText;
    head.append(heading, count);

    const list = doc.createElement('ul');
    list.className = 'quest-log-list';
    list.dataset.role = 'quests';
    section.open.forEach(q => list.appendChild(renderQuestRow(q, { doc, onFix })));
    if (section.doneRows.length) {
      const line = doc.createElement('li');
      line.className = 'quest-item quest-done-line';
      const mark = doc.createElement('span');
      mark.className = 'quest-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = '✓';
      const text = doc.createElement('span');
      text.className = 'quest-done-count';
      text.textContent = doneLineText(section);
      const shown = showDoneRows.has(section.id);
      const toggle = doc.createElement('button');
      toggle.type = 'button';
      toggle.className = 'quest-done-toggle';
      toggle.textContent = shown ? 'Hide' : 'Show';
      toggle.setAttribute('aria-expanded', shown ? 'true' : 'false');
      toggle.addEventListener('click', () => {
        if (shown) showDoneRows.delete(section.id);
        else showDoneRows.add(section.id);
        onToggleDone(section.id);
      });
      line.append(mark, text, toggle);
      list.appendChild(line);
      if (shown) {
        section.doneRows.forEach(q => list.appendChild(renderQuestRow(q, { doc, onFix })));
      }
    }
    box.append(head, list);
    container.appendChild(box);
  }
}

(function () {
  if (typeof document === 'undefined') return;

  const POLL_MS = 20000;

  let widget = null;
  let restore = null;
  let trigger = null; // #cockpitQuestsToggle — the always-available compact entry point.
  let knownCompleted = null; // Set of completed quest IDs; null until first load.
  let statusRevision = 0;

  function el(role) {
    return widget ? widget.querySelector(`[data-role="${role}"]`) : null;
  }

  /**
   * Reveal/hide the compact trigger and keep its summary text current.
   *
   * Never touches the flyout's own open/closed state — that is
   * home-workspace-cockpit.js's `panel` state alone (FR35: a refresh updates
   * the compact summary and any open flyout in place, never opening/closing
   * either).
   */
  function updateTrigger(status) {
    const view = compactSummaryView(status);
    if (!trigger) return view;
    trigger.hidden = !view.visible;
    // All-complete keeps its text but quiets in the header (CSS keys off this),
    // so a finished quest log stops competing with work still to do.
    trigger.dataset.complete = view.visible && view.allComplete ? 'true' : 'false';
    const summary = trigger.querySelector('[data-role="quests-summary"]');
    if (summary) summary.textContent = view.visible ? view.text : '';
    trigger.setAttribute('aria-label', view.visible ? `Show Quests, ${view.label}` : 'Show Quests');
    return view;
  }

  // The list's sections under the card. The quest on the card is not repeated.
  function renderList(status, shownID) {
    const container = el('sections');
    if (!container) return;
    renderQuestSections(container, status, {
      omitID: shownID,
      onFix: fix => openLockedAction(fix),
      onToggleDone: sectionID => {
        if (!lastStatus) return;
        renderList(
          lastStatus,
          firstMissionView(lastStatus).visible ? firstMissionView(lastStatus).questID : ''
        );
        // Focus returns to the button that was pressed, in its own section, so
        // the flyout stays where the person was reading.
        container
          .querySelector(`[data-section="${sectionID}"] .quest-done-toggle`)
          ?.focus({ preventScroll: true });
      }
    });
  }

  async function fetchStatus() {
    const res = await fetch('/api/progression', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`progression status ${res.status}`);
    return res.json();
  }

  async function postJSON(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!res.ok) throw new Error(`${url} -> ${res.status}`);
    return res.json();
  }

  function toast(message, title) {
    if (window.Toast && typeof window.Toast.success === 'function') {
      window.Toast.success(message, { title: title || 'Quest complete' });
    } else if (typeof window.notifyToast === 'function') {
      window.notifyToast(message, 'success');
    }
  }

  // Diff the incoming status against what we last knew and toast new wins.
  // Skipped on the very first load so a returning user isn't flooded.
  function announceChanges(status) {
    const result = document.getElementById('personalHQResultHost');
    const hqOwnsResult =
      window.OriCreationTransition?.owner?.() === 'personal-hq' || (result && !result.hidden);
    // The HQ welcome/save already announces these results. A second decorative
    // toast can cover its controls at zoom/mobile sizes. Still advance the known
    // completion baseline so it does not replay when that presentation ends.
    const diff = diffAnnouncements(
      status,
      knownCompleted,
      hqOwnsResult ? ['/?quest=build-hq', '/?quest=second-brain'] : []
    );
    diff.newCompletions.forEach(q =>
      toast(q.title, q.milestone ? 'Milestone reached' : 'Quest complete')
    );
    knownCompleted = diff.completedNow;
  }

  async function skipQuest(questID, button) {
    button.disabled = true;
    try {
      const status = await postJSON('/api/progression/skip', { quest_id: questID });
      statusRevision++;
      render(status);
    } catch (_) {
      button.disabled = false;
    }
  }

  // Other Quests-flyout cards need to know what the featured mission offers, so
  // a setup with its own resume card (Email Ops) does not show two Resumes for
  // one destination. The latest view is kept on window for a card that loads
  // after this render, and each change is announced.
  function announceFeaturedMission(view) {
    const featured = {
      visible: !!view.visible,
      completed: !!view.completed,
      actionURL: view.visible ? view.actionURL : ''
    };
    const previous = window.OriFeaturedMission;
    window.OriFeaturedMission = featured;
    if (
      previous &&
      previous.visible === featured.visible &&
      previous.completed === featured.completed &&
      previous.actionURL === featured.actionURL
    ) {
      return;
    }
    window.dispatchEvent(new CustomEvent('ori:featured-mission', { detail: featured }));
  }

  function renderFirstMission(status) {
    const mission = el('first-mission');
    if (!mission) return;

    const view = firstMissionView(status);
    announceFeaturedMission(view);
    if (!view.visible) {
      mission.hidden = true;
      return;
    }

    mission.classList.toggle('is-in-progress', view.inProgress);
    mission.classList.toggle('is-locked', view.locked);
    const kicker = el('first-mission-kicker');
    if (kicker && view.kicker) {
      // Keep the signal dot; replace only the text beside it.
      const signal = kicker.querySelector('.quest-log-first-mission-signal');
      kicker.textContent = '';
      if (signal) kicker.append(signal);
      kicker.append(view.kicker);
    }
    const title = el('first-mission-title');
    const why = el('first-mission-why');
    const state = el('first-mission-status');
    const reward = el('first-mission-reward');
    const action = el('first-mission-action');
    const actionLabel = el('first-mission-action-label');
    const skip = el('first-mission-skip');

    if (title) title.textContent = view.title;
    if (why) why.textContent = view.why;
    if (state) {
      state.textContent = view.statusLabel;
      state.hidden = !view.statusLabel;
    }
    if (reward) {
      reward.textContent = view.rewardText;
      reward.hidden = !view.rewardText;
    }
    if (action) {
      action.hidden = !view.showAction;
      action.href = view.actionURL;
      // Start first look acts in place: tokens are spent on this click, and the
      // card follows the run through the folder module's announcements.
      action.onclick = view.locked
        ? event => {
            event.preventDefault();
            openLockedAction(view.lockedAction);
          }
        : view.inPlace
          ? startFirstLook
          : null;
    }
    if (actionLabel) actionLabel.textContent = view.actionLabel;
    if (skip) {
      skip.hidden = !view.showSkip;
      skip.onclick = view.showSkip ? () => skipQuest(view.questID, skip) : null;
    }
    renderFirstMissionOffer(view);
    mission.hidden = false;
  }

  function startFirstLook(event) {
    event.preventDefault();
    const folder = window.PersonalAssistantFolder;
    if (folder && typeof folder.startFirstLook === 'function') {
      void folder.startFirstLook().then(() => lastStatus && renderFirstMission(lastStatus));
    } else {
      window.location.assign('/?panel=today');
    }
  }

  // The assistant's folder offer, as last announced by personal-assistant-
  // folder.js; undefined until it has said anything, so the card can still
  // ask it directly on a render that comes first.
  let folderOffer;
  // The plan the chooser is confirming on its card ('project', 'tidy', or
  // ''); the mission card follows it.
  let folderConfirm = '';

  function currentFolderOffer() {
    if (folderOffer !== undefined) return folderOffer;
    const api = window.PersonalAssistantFolder;
    return api && typeof api.current === 'function' ? api.current() || null : null;
  }

  // openLockedAction runs the one button that opens a lock. "hq_card" opens the
  // assistant drawer and expands its Home base card, including one deferred with
  // Not now. The widget decides nothing about locking: it only carries the fix.
  function openLockedAction(action) {
    if (!action || action.kind !== 'hq_card') return;
    const panel = window.PersonalAssistantPanel;
    if (!panel || typeof panel.open !== 'function') {
      window.location.assign('/?panel=today');
      return;
    }
    if (!panel.open(document.getElementById('personalAssistantLauncher'))) return;
    window.PersonalAssistantToday?.expand?.();
    window.PersonalAssistantHQCard?.expand?.();
  }

  // openFolderChooser opens the assistant drawer and its chooser: the same two
  // things the mission's Start does, without a page load.
  function openFolderChooser() {
    const panel = window.PersonalAssistantPanel;
    const chooser = window.PersonalAssistantFolder;
    if (!panel || typeof panel.open !== 'function') return;
    if (!panel.open(document.getElementById('personalAssistantLauncher'))) return;
    if (chooser && typeof chooser.open === 'function') chooser.open();
  }

  // renderFirstMissionHire draws who the offer hires and its one question. The
  // brief is kept by the folder card's module, so both surfaces send the same
  // words, and the field is never rewritten while it has focus.
  function renderFirstMissionHire(hire) {
    const box = el('first-mission-offer-hire');
    if (!box) return;
    box.hidden = !hire;
    if (!hire) return;
    const initials = el('first-mission-offer-hire-initials');
    if (initials) initials.textContent = hire.agent.initials;
    const detail = el('first-mission-offer-hire-detail');
    if (detail) detail.textContent = hire.agent.detail;
    const field = el('first-mission-offer-brief-field');
    if (field) field.hidden = !hire.brief;
    const input = el('first-mission-offer-brief');
    if (!input || !hire.brief) return;
    if (!input.dataset.bound) {
      input.dataset.bound = 'true';
      input.addEventListener('input', () =>
        window.PersonalAssistantFolder?.setBrief?.(currentFolderOffer()?.id, input.value)
      );
    }
    if (document.activeElement !== input) {
      const typed = window.PersonalAssistantFolder?.brief?.(currentFolderOffer());
      input.value = typeof typed === 'string' ? typed : hire.brief.value;
    }
  }

  function renderFirstMissionOffer(view) {
    const box = el('first-mission-offer');
    if (!box) return;
    const offer = firstMissionOfferView(view, currentFolderOffer(), folderConfirm);
    box.hidden = !offer.visible;
    if (!offer.visible) return;
    box.dataset.verdict = offer.verdict;
    box.dataset.status = offer.status;

    const headline = el('first-mission-offer-headline');
    if (headline) {
      headline.replaceChildren();
      offer.headline.forEach(part => {
        if (part.strong) {
          const strong = document.createElement('strong');
          strong.textContent = part.text;
          headline.appendChild(strong);
        } else {
          headline.append(part.text);
        }
      });
    }
    renderFirstMissionHire(offer.hire);
    const question = el('first-mission-offer-question');
    if (question)
      question.textContent = offer.decided && !offer.inRun ? offer.note : offer.question;
    // What Ori recognized and what the plan needs, in the folder card's words.
    for (const [role, line] of [
      ['first-mission-offer-recognition', offer.recognitionLine],
      ['first-mission-offer-needs', offer.needsLine]
    ]) {
      const node = el(role);
      if (!node) continue;
      node.textContent = line || '';
      node.hidden = !line;
    }
    const planLines = offer.setup?.lines || offer.plan?.lines || [];
    const plan = el('first-mission-offer-plan');
    if (plan) {
      const raw = currentFolderOffer();
      renderSetupLines(plan, planLines, document, {
        sections: handoffNames(raw?.setup || raw?.plan)
      });
      plan.hidden = !planLines.length;
      plan.setAttribute('aria-label', offer.hire?.linesHeading || 'What Set up does');
    }
    const planHeading = el('first-mission-offer-plan-heading');
    if (planHeading) {
      planHeading.textContent = planLines.length ? offer.hire?.linesHeading || '' : '';
      planHeading.hidden = !planHeading.textContent;
    }
    const status = el('first-mission-offer-status');
    if (status) {
      status.textContent = offer.setup?.statusLine || '';
      status.hidden = !status.textContent;
    }
    const reason = el('first-mission-offer-reason');
    if (reason) {
      reason.textContent = offer.reason;
      reason.hidden = !offer.reason;
    }
    const actions = el('first-mission-offer-actions');
    if (actions) {
      actions.replaceChildren();
      actions.hidden = !offer.actions.length;
      offer.actions.forEach(action => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className =
          action.style === 'primary'
            ? 'btn btn-sm btn-primary'
            : action.style === 'outline'
              ? 'btn btn-sm btn-outline-secondary'
              : 'btn btn-sm btn-link';
        button.dataset.folderAction = action.id;
        button.textContent = action.label;
        button.addEventListener('click', () => {
          if (action.open) {
            openFolderChooser();
            return;
          }
          const api = window.PersonalAssistantFolder;
          if (api && typeof api.act === 'function') api.act(action.id);
        });
        actions.appendChild(button);
      });
    }
  }

  // The status last rendered, so the folder offer can re-render the card on
  // its own announcements without another fetch.
  let lastStatus = null;
  let filingBusy = false;
  let filingUncertain = false;
  let filingNotice = '';

  function currentExpansionView() {
    const view = filingExpansionView(lastStatus);
    if (view.destinations || lastStatus?.filing_expansion?.state === 'destination_unavailable') {
      filingUncertain = false;
    }
    if (view.visible && filingUncertain) {
      view.action = { label: 'Check purchase status', checkOnly: true };
    }
    return view;
  }

  function renderExpansion() {
    renderFilingExpansion(
      el('filing-expansion'),
      currentExpansionView(),
      startFirstLook,
      FIRST_LOOK_ACTION_URL,
      {
        onAction: runExpansionAction,
        busy: filingBusy,
        notice: filingNotice
      }
    );
  }

  async function runExpansionAction() {
    if (filingBusy) return;
    const action = currentExpansionView().action;
    if (!action) return;
    filingBusy = true;
    filingNotice = '';
    renderExpansion();
    let result;
    try {
      result = await confirmFilingExpansion(action, {
        ask: message => window.confirm(message),
        newID: () => window.crypto.randomUUID(),
        request: async body => {
          const res = await fetch('/api/economy/filing-expansion', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(35000)
          });
          const response = await res.json();
          if (!response.filing_expansion || !response.outcome)
            throw new Error('Filing result unavailable');
          return response;
        }
      });
      if (!result) return;
      statusRevision++;
      lastStatus = { ...lastStatus, filing_expansion: result.filing_expansion };
      filingNotice = filingPurchaseNotice(result.outcome);
      filingUncertain = result.outcome === 'unavailable';
      if (result.outcome === 'delivered') window.dispatchEvent(new Event('ori:workspaces-changed'));
      notifyEconomyChanged(result.filing_expansion);
    } catch (_) {
      filingUncertain = true;
      filingNotice = filingPurchaseNotice('unavailable');
    } finally {
      filingBusy = false;
      renderExpansion();
      if (!el('filing-expansion')?.hidden && !el('expansion-action')?.hidden) {
        el('expansion-action')?.focus();
      } else if (result?.outcome === 'delivered') {
        el('expansion-destinations')?.querySelector('a')?.focus();
      }
    }
  }

  function render(status) {
    if (!widget) return;
    lastStatus = status;
    renderExpansion();

    // The compact trigger's visibility/summary is driven by the SAME status
    // the flyout renders from — Issue #334 retired `dismissed` as a gate on
    // either (FR31-FR34): the flyout's open/closed state now lives entirely in
    // home-workspace-cockpit.js's panel state, so this widget only ever decides
    // whether it HAS truthful content to show.
    const summary = updateTrigger(status);
    // #questLogRestore is retired UI (Issue #334) — kept in the template only
    // for id stability, never shown.
    if (restore) restore.hidden = true;

    // No quest applies to this person: nothing truthful to list.
    if (!summary.visible) {
      renderFirstMission(status);
      widget.hidden = true;
      return;
    }

    renderFirstMission(status);
    const shownMission = firstMissionView(status);
    renderList(status, shownMission.visible ? shownMission.questID : '');

    widget.hidden = false;
  }

  async function refresh() {
    const revision = ++statusRevision;
    try {
      const onboardingStatus = await loadOnboardingStatus();
      if (!onboardingGateDecision(onboardingStatus).allowWorkspaceHydration) return;
      const status = await fetchStatus();
      if (revision !== statusRevision) return;
      announceChanges(status);
      render(status);
    } catch (_) {
      // The mission board can keep its last view, but a failed refresh must
      // not leave a stale balance or an actionable price on the optional offer.
      if (
        revision === statusRevision &&
        ['affordable', 'insufficient'].includes(lastStatus?.filing_expansion?.state)
      ) {
        lastStatus = { ...lastStatus, filing_expansion: { state: 'unavailable' } };
        renderExpansion();
      }
    }
  }

  /**
   * The quest log's own "Collapse" control now closes the Quests flyout
   * (FR31) instead of persisting a dismissed preference — home-workspace-
   * cockpit.js owns the flyout's open/closed state, so this widget reaches
   * it through the narrow window.OriHomeCockpit seam rather than a direct
   * import. Falls back to a no-op where that seam is absent (e.g. a page
   * without the cockpit, or a unit test with no DOM wiring).
   */
  function wireControls() {
    const dismissBtn = el('dismiss');
    if (dismissBtn) {
      dismissBtn.addEventListener('click', () => {
        const cockpit = window.OriHomeCockpit;
        if (cockpit && typeof cockpit.closeHeaderPanel === 'function') cockpit.closeHeaderPanel();
      });
    }
  }

  function init() {
    widget = document.getElementById('questLog');
    restore = document.getElementById('questLogRestore');
    trigger = document.getElementById('cockpitQuestsToggle');
    if (!widget) return; // Not the home page.

    wireControls();
    refresh();

    setInterval(refresh, POLL_MS);
    // Refresh when the tab regains focus for snappier completion feedback.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refresh();
    });
    window.addEventListener('ori:progression-refresh', refresh);
    window.addEventListener(ECONOMY_CHANGED_EVENT, refresh);
    // The chooser announces every offer it loads or decides; the card
    // follows without a status fetch.
    document.addEventListener('personal-assistant:folder-offer', event => {
      folderOffer = event.detail?.offer || null;
      folderConfirm = String(event.detail?.confirm || '');
      if (lastStatus) renderFirstMission(lastStatus);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
