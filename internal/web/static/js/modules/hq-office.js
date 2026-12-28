// Personal HQ Overview. The furniture is navigation, independent of which
// stations a person has built on the Map. All writes stay with their owners.
import { openMemoryExport } from './memory-export.js';
import { chromeText as escape } from './workspace-command-chrome.js';
import { workspaceRootURL } from './workspace-routes.js';
import { dailyBriefStatus } from './daily-brief-station.js';
import { parseContent } from './home-daily-brief.js';
import { builtHQStations } from './hq-station-catalog.js';
import { previewTeamReport, reportHQ } from './team-report.js';
import { rowWords } from './everyday-looks.js';
import { reviewLine } from './hq-review.js';
import { openMemoryShelf } from './personal-hq-knowledge.js';
import { addFollowUp, reviewLooks } from './hq-office-dialogs.js';

const furniture = [
  ['memory', 'Memory', 'book', 'Bookshelf'],
  ['watch', 'Watchtower', 'map', 'Wall map'],
  ['follow', 'Follow-ups', 'calendar-check', 'Calendar'],
  ['brief', 'Daily Brief', 'sunrise', 'Desk'],
  ['notes', 'My Notes', 'journal-text', 'Notebook']
];

function icon(name) {
  return `<i class="bi bi-${name}" aria-hidden="true"></i>`;
}

function button(action, label, style = 'link') {
  return `<button type="button" class="office-${style}" data-office-action="${escape(action)}">${label}</button>`;
}

function title(name, intro) {
  return `<h3 tabindex="-1">${escape(name)}</h3><p class="office-intro">${escape(intro)}</p>`;
}

function row(face, label, detail, person = '') {
  return `${face}<span class="office-copy"><strong>${escape(label)}</strong>${person ? ` <span>· ${escape(person)}</span>` : ''}<small>${escape(detail)}</small></span>${icon('chevron-right')}`;
}

function tile(symbol) {
  return `<span class="office-face">${icon(symbol)}</span>`;
}

// Join on identities only. The report's "folder" can be an absolute path.
// A place can have several offers. Show it once and leave all decisions for
// the full report. Linked workspaces can also exist before any first look.
export function officePlaces(report, folders) {
  const workspaces = new Map((folders || []).map(ws => [ws.id, ws]));
  const places = new Map();
  const line = new Map((report?.places || []).map(place => [place.workspace_id, place]));
  for (const offer of [...(report?.rows || []), ...(report?.more || []), ...line.values()]) {
    const id = offer.workspace_id;
    const place = line.get(id);
    if (!id || places.has(id) || place?.state === 'left_out') continue;
    const ws = workspaces.get(id);
    const words = place ? rowWords(place).text : '';
    places.set(id, {
      id,
      name: offer.name || place?.name || ws?.name,
      manager: offer.manager || place?.manager,
      character: offer.character || place?.character,
      text: offer.done || offer.found || words || offer.does || 'Open the team report',
      detail: !offer.done && offer.found ? offer.does : '',
      slug: ws?.folder_slug
    });
  }
  for (const [id, ws] of workspaces) {
    if (!id || places.has(id) || !ws.folder_slug) continue;
    places.set(id, {
      id,
      name: ws.name,
      manager: ws.entry_agent_name,
      slug: ws.folder_slug,
      text: 'Linked folder',
      linked: true
    });
  }
  return [...places.values()];
}

function teamBusy(report) {
  return Boolean(
    report?.running ||
    [...(report?.rows || []), ...(report?.more || [])].some(row => row.busy || row.planning) ||
    report?.places?.some(row => ['looking', 'waiting', 'reading'].includes(row.state))
  );
}

export function settledReport(report) {
  return Boolean(
    report &&
    !report.unread &&
    !report.pending &&
    !teamBusy(report) &&
    [...(report.rows || []), ...(report.more || [])].every(row => row.done) &&
    report.places?.every(row => ['done', 'left_out'].includes(row.state))
  );
}

export function officeIntro(review, brief, report, status = 'ready', firstLook = false) {
  if (review.loading) return 'Checking what needs your attention…';
  if (review.partial) return reviewLine(review);
  const first = review.rows[0];
  if (first) return [first.reason, first.title].filter(Boolean).join(' · ');
  if (status === 'error')
    return 'I couldn’t check your team’s report. Your workspaces are still available.';
  if (status !== 'ready') return 'Checking your team’s reports…';
  if (teamBusy(report))
    return report.running
      ? 'Your team is looking around. Their report will appear here.'
      : 'Your team is updating the report.';
  if (firstLook)
    return 'Choose which folders your managers can look at. They’ll wait for your permission.';
  if (report?.unread) {
    const next = report.rows?.find(row => !row.done && row.name);
    return next
      ? `Your team has a new report. Start with ${next.name}.`
      : 'Your team has a new report to review.';
  }
  if (brief.status === 'loading' || brief.status === 'idle') return 'Checking today’s Daily Brief…';
  const state = dailyBriefStatus(brief);
  if (brief.status === 'error' || state.kind === 'failed')
    return 'Today’s Daily Brief is unavailable. Open it to try again.';
  if (state.kind === 'preparing') return 'Your Daily Brief is being prepared.';
  if (settledReport(report))
    return 'Your team’s reports are here whenever you want to revisit them.';
  if (report) return 'Check in on the latest from your team.';
  if (state.today) {
    const opening = parseContent(brief.revision)?.opening_summary;
    if (opening) return opening;
  }
  return 'Nothing needs your attention right now.';
}

function room(notes) {
  const buttons = furniture
    .filter(([key]) => notes || key !== 'notes')
    .map(
      ([key, name, symbol, object]) =>
        `<button class="office-spot office-${key}" type="button" data-office-action="${key}" title="${object} · ${name}" aria-controls="hq-office-sheet">
      <span>${icon(symbol)}${name}</span>
    </button>
    <button type="button" class="office-object office-${key}" data-office-action="object-${key}" tabindex="-1" aria-label="${object} · ${name}"></button>`
    )
    .join('');
  return `<div class="office-room${notes ? ' has-notes' : ''}">
    <img src="/icons/interiors/hq-office.svg${notes ? '#notes-book' : ''}" alt="">
    ${buttons}
    <button class="office-object office-assistant" type="button" data-office-action="assistant" aria-label="Ask your assistant">${icon('chat-dots')}</button>
  </div>`;
}

function officePreference(hq) {
  try {
    const value = localStorage.getItem('ori:hq-office:notes:' + hq);
    if (value === 'on' || value === 'off') return value === 'on';
  } catch {
    // Keep the in-memory choice for the visit when storage is unavailable.
  }
  return null;
}

export class HQOffice {
  constructor(owner, hq) {
    this.owner = owner;
    this.hq = hq;
    this.preference = officePreference(hq);
    this.tab = 'brief';
    this.sequence = 0;
    this.status = 'idle';
  }

  current() {
    return (
      this.owner.hqOffice === this &&
      this.owner.active &&
      this.owner.viewMode === 'details' &&
      this.owner.isPersonalHQ() &&
      this.owner.watchtowerWorkspaceID() === this.hq
    );
  }

  dispose() {
    clearTimeout(this.timer);
    this.dialog?.close();
    this.host = null;
  }

  showNotes() {
    const notes = this.owner.notesState().secondBrain;
    return (
      this.preference ??
      Boolean(
        notes?.source ||
        notes?.status === 'connected' ||
        builtHQStations(this.owner.page.workspace) === null
      )
    );
  }

  showCapture() {
    return this.captureRequested || this.showNotes();
  }

  mount(host) {
    if (!host) return;
    this.host = host;
    host.innerHTML = `<div class="office-stage">
      ${button('customize', icon('sliders') + ' Customize office', 'customize')}
      ${room(this.showNotes())}
      <section class="office-paper" id="hq-office-sheet" aria-label="Office desk"></section>
    </div>`;
    host.addEventListener('click', event => {
      const trigger = event.target.closest('[data-office-action]');
      if (trigger && this.current()) this.press(trigger);
    });
    this.paint();
    if (this.status === 'idle' || this.stale) void this.refresh();
    if (this.owner.notesState().status === 'idle') this.owner.requestNotesData();
    if (this.owner.dailyBriefStationData().status === 'idle')
      this.owner.requestDailyBriefStationData();
  }

  async refresh() {
    clearTimeout(this.timer);
    if (!this.current()) {
      this.stale = true;
      return;
    }
    this.stale = false;
    const sequence = ++this.sequence;
    if (this.status === 'idle') this.status = 'loading';
    try {
      const { report, running } = await previewTeamReport(this.hq);
      if (sequence !== this.sequence || this.owner.hqOffice !== this) return;
      // Before the first report exists, only the progress flag is available.
      this.report = running ? { ...report, running: true } : report;
      this.status = 'ready';
      if (teamBusy(this.report)) this.timer = setTimeout(() => void this.refresh(), 2500);
    } catch {
      if (sequence !== this.sequence || this.owner.hqOffice !== this) return;
      this.report = null;
      this.status = 'error';
    }
    this.paint();
  }

  paint(focus = false) {
    if (!this.current() || !this.host?.isConnected) return;
    const paper = this.host.querySelector('.office-paper');
    this.places = officePlaces(this.report, this.owner.page.officeFolders);
    const place = this.places.find(item => item.id === this.selected);
    if (!place) this.selected = null;
    const pa = window.PersonalAssistantPanel?._state?.personalAssistant;
    this.assistant = pa?.hq_workspace_id === this.hq ? pa : null;
    const body = place
      ? this.placeCard(place)
      : this.tab === 'memory'
        ? this.memoryCard()
        : this.tab === 'follow'
          ? this.followCard()
          : this.tab === 'watch'
            ? this.watchCard()
            : this.briefCard();
    for (const spot of this.host.querySelectorAll('.office-spot')) {
      spot.setAttribute('aria-pressed', String(spot.dataset.officeAction === this.tab));
    }
    if (this.lastPaper !== paper || this.lastBody !== body) {
      const active = paper.contains(document.activeElement)
        ? document.activeElement?.dataset?.officeAction
        : '';
      this.lastPaper = paper;
      this.lastBody = body;
      paper.innerHTML = body;
      if (active && !focus) {
        const replacement = [...paper.querySelectorAll('[data-office-action]')].find(
          el => el.dataset.officeAction === active
        );
        (replacement || paper.querySelector('h3')).focus({ preventScroll: true });
      }
    }
    if (focus) {
      paper.scrollTop = 0;
      paper.querySelector('h3').focus({ preventScroll: true });
      paper.scrollIntoView({
        block: paper.getBoundingClientRect().height > window.innerHeight - 180 ? 'start' : 'nearest'
      });
    }
  }

  face(person, character) {
    const src = character && window.CharacterCatalog?.get?.(character)?.assets?.static;
    const markup = src
      ? `<img src="${escape(src)}" alt="">`
      : person
        ? this.owner.agentCharacterHTML({ name: person }, 'map')
        : icon('folder2-open');
    return `<span class="office-face" aria-hidden="true">${markup}</span>`;
  }

  back() {
    return button('back', icon('arrow-left') + ' Daily Brief');
  }

  ask() {
    const name = this.assistant?.display_name;
    return button('ask', icon('chat-dots') + ' Ask ' + escape(name || 'assistant'), 'secondary');
  }

  rows(limit) {
    const places = this.places.slice(0, limit);
    const status =
      this.status === 'error'
        ? `<p role="status">Team report unavailable. ${button('retry', 'Try again')}</p>`
        : this.status === 'loading' || this.status === 'idle'
          ? '<p role="status">Checking team reports…</p>'
          : '';
    if (!places.length)
      return (
        status ||
        `<div class="office-list">
      ${button('watch', row(tile('map'), 'Watchtower', 'See what’s happening across workspaces'), 'row')}
      ${button('follow', row(tile('calendar-check'), 'Follow-ups', 'Check your open commitments'), 'row')}</div>`
      );
    return (
      status +
      `<div class="office-list">${places
        .map(item =>
          button(
            'place-' + item.id,
            row(this.face(item.manager, item.character), item.name, item.text, item.manager),
            'row'
          )
        )
        .join('')}</div>`
    );
  }

  canReviewLooks() {
    if (this.status !== 'ready' || reportHQ() !== this.hq) return false;
    if (this.report) return this.report.running || this.report.pending;
    return this.owner.page.officeFolders?.some(
      ws => ws.everyday_folder && ws.quick_setup_ready_folder
    );
  }

  teamAction() {
    if (this.canReviewLooks())
      return button(
        'looks',
        this.report?.running ? 'See progress' : 'Review first look',
        'primary'
      );
    if (!this.report || reportHQ() !== this.hq) return '';
    return button(
      'team',
      settledReport(this.report) ? 'Revisit report' : 'Review together ' + icon('arrow-right'),
      'primary'
    );
  }

  briefCard() {
    const now = new Date();
    const date = now.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric'
    });
    const when = now.getHours() < 12 ? 'morning' : now.getHours() < 18 ? 'afternoon' : 'evening';
    const name = this.assistant?.display_name || this.owner.commanderName();
    const review = this.owner.hqReview;
    const brief = this.owner.dailyBriefStationData();
    const intro = officeIntro(review, brief, this.report, this.status, this.canReviewLooks());
    const caughtUp =
      settledReport(this.report) &&
      !review.loading &&
      !review.partial &&
      !review.rows.length &&
      this.owner.hqFollowUpsCount() === 0 &&
      brief.status === 'ready' &&
      !['preparing', 'failed'].includes(dailyBriefStatus(brief).kind);
    const primary = review.rows.length
      ? button('review', 'Review next ' + icon('arrow-right'), 'primary')
      : review.partial
        ? button('review-retry', 'Retry review', 'primary')
        : (!caughtUp && this.teamAction()) || button('full-brief', 'Open Daily Brief', 'primary');
    const kind = this.places.some(item => !item.linked) ? 'Team reports' : 'Linked folders';
    return `<div class="office-byline">${this.face(name, this.assistant?.appearance?.character?.catalog_id)}
      <span><strong>${escape(name || 'Your assistant')}</strong><small>Personal assistant</small></span>
      <button class="office-date" type="button" data-office-action="read-brief" title="Open Daily Brief">${icon('sunrise')}${escape(date)}<span class="visually-hidden"> · Open Daily Brief</span></button></div>
      ${title(caughtUp ? 'You’re caught up.' : 'Good ' + when + '.', intro)}
      ${this.places.length ? `<div class="office-heading">${kind} ${button('watch', 'View all ' + icon('chevron-right'))}</div>` : ''}
      ${this.rows(3)}
      <div class="office-actions">${primary}${this.ask()}</div>`;
  }

  watchCard() {
    return (
      this.back() +
      title('Watchtower', 'Check in on your team across workspaces.') +
      (this.places.length || this.status !== 'ready'
        ? this.rows()
        : `<p>Reports will appear here when your team has something to share.</p>`) +
      `<div class="office-actions">${button('tower', 'Open Watchtower', 'primary')}${this.teamAction() || this.ask()}</div>`
    );
  }

  placeCard(place) {
    const back =
      this.tab === 'watch' ? button('back-watch', icon('arrow-left') + ' Watchtower') : this.back();
    const workspace = place.slug
      ? `<a class="office-primary" href="${escape(workspaceRootURL(place.slug))}">Open workspace ${icon('arrow-up-right')}</a>`
      : '';
    return `${back}<div class="office-byline">${this.face(place.manager, place.character)}${escape(place.manager || 'Linked folder')}</div>
      ${title(place.name, place.text)}
      ${place.detail ? `<p>${escape(place.detail)}</p>` : ''}
      <div class="office-actions">${workspace}${this.teamAction() || this.ask()}</div>`;
  }

  followCard() {
    const items = window.WorkspaceFollowUps?.preview?.(this.hq);
    const intro = items?.length
      ? 'Here’s what’s open or waiting for confirmation in HQ.'
      : items
        ? 'No open follow-ups in HQ.'
        : 'Follow-ups aren’t available yet.';
    return (
      this.back() +
      title('Follow-ups', intro) +
      (items?.length
        ? `<ul class="office-list">${items
            .slice(0, 5)
            .map(
              item =>
                `<li class="office-row">${tile('calendar-check')}<span class="office-copy"><strong>${escape(item.title)}</strong><small>${escape(item.due)}</small></span></li>`
            )
            .join('')}</ul>`
        : '') +
      `<div class="office-actions">${items?.length ? button('manage', 'Manage follow-ups', 'primary') : items ? '' : button('retry-follow', 'Try again', 'primary')}${button('add-follow', 'Add follow-up', items?.length ? 'secondary' : 'primary')}${items?.length ? '' : this.ask()}</div>`
    );
  }

  memoryCard() {
    return (
      this.back() +
      title(
        'Memory',
        'Choose what your assistant remembers across workspaces. My Notes stays separate.'
      ) +
      `<div class="office-list">
        ${button('my-memory', row(tile('book'), 'My Memory', 'Add, edit or forget facts you approved'), 'row')}
        ${button('hq-memory', row(tile('journal-bookmark'), 'HQ memory', 'Manage what agents use in this workspace'), 'row')}
      </div><div class="office-actions">${button('export-memory', 'Use with another AI', 'secondary')}<a class="office-link" href="/profile#personalHQKnowledge">Assistant memory in Profile</a><a class="office-primary" href="/profile#personalHQInterview">Tell me about yourself</a>${this.ask()}</div>`
    );
  }

  press(trigger) {
    const action = trigger.dataset.officeAction.replace(/^object-/, '');
    const panel = window.PersonalAssistantPanel;
    switch (action) {
      case 'customize':
        return this.customize();
      case 'assistant':
      case 'ask':
        if (panel?.open(trigger)) panel.choosePersonal();
        return;
      case 'notes':
        return this.owner.openNotesStation(trigger, true);
      case 'export-memory':
        return openMemoryExport();
      case 'my-memory':
        return openMemoryShelf();
      case 'hq-memory':
        return this.owner.openMemoryPanel(trigger);
      case 'tower':
        return this.owner.openWatchtowerPanel(trigger);
      case 'looks':
        return reviewLooks(this);
      case 'add-follow':
        return addFollowUp(this);
      case 'manage': {
        const toggle = this.owner.container.querySelector('.workspace-followups-toggle');
        if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
        // The workspace scrolls inside the shell on narrow screens.
        toggle?.scrollIntoView({ block: 'center' });
        toggle?.focus({ preventScroll: true });
        return;
      }
      case 'retry-follow':
        return window.WorkspaceFollowUps?.reload();
      case 'review':
        return this.owner.hqReview.run('next', trigger);
      case 'review-retry':
        return this.owner.hqReview.refresh();
      case 'team':
        if (reportHQ() === this.hq) return panel.openTeamReport(trigger);
        return this.refresh();
      case 'retry':
        return this.refresh();
      case 'brief':
        if (this.tab !== 'brief' || this.selected) break;
        return this.owner.openDailyBriefPanel(trigger);
      case 'read-brief':
      case 'full-brief':
        return this.owner.openDailyBriefPanel(trigger);
    }
    if (action.startsWith('place-')) this.selected = action.slice(6);
    else {
      this.selected = null;
      this.tab = action === 'back' ? 'brief' : action === 'back-watch' ? 'watch' : action;
    }
    this.paint(true);
  }

  customize() {
    const dialog = document.createElement('dialog');
    this.dialog = dialog;
    dialog.className = 'office-dialog';
    dialog.setAttribute('aria-labelledby', 'office-options');
    dialog.innerHTML = `<form method="dialog">
      <h3 id="office-options">Customize office</h3>
      <p>Your desk, wall map, calendar and bookshelf stay in place.</p>
      <label>${tile('journal-text')}<strong>Show My Notes</strong>
      <input type="checkbox" role="switch" ${this.showNotes() ? 'checked' : ''}></label>
      <p>Show the notebook and quick capture in this office on this device. Connecting a folder is a separate step. Hiding it keeps your notes and Map intact.</p>
      <div class="office-actions"><button class="office-secondary" value="cancel">Cancel</button><button class="office-primary" value="save">Save changes</button></div>
    </form>`;
    dialog.addEventListener('close', () => {
      dialog.remove();
      this.dialog = null;
      if (!this.current()) return;
      if (dialog.returnValue === 'save') {
        this.captureRequested = false;
        this.preference = dialog.querySelector('input').checked;
        try {
          localStorage.setItem('ori:hq-office:notes:' + this.hq, this.preference ? 'on' : 'off');
        } catch {
          window.Toast?.info('This choice will last for this visit.');
        }
        this.owner.render();
      }
      this.host.querySelector('.office-customize')?.focus({ preventScroll: true });
    });
    document.body.append(dialog);
    dialog.showModal();
  }
}
