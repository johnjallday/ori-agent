// The HQ's Quests panel: the same list as Home's Quests button, from
// GET /api/progression (tasks/prd-quests-one-list.md FR19-FR23). One automatic
// invitation on a new HQ; the header remains a voluntary door. The overlay
// survives HQ repaints and hands every action to its existing owner: pressing a
// quest goes straight to it (D8).
import { offerOnEntry, offerKey } from './hq-guided-entry.js';
import { HQ_LABELS as L } from './hq-labels.js';
import { firstVisitView, firstVisitResolved, hqQuestView, hqQuestsPath } from './hq-first-visit.js';
import { doneLineText, questSections, weekResetDelay } from './quest-list.js';
import { reviewNames, saveReviewedTools, toolsReceipt } from './hq-guided-apps.js';
import { buildHQStation, builtHQStations } from './hq-station-catalog.js';
import { emailNextStep } from './hq-guided-email.js';
import {
  beginHQAttempt,
  bindEmailAttempt,
  currentHQAttempt,
  dismissToolsReceipt,
  receiptHint,
  markReturned,
  guidedReturnURL,
  handoffURL
} from './hq-guided-attempt.js';
import { folderReceipt } from './hq-guided-folder.js';
import { workspaceOverlayCoordinator } from './workspace-overlay-coordinator.js';
import { BriefWeatherSetup } from './brief-weather-setup.js';

const escape = value =>
  String(value ?? '').replace(
    /[&<>"']/g,
    ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );
const DOOR = '[data-hq-firstvisit-action="open"]';
const OVERLAY = 'hq-suggestions';
const guideMark = `<svg class="ws-hq-guide-mark" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="m16.5 7.5-3 6-6 3 3-6z"/></svg>`;
const lockMark =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><path d="M8 11V8a4 4 0 0 1 8 0v3M6 11h12v9H6z"/></svg>';

/**
 * One row of the Quests panel, from hq-first-visit.js's hqQuestView. An open
 * quest is a button when the panel runs it and a link when it leads elsewhere;
 * a locked or done quest has nothing to press. Done and locked rows say so in
 * words too, not only by their mark.
 */
export function hqQuestRowHTML(quest) {
  const view = hqQuestView(quest);
  const word = view.stateWord
    ? `<span class="visually-hidden">${escape(view.stateWord)}: </span>`
    : '';
  // A weekly quest's count in words, and its bar while open (quests-this-week
  // FR31); the bar only draws what the words say.
  const progress = view.progressText ? `<small>${escape(view.progressText)}</small>` : '';
  const bar =
    view.progressPercent !== null
      ? `<span class="ws-hq-quest-progress" aria-hidden="true"><i style="width: ${Number(view.progressPercent)}%"></i></span>`
      : '';
  const copy = `<span class="ws-hq-quest-copy"><strong>${word}${escape(view.title)}</strong>${view.note ? `<small>${escape(view.note)}</small>` : ''}${progress}${bar}</span>`;
  const mark = `<span class="ws-hq-quest-mark" aria-hidden="true">${view.done ? '✓' : view.locked ? lockMark : '○'}</span>`;
  const chip = view.rewardText
    ? `<span class="ws-hq-quest-reward${view.locked ? ' is-locked' : ''}">${escape(view.rewardText)}</span>`
    : view.earnedText
      ? `<span class="ws-hq-quest-earned">${escape(view.earnedText)}</span>`
      : '';
  const id = escape(view.id);
  if (view.run)
    return `<li><button type="button" class="ws-hq-quest" data-hq-firstvisit-action="quest" data-hq-quest="${id}">${mark}${copy}${chip}</button></li>`;
  if (view.href)
    return `<li><a class="ws-hq-quest" data-hq-firstvisit-action="continue" data-hq-quest="${id}" href="${escape(view.href)}">${mark}${copy}${chip}</a></li>`;
  return `<li><div class="ws-hq-quest${view.locked ? ' is-locked' : ''}${view.done ? ' is-done' : ''}" data-hq-quest="${id}">${mark}${copy}${chip}</div></li>`;
}

/**
 * The panel's list: each section that holds a quest, its "N of M done", its
 * open rows in list order and its done ones folded under "N done · Show"
 * (FR7, FR20), or "N reached · Show" for the milestones. The same sections,
 * order, ticks, locks and rewards as Home's. `showDone` names the sections whose
 * Show was pressed (a Set of section ids), or `true` for every section.
 */
export function hqQuestListHTML(missions, { showDone = false } = {}) {
  const shown = id => showDone === true || (showDone instanceof Set && showDone.has(id));
  return questSections({ missions })
    .map(section => {
      const open = section.open.map(hqQuestRowHTML).join('');
      const expanded = shown(section.id);
      const doneLine = section.doneRows.length
        ? `<li class="ws-hq-quest-done-line"><span class="ws-hq-quest-mark" aria-hidden="true">✓</span><span>${escape(doneLineText(section))}</span><button type="button" data-hq-firstvisit-action="toggle-done" data-hq-section="${escape(section.id)}" aria-expanded="${expanded}">${expanded ? 'Hide' : 'Show'}</button></li>` +
          (expanded ? section.doneRows.map(hqQuestRowHTML).join('') : '')
        : '';
      return `<section class="ws-hq-quest-section" data-section="${escape(section.id)}" aria-labelledby="hq-quests-${escape(section.id)}"><div class="ws-hq-quest-head"><h3 id="hq-quests-${escape(section.id)}">${escape(section.title)}</h3><span>${escape(section.countText)}</span></div><ul>${open}${doneLine}</ul></section>`;
    })
    .join('');
}

// The panel's own steps for the actions that run inside it: the mailbox's
// state for email, and the recent-apps review.
const choices = Object.freeze({
  email: [
    'Connect email',
    'Bring your mailbox into Email Ops.',
    'Email Ops reads and searches a linked mailbox. Setup can create an Email Ops workspace. Nothing is sent.'
  ],
  apps: [
    'Scan recent apps',
    'Choose tools to keep in your profile.',
    'Look for app use in the last seven days on this computer, where available. Review the names first. Only tools you select and save are added to Profile.'
  ]
});

// The brief's weather invitation. Not a guided handoff: the whole setup runs
// here, and "Not now" is remembered so it is not offered again. Daily Brief
// settings → Weather stays available either way.
const WEATHER_CHOICE = Object.freeze([
  'Make my morning brief useful',
  'Add weather to your Daily Brief.',
  'Choose a daily forecast, or a heads-up when rain is forecast for a time you’re outside. Nothing is added until you preview it.'
]);

export class HQFirstVisitCard {
  constructor(owner) {
    this.owner = owner;
    this.explicitEntry =
      typeof window !== 'undefined' && window.location && !offerOnEntry(window.location);
    this.state = typeof document === 'undefined' ? '' : document.body?.dataset?.hqFirstVisit || '';
    this.missions = null;
    this.guidedHQ = typeof document === 'undefined' ? '' : document.body?.dataset?.guidedHq || '';
    this.started = false;
    this.busy = false;
    this.error = '';
    this.resolvedOnLoad = null;
    this.node = null;
  }

  view() {
    return firstVisitView({
      state: this.state,
      missions: this.missions,
      notes: this.owner.notesState().secondBrain,
      resolvedOnLoad: this.resolvedOnLoad === true && !this.error
    });
  }

  ensure() {
    if (
      this.node &&
      (!this.owner.active ||
        !['details', 'map'].includes(this.owner.viewMode) ||
        this.id !== this.owner.workspaceId())
    )
      this.close(false);
    if (this.started || !this.owner.isPersonalHQ()) return;
    this.started = true;
    if (typeof window !== 'undefined') {
      window.addEventListener?.('pagehide', () => this.close(false));
      window.addEventListener?.('pageshow', event => {
        if (event.persisted) {
          this.close(false);
          this.checkedAttempt = null;
          void this.loadReturn();
          void this.load();
        }
      });
    }
    if (this.state !== 'pending') return;
    this.owner.requestNotesData();
    void this.load();
  }

  // Reads the list. A first visit reads it on its own; the open panel reads it
  // whenever it opens (force), so a returning visitor's ticks are current.
  async load({ force = false } = {}) {
    if (this.loading || (!force && this.state !== 'pending')) return;
    const id = this.owner.workspaceId();
    this.loading = true;
    this.error = '';
    try {
      const payload = await this.owner.stationJSON('/api/progression');
      if (id !== this.owner.workspaceId()) return;
      if (!Array.isArray(payload?.missions)) throw new Error('missing missions');
      if (this.resolvedOnLoad === null) this.resolvedOnLoad = firstVisitResolved(payload.missions);
      this.missions = payload.missions;
      this.armWeekReset(payload);
    } catch (_) {
      this.error = L.firstVisitLoadError;
    } finally {
      this.loading = false;
    }
    if (this.view().finishSilently) await this.finish();
    else if (this.owner.active) this.owner.render();
    this.paint();
    // The missions are what the assistant's greeting waits for.
    this.owner.notifyHQGreeting?.();
  }

  // A panel left open across Monday 00:00 reads the list again then, so its
  // weekly rows open again without a reload (quests-this-week FR36). Only an
  // open panel keeps the timer; closing it clears the timer.
  armWeekReset(status) {
    clearTimeout(this.weekTimer);
    this.weekTimer = null;
    const delay = weekResetDelay(status);
    if (!this.node || delay === null) return;
    this.weekTimer = setTimeout(() => {
      this.weekTimer = null;
      if (this.node) void this.load({ force: true });
    }, delay);
  }

  available() {
    return Boolean(
      this.guidedHQ && this.owner.isPersonalHQ() && this.guidedHQ === this.owner.workspaceId()
    );
  }

  door() {
    return this.owner.container?.querySelector?.(DOOR);
  }

  async loadReturn() {
    if (!this.available() || typeof window === 'undefined') return;
    const hint = receiptHint(window.location, this.owner.workspaceId());
    if (!hint || hint.path === 'workspace') {
      this.checkedAttempt = null;
      this.returnRead = null;
      if (this.receipt) {
        this.receipt = null;
        if (this.owner.active) this.owner.render();
      }
      return;
    }
    if (this.checkedAttempt === hint.attempt) return;
    this.checkedAttempt = hint.attempt;
    const readToken = Symbol();
    this.returnRead = readToken;
    let result;
    try {
      const read = url => this.owner.stationJSON(url);
      result =
        hint.path === 'apps'
          ? await toolsReceipt(hint, read)
          : hint.path === 'email'
            ? await emailNextStep(read, hint)
            : await folderReceipt(hint, read);
    } catch (_) {
      /* unavailable, not completed */
    }
    if (
      this.returnRead !== readToken ||
      receiptHint(window.location, this.owner.workspaceId())?.attempt !== hint.attempt
    )
      return;
    markReturned(hint);
    if (result?.href && hint.path === 'email' && result.label !== 'Review email in Email Ops')
      result = { ...result, href: handoffURL(result.href, hint) };
    this.receipt = result || {
      text: 'The result could not be verified. Reload to check again.'
    };
    if (this.owner.active) this.owner.render();
  }

  receiptHTML() {
    if (this.receipt?.savedAttempt) {
      return `<section class="ws-hq-tools-receipt" data-guided-receipt><span role="status">${escape(this.receipt.text)}</span><a href="${escape(this.receipt.href)}">Review tools in Profile</a><button type="button" class="ws-cmd-nav-btn" data-dismiss-tools-receipt="${escape(this.receipt.savedAttempt)}">Dismiss</button></section>`;
    }
    const projects = this.receipt?.offer?.projects || [];
    const draft = p =>
      this.receipt.offer.writable || this.receipt.offer.setup
        ? `<button type="button" class="ws-cmd-nav-btn" data-documents-draft="${escape(p.ref)}">Draft ${escape(p.name)} note</button>`
        : '';
    const decision = this.receipt?.offer?.decision;
    const action = (id, label) =>
      `<button type="button" class="ws-cmd-nav-btn" data-documents-action="${id}">${escape(label)}</button>`;
    let evidence = projects
      .map(
        (p, i) =>
          `${i === 0 ? draft(p) : ''}<details><summary>Review ${escape(p.location)}</summary><p>The folder report found ${escape(p.evidence)} here. No file text was used.</p>${i > 0 ? draft(p) : ''}</details>`
      )
      .join('');
    if (decision?.state === 'dismissed')
      evidence = `<details><summary>Review project choices</summary>${evidence}</details>`;
    else if (decision)
      evidence =
        decision.state === 'saved'
          ? action('open', `Open ${decision.name} note`)
          : decision.state === 'pending'
            ? action('recover', 'Check save confirmation')
            : '';
    else if (projects.length && (this.receipt.offer.writable || this.receipt.offer.setup))
      evidence += action('dismiss', 'Not now');
    if (this.receipt?.checkAgain) evidence += action('check', 'Check again');
    const vaults = (this.receipt?.offer?.vaults || [])
      .map(
        v =>
          `<button type="button" class="ws-cmd-nav-btn" data-documents-vault="${escape(v.ref)}">Connect ${escape(v.location)} read-only</button>`
      )
      .join('');
    const notes =
      this.receipt?.offer &&
      (decision?.state === 'unverified' ||
        (!this.receipt.offer.writable && !this.receipt.offer.setup))
        ? '<a href="/my-notes">Open Notes</a> '
        : '';
    return this.receipt
      ? `<section class="ws-cmd-card" role="status" data-guided-receipt><strong>From your assistant</strong><p>${escape(this.receipt.text)}</p>${evidence}${vaults}${notes}${this.receipt.href ? `<a href="${escape(this.receipt.href)}">${escape(this.receipt.label)}</a>` : ''}</section>`
      : '';
  }

  headerHTML() {
    if (!this.available()) return '';
    return `<button type="button" class="ws-cmd-nav-btn ws-hq-suggestions-trigger" data-hq-firstvisit-action="open" aria-haspopup="dialog" aria-controls="${OVERLAY}" aria-expanded="${Boolean(this.node)}">${guideMark}${escape(L.firstVisitTitle)}</button>`;
  }

  html() {
    const offer = this.path === 'offer-email';
    const weather = this.path === 'weather';
    const choice = offer
      ? [
          'Add Email to HQ?',
          '',
          'The station gives you a place to review mail. Connecting a mailbox is a separate step: Email Ops can then read and search it. Nothing is sent.'
        ]
      : weather
        ? WEATHER_CHOICE
        : choices[this.path];
    const weatherDone = weather && this.weatherSetup?.state.step === 'done';
    const [footerLabel, footerAction] = weather
      ? weatherDone
        ? ['Done', 'close']
        : ['Not now', 'weather-not-now']
      : [offer ? 'Not now' : 'Maybe later', 'close'];
    const link = (url, label) =>
      `<li><a class="ws-hq-suggestion" data-hq-firstvisit-action="continue" href="${escape(handoffURL(url, this.attempt))}">${label}</a></li>`;
    const steps = offer
      ? `<li><button type="button" class="ws-hq-suggestion" data-hq-firstvisit-action="build-email"${this.buildingEmail ? ' disabled' : ''}>${this.buildingEmail ? 'Building…' : 'Build station'}</button></li>`
      : this.path === 'email'
        ? this.email?.setup
          ? '<li><button type="button" class="ws-hq-suggestion" data-hq-firstvisit-action="setup">Review mailbox setup</button></li>'
          : this.email?.href
            ? link(this.email.href, this.email.label)
            : ''
        : this.path === 'apps'
          ? this.appSteps()
          : weather
            ? '<li class="ws-hq-weather-host" data-weather-host></li>'
            : '';
    const body = this.path ? `<ul>${steps}</ul>` : this.questListHTML();
    const reopen = L.firstVisitReopen.replace(
      '{title}',
      `<strong>${escape(L.firstVisitTitle)}</strong>`
    );
    return `<section id="${OVERLAY}" class="ws-hq-suggestions" data-hq-firstvisit role="dialog"${this.sheet ? ' aria-modal="true"' : ''} aria-labelledby="hq-suggestions-title" aria-describedby="hq-suggestions-hint" tabindex="-1">
      <header><div><small class="ws-hq-guide-label">${guideMark}Your assistant · ${escape(L.firstVisitTitle)}</small><h2 id="hq-suggestions-title">${choice ? choice[0] : escape(L.firstVisitHeading)}</h2><p id="hq-suggestions-hint">${choice ? choice[2] : escape(L.firstVisitLead)}</p></div><button type="button" data-hq-firstvisit-action="close" aria-label="${escape(L.firstVisitClose)}">×</button></header>
      ${this.path === 'email' || (offer && this.email?.text) ? `<p role="status">${escape(this.email?.text || 'Checking Email Ops…')}</p>` : ''}${body}
      <footer><p id="hq-suggestions-reopen">${weather ? 'You can also set this up later in Daily Brief settings, under <strong>Weather</strong>.' : reopen}</p><button type="button" data-hq-firstvisit-action="${footerAction}" aria-describedby="hq-suggestions-reopen"${(offer && this.buildingEmail) || (weather && this.weatherBusy) ? ' disabled' : ''}>${footerLabel}</button></footer>
    </section>`;
  }

  // The list as the panel shows it: loading, failed with a retry, or the
  // sections of quests (FR20).
  questListHTML() {
    if (!Array.isArray(this.missions)) {
      return this.error
        ? `<div class="ws-hq-quests-status"><p role="status">${escape(this.error)}</p><button type="button" class="ws-cmd-nav-btn" data-hq-firstvisit-action="retry">${escape(L.firstVisitRetry)}</button></div>`
        : `<p class="ws-hq-quests-status" role="status">${escape(L.firstVisitLoading)}</p>`;
    }
    return `<div class="ws-hq-quests">${hqQuestListHTML(this.missions, { showDone: this.showDone })}</div>`;
  }

  appSteps() {
    const ctl = (action, label, disabled = false) =>
      `<li><button type="button" class="ws-hq-suggestion" data-hq-firstvisit-action="${action}"${disabled ? ' disabled' : ''}>${label}</button></li>`;
    const status = this.appMessage ? `<li role="status">${escape(this.appMessage)}</li>` : '';
    if (!this.names)
      return (
        status +
        ctl('scan', this.appBusy ? 'Checking…' : 'Start scan', this.appBusy || !this.attempt)
      );
    return (
      status +
      this.names
        .map(
          (name, i) =>
            `<li><label class="ws-hq-suggestion"><input type="checkbox" data-tool-index="${i}"${this.appBusy ? ' disabled' : ''}${this.selected.has(i) ? ' checked' : ''}> ${escape(name)}</label></li>`
        )
        .join('') +
      ctl('save', 'Save selected tools', !this.selected.size || this.appBusy) +
      ctl('none', 'Save none', this.appBusy)
    );
  }

  async appAction(action) {
    if (this.appBusy || !this.attempt) return;
    const hint = this.attempt,
      node = this.node;
    const active = () => this.node === node && this.attempt === hint;
    const post = async (url, data) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (!response.ok)
        throw Error(
          response.status === 503
            ? 'Recent app evidence is unavailable on this host.'
            : 'The request failed. Try again or check Profile.'
        );
      return response.json();
    };
    this.appBusy = true;
    this.appMessage = '';
    this.paint();
    try {
      if (action === 'scan') {
        const names = reviewNames(
          (await post('/api/onboarding/detect?scope=recent-use', {})).names
        );
        if (!active()) return;
        this.names = names;
        this.selected = new Set();
        this.appMessage = names.length
          ? 'Choose tools to add to Profile.'
          : 'No recently used apps found.';
      } else {
        const status = (await this.owner.stationJSON('/api/personal-hq/status'))?.status;
        const url = guidedReturnURL(hint, status);
        if (!active()) return;
        if (!url) throw Error('The starting HQ could not be verified. Reopen the review.');
        await saveReviewedTools(
          hint,
          action === 'none' ? [] : this.names.filter((_, i) => this.selected.has(i)),
          post
        );
        if (!active()) return;
        this.close();
        if (this.owner.viewMode !== 'details')
          this.owner.setCommandViewMode('details', { focus: false });
        window.history.replaceState(window.history.state, '', url);
        this.checkedAttempt = null;
        await this.loadReturn();
        this.door()?.focus({ preventScroll: true });
      }
    } catch (err) {
      if (active()) this.appMessage = err.message;
    } finally {
      if (active()) {
        this.appBusy = false;
        this.paint();
      }
    }
  }

  bind() {
    void this.loadReturn();
    const dismiss = this.owner.container?.querySelector?.('[data-dismiss-tools-receipt]');
    if (dismiss) {
      dismiss.onclick = () => {
        if (!dismissToolsReceipt(this.owner.workspaceId(), dismiss.dataset.dismissToolsReceipt))
          return;
        void this.loadReturn();
        this.door()?.focus({ preventScroll: true });
      };
    }
    const refresh = () => {
      this.checkedAttempt = null;
      return this.loadReturn();
    };
    const returnFocus = async hint => {
      if (receiptHint(window.location, this.owner.workspaceId())?.attempt !== hint.attempt) return;
      await refresh();
      if (
        receiptHint(window.location, this.owner.workspaceId())?.attempt !== hint.attempt ||
        !this.owner.active
      )
        return;
      const controls =
        this.owner.container?.querySelectorAll?.(
          '[data-guided-receipt] button,[data-guided-receipt] summary,[data-guided-receipt] a'
        ) || [];
      [...controls].find(el => el.getClientRects().length)?.focus({ preventScroll: true });
    };
    for (const b of this.owner.container?.querySelectorAll?.('[data-documents-action]') || []) {
      b.onclick = async () => {
        const hint = receiptHint(window.location, this.owner.workspaceId());
        if (!hint?.workspace || !this.available()) return;
        const offer = this.receipt?.offer;
        const action = b.dataset.documentsAction;
        if (action === 'check') {
          await refresh();
          return;
        }
        if (action === 'open') {
          await window.PersonalAssistantSecondBrain?.openDocumentsDraft?.({
            hint,
            offer,
            trigger: b,
            result: offer.decision,
            onClose: () => returnFocus(hint)
          });
          return;
        }
        const payload =
          action === 'dismiss'
            ? { report: offer.report, candidate: offer.projects[0].ref }
            : { request_id: offer.decision.request_id };
        try {
          const r = await fetch(
            `/api/personal-assistant/folder-agent/${encodeURIComponent(hint.workspace)}/documents-draft/${action}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ hq: hint.hq, attempt: hint.attempt, ...payload })
            }
          );
          if (!r.ok) throw Error();
        } catch (_) {
          if (receiptHint(window.location, this.owner.workspaceId())?.attempt !== hint.attempt)
            return;
          this.receipt = {
            ...this.receipt,
            checkAgain: true,
            text: 'That decision could not be confirmed. Check again.'
          };
          this.owner.render();
          return;
        }
        await refresh();
      };
    }
    for (const button of this.owner.container?.querySelectorAll?.('[data-documents-draft]') || []) {
      button.onclick = () => {
        const hint = receiptHint(window.location, this.owner.workspaceId());
        const offer = this.receipt?.offer;
        const project = offer?.projects?.find(p => p.ref === button.dataset.documentsDraft);
        if (!hint?.workspace || !project || !this.available()) return;
        void window.PersonalAssistantSecondBrain?.openDocumentsDraft?.({
          hint,
          offer,
          project,
          trigger: button,
          onClose: () => returnFocus(hint)
        });
      };
    }
    for (const b of this.owner.container?.querySelectorAll?.('[data-documents-vault]') || []) {
      b.onclick = async () => {
        const hint = receiptHint(window.location, this.owner.workspaceId());
        const offer = this.receipt?.offer;
        const v = offer?.vaults?.find(row => row.ref === b.dataset.documentsVault);
        if (!hint?.workspace || !v) return;
        try {
          const r = await fetch(
            `/api/personal-assistant/folder-agent/${encodeURIComponent(hint.workspace)}/documents-draft/vault`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                hq: hint.hq,
                attempt: hint.attempt,
                report: offer.report,
                candidate: v.ref
              })
            }
          );
          const value = await r.json();
          if (!r.ok || !value.selection_token) throw Error();
          if (receiptHint(window.location, this.owner.workspaceId())?.attempt !== hint.attempt)
            return;
          const surface = await window.PersonalAssistantSecondBrain.connectSelection({
            selectionToken: value.selection_token,
            name: v.name,
            path: v.location,
            trigger: b
          });
          if (surface !== 'wizard') window.PersonalAssistantPanel?.open?.();
        } catch (_) {
          if (receiptHint(window.location, this.owner.workspaceId())?.attempt !== hint.attempt)
            return;
          this.receipt = {
            ...this.receipt,
            text: 'The vault could not be verified. Open Notes to check your connection.'
          };
          this.owner.render();
        }
      };
    }
    this.door()?.addEventListener?.('click', () => (this.node ? this.close() : this.open()));
    this.paint();
    if (this.openLinkedQuest()) return;
    if (!this.door() || this.entryChecked || this.state !== 'pending' || !this.owner.active) return;
    this.entryChecked = true;
    if (
      this.explicitEntry ||
      !offerOnEntry(window.location) ||
      workspaceOverlayCoordinator().openIds().length ||
      document.querySelector(
        '.modal.show, dialog[open], .offcanvas.show, #personalAssistantPanel:not([hidden])'
      ) ||
      document.activeElement !== document.body
    )
      return;
    try {
      const key = offerKey(this.owner.workspaceId());
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, '1');
      document.body.dataset.guidedOfferedHere = '1';
    } catch (_) {
      return;
    }
    this.open();
  }

  // A link from Home's Quests list to a quest that runs here
  // (`?quests=apps` or `?quests=weather`) opens the panel on that quest, once
  // (FR13). The parameter is removed so a reload does not open it again, and
  // the link stands in for the automatic first-visit invitation.
  openLinkedQuest() {
    if (this.linkHandled || typeof window === 'undefined' || !window.location) return false;
    const path = hqQuestsPath(window.location.search);
    if (!path || !this.door() || !this.owner.active || !this.available()) return false;
    this.linkHandled = true;
    this.entryChecked = true;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('quests');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    } catch (_) {
      /* the panel still opens */
    }
    this.open();
    void this.act(path);
    return true;
  }

  open() {
    if (this.node || !this.available()) return;
    this.path = '';
    this.weatherSetup = null;
    // "N done · Show" is not remembered between visits (FR7). Each section
    // opens on its own.
    this.showDone = new Set();
    void this.load({ force: true });
    this.id = this.owner.workspaceId();
    this.sheet = window.matchMedia('(max-width: 600px)').matches;
    this.owner.hqTipLayer?.hide?.('scope');
    this.node = document.createElement('div');
    this.node.className = `ws-cmd ws-hq-suggestions-layer${this.sheet ? ' is-sheet' : ''}`;
    document.body.appendChild(this.node);
    this.paint();
    this.node.addEventListener('click', event => {
      const control = event.target.closest('[data-hq-firstvisit-action]');
      if (!control || control.disabled) return;
      const action = control.getAttribute('data-hq-firstvisit-action');
      if (control.tagName === 'A') {
        // Let the browser own links (including modifier-click); no folder work
        // starts here. The existing Home consent card owns the next action.
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) this.close(false);
      } else void this.act(action, control);
    });
    this.node.addEventListener('change', event => {
      const input = event.target.closest('[data-tool-index]');
      if (!input || this.appBusy) return;
      const index = Number(input.dataset.toolIndex);
      if (input.checked) this.selected.add(index);
      else this.selected.delete(index);
      this.node.querySelector('[data-hq-firstvisit-action="save"]').disabled = !this.selected.size;
    });
    this.node.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        workspaceOverlayCoordinator().escapeTopmost();
      }
    });
    this.node.addEventListener('focusout', event => {
      if (
        !this.sheet &&
        event.relatedTarget &&
        !this.node?.contains(event.relatedTarget) &&
        event.relatedTarget !== this.door()
      )
        this.close(false);
    });
    this.outside = event => {
      if (!this.node?.contains(event.target) && !this.door()?.contains(event.target))
        this.close(false);
      else if (event.target === this.node) {
        // Backdrop presses must not move focus to body after close restores
        // the trigger (the pointer's default focus happens after this handler).
        event.preventDefault();
        this.close();
      }
    };
    this.resize = () => {
      if (this.sheet !== window.matchMedia('(max-width: 600px)').matches) this.close();
      else this.position();
    };
    document.addEventListener('pointerdown', this.outside, true);
    window.addEventListener('resize', this.resize);
    window.addEventListener('scroll', this.resize, true);
    workspaceOverlayCoordinator().open({
      id: OVERLAY,
      kind: this.sheet ? 'modal' : 'popover',
      container: this.sheet ? this.node : null,
      // The header is replaced by live updates. Resolve its current button,
      // never return focus to a detached original trigger.
      trigger: {
        focus: () => {
          if (this.restoreOnClose !== false) this.door()?.focus({ preventScroll: true });
        }
      },
      onClose: info => {
        if (info.reason === 'suspended') this.node.hidden = true;
        else this.cleanup();
      },
      onResume: () => {
        this.node.hidden = false;
        this.node.querySelector('[role="dialog"]').focus();
      }
    });
    this.restoreOnClose = true;
    this.door()?.setAttribute('aria-expanded', 'true');
    this.node.querySelector('[role="dialog"]').focus({ preventScroll: true });
  }

  position() {
    if (!this.node || this.sheet) return;
    const dialog = this.node.querySelector('[role="dialog"]');
    const anchor = this.door()?.getBoundingClientRect();
    if (!anchor) return;
    const width = dialog.getBoundingClientRect().width;
    const height = dialog.getBoundingClientRect().height;
    dialog.style.left = `${Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12))}px`;
    dialog.style.top = `${Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - height - 12))}px`;
  }

  paint() {
    if (!this.node) return;
    const html = this.html();
    if (html !== this.lastHTML) {
      const active = document.activeElement;
      const focused = this.node.contains(active);
      const action = focused && active?.getAttribute('data-hq-firstvisit-action');
      const index = focused && active?.getAttribute('data-tool-index');
      // A section's Show returns focus to that section's button, not the first.
      const section = focused && active?.getAttribute('data-hq-section');
      const selector =
        typeof index === 'string' && /^\d+$/.test(index)
          ? `[data-tool-index="${index}"]`
          : action
            ? `[data-hq-firstvisit-action="${action}"]${section ? `[data-hq-section="${section}"]` : ''}`
            : '[role="dialog"]';
      // The panel scrolls as a whole and is drawn again here, so on the same
      // view its place is kept: Show on the last section must not jump back to
      // the top. A different view (a quest's steps) starts at the top.
      const scroller = this.node.querySelector('[data-hq-firstvisit]');
      const scrollTop = scroller && this.paintedPath === this.path ? scroller.scrollTop : 0;
      this.node.innerHTML = html;
      this.lastHTML = html;
      this.paintedPath = this.path;
      const redrawn = this.node.querySelector('[data-hq-firstvisit]');
      if (redrawn && scrollTop) redrawn.scrollTop = scrollTop;
      if (focused)
        (this.node.querySelector(selector) || this.node.querySelector('[role="dialog"]')).focus({
          preventScroll: true
        });
    }
    // The weather setup keeps its own state; a repaint gives it a new host.
    if (this.path === 'weather')
      this.weatherSetup?.attach(this.node.querySelector('[data-weather-host]'));
    this.position();
  }

  cleanup() {
    clearTimeout(this.weekTimer);
    this.weekTimer = null;
    document.removeEventListener('pointerdown', this.outside, true);
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('scroll', this.resize, true);
    this.node?.remove();
    this.node = null;
    this.attempt = null;
    this.names = null;
    this.selected = null;
    this.appMessage = '';
    this.appBusy = false;
    this.weatherSetup = null;
    this.lastHTML = '';
    this.door()?.setAttribute('aria-expanded', 'false');
  }

  close(restore = true) {
    if (!this.node) return;
    this.restoreOnClose = restore;
    workspaceOverlayCoordinator().close(OVERLAY);
  }

  // Starts a quest pressed in the list, straight away (D8, FR21). The folder
  // goes to Home with a guided return, so its result shows here on the way
  // back (FR22); email takes the HQ's own mailbox path; notes, a note and the
  // brief open in place.
  async runQuest(id) {
    const mission = (this.missions || []).find(quest => quest?.id === id);
    const view = mission ? hqQuestView(mission) : null;
    if (!view?.run) return;
    // Email, the recent-apps scan and the weather setup run inside the panel.
    if (['email', 'apps', 'weather'].includes(view.run)) {
      // Pressing the email quest goes straight to mailbox setup when there is
      // nothing to decide first (D8).
      this.setupOnArrival = view.run === 'email';
      return this.act(view.run);
    }
    if (view.run === 'workspace') {
      const attempt = beginHQAttempt(this.owner.workspaceId(), 'workspace');
      this.close(false);
      window.location.assign(handoffURL('/', attempt));
      return;
    }
    const trigger = this.door();
    this.close(false);
    if (view.run === 'notes') this.owner.openNotesStation?.(trigger);
    else if (view.run === 'brief') this.owner.openDailyBriefPanel?.(trigger);
    else if (view.run === 'note') {
      // The Inbox capture lives on Details; the panel opens on every HQ view.
      if (this.owner.viewMode !== 'details')
        this.owner.setCommandViewMode('details', { focus: false });
      this.owner.focusHQNoteCapture?.(trigger);
    }
  }

  async act(action, control) {
    if (action === 'quest') return this.runQuest(control?.getAttribute?.('data-hq-quest') || '');
    if (action === 'toggle-done') {
      const section = control?.getAttribute?.('data-hq-section') || '';
      if (!(this.showDone instanceof Set)) this.showDone = new Set();
      if (this.showDone.has(section)) this.showDone.delete(section);
      else this.showDone.add(section);
      this.paint();
      return;
    }
    if (action === 'retry') {
      await this.load({ force: true });
      this.paint();
      return;
    }
    if (action === 'weather') {
      this.path = 'weather';
      // Weather turned on finishes the quest on the server; the list shows the
      // tick the next time it is read.
      this.weatherSetup = new BriefWeatherSetup({ onDone: () => this.paint() });
      this.paint();
      this.node?.querySelector('[role="dialog"]')?.focus({ preventScroll: true });
      return;
    }
    if (action === 'weather-not-now' && this.path === 'weather') {
      // Dismisses the invitation only: no lookup, no change to the brief.
      if (this.weatherBusy) return;
      const node = this.node;
      this.weatherBusy = true;
      this.paint();
      try {
        const response = await fetch('/api/personal-hq/brief/weather/invitation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
        if (!response.ok) throw new Error('not saved');
        // The server puts the weather quest off (FR12); it stays in the list.
        this.weatherBusy = false;
        if (this.node === node) this.close();
      } catch (_) {
        this.weatherBusy = false;
        if (this.node === node) {
          this.paint();
          this.weatherSetup?.set({
            message: 'That choice couldn’t be saved. Try again, or close this for now.'
          });
        }
      }
      return;
    }
    if (
      action === 'email' &&
      builtHQStations(this.owner.page?.workspace)?.includes('email') === false
    ) {
      this.path = 'offer-email';
      // Building the station is its own decision, never consent to go on to
      // the mailbox: the setup then waits for its own button.
      this.setupOnArrival = false;
      this.email = null;
      this.paint();
      this.node?.querySelector('[role="dialog"]')?.focus({ preventScroll: true });
      return;
    }
    if (action === 'build-email' && this.path === 'offer-email') {
      if (this.buildingEmail) return;
      const node = this.node;
      this.buildingEmail = true;
      this.paint();
      try {
        await buildHQStation(this.owner, this.id, 'email');
        if (this.node === node && this.id === this.owner.workspaceId()) await this.act('email');
      } catch (_) {
        if (this.node === node)
          this.email = {
            text: 'The build could not be confirmed. Try again or reopen the catalog.'
          };
      } finally {
        this.buildingEmail = false;
        this.paint();
      }
      return;
    }
    if (action === 'email' && this.owner.hqHasInPlaceEmail()) {
      this.close(false);
      this.owner.runHQStationAction('email');
      return;
    }
    if (Object.hasOwn(choices, action)) {
      this.path = action;
      this.email = null;
      const hadReceipt = Boolean(this.receipt);
      this.receipt = null;
      this.attempt = beginHQAttempt(this.owner.workspaceId(), action);
      if (hadReceipt && this.owner.active) this.owner.render();
      if (!this.attempt)
        this.appMessage =
          'Guided return is unavailable. Allow tab storage or use the standalone destination.';
      this.paint();
      this.node?.querySelector('[role="dialog"]')?.focus({ preventScroll: true });
      if (action === 'email') {
        const hint = this.attempt;
        try {
          const next = await emailNextStep(url => this.owner.stationJSON(url));
          if (this.attempt !== hint) return;
          this.email =
            next.workspace && !bindEmailAttempt(hint, next.workspace, next.account)
              ? { text: 'Cannot safely resume mailbox setup in this tab.' }
              : next;
        } catch (_) {
          this.email = { text: 'Mailbox readiness could not be verified. Reopen to try again.' };
        }
        this.paint();
        // A quest pressed with nothing to decide first goes straight to the
        // mailbox setup (D8). A mailbox that needs a repair, or a station just
        // built, keeps its one step here instead.
        const straight = this.setupOnArrival;
        this.setupOnArrival = false;
        if (straight && this.attempt === hint && this.email?.setup) return this.act('setup');
      }
      return;
    }
    if (this.path === 'apps' && ['scan', 'save', 'none'].includes(action))
      return this.appAction(action);
    if (action === 'setup' && this.path === 'email' && this.email?.setup) {
      const hint = this.attempt;
      if (!hint || !window.OriEmailSetup) {
        this.email = { text: 'Mailbox setup is unavailable in this tab.' };
        this.paint();
        return;
      }
      const status = (await this.owner.stationJSON('/api/personal-hq/status').catch(() => null))
        ?.status;
      const url = guidedReturnURL(hint, status);
      if (!this.node || this.attempt !== hint) return;
      if (!url) {
        this.email = {
          text: 'The starting HQ could not be verified. Reopen Connect email to try again.'
        };
        this.paint();
        return;
      }
      this.close(false);
      if (this.owner.viewMode !== 'details')
        this.owner.setCommandViewMode('details', { focus: false });
      window.history.replaceState(window.history.state, '', url);
      const resume = result => {
        if (!currentHQAttempt(hint.hq, 'email', hint.attempt)) return;
        if (result && !bindEmailAttempt(hint, result.workspace?.id, result.account_id)) {
          this.checkedAttempt = hint.attempt;
          this.receipt = {
            text: 'The mailbox destination changed. Reopen Connect email to verify it.'
          };
          this.owner.render();
        } else {
          this.checkedAttempt = null;
          void this.loadReturn();
        }
        this.door()?.focus({ preventScroll: true });
      };
      window.OriEmailSetup.open({
        guided: true,
        onConnected: result => bindEmailAttempt(hint, result.workspace?.id, result.account_id),
        onDone: resume,
        onCancel: () => resume(null)
      });
      return;
    }
    if (action === 'close') return this.close();
  }

  async briefClosed() {
    // Ordinary station use counts too, without opening suggestions or moving
    // focus away from the panel's own restored trigger.
    await this.load();
  }

  async finish() {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.paint();
    try {
      const response = await fetch('/api/personal-hq/first-visit-state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'done' })
      });
      if (!response.ok) throw new Error('finish failed');
      this.state = 'done';
      if (typeof document !== 'undefined' && document.body?.dataset)
        delete document.body.dataset.hqFirstVisit;
      // Mission completion changes the visit layout, not an open chooser.
      if (this.owner.active) this.owner.render();
    } catch (_) {
      this.error = L.firstVisitFinishError;
      // A silent finish failure leaves a usable door; never force it open.
      if (this.owner.active) this.owner.render();
    } finally {
      this.busy = false;
      this.paint();
      // Hide suggestions ends the greeting too.
      this.owner.notifyHQGreeting?.();
    }
  }
}
