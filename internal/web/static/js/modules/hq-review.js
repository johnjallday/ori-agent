// Decisions are ranked and scoped on the server. Browser storage holds only
// opaque identities and urgency, never a title, a conversation or a grant.
import { readDesktop, openDesktopWorkbench } from './desktop-workbench.js';

const routine = 5;
const prefix = 'ori:hq-review:';

function readMemory(hq) {
  try {
    return JSON.parse(localStorage.getItem(prefix + hq)) || {};
  } catch {
    return {};
  }
}

function saveMemory(hq, memory) {
  try {
    localStorage.setItem(prefix + hq, JSON.stringify(memory));
  } catch {
    // Storage may be disabled. Never block an explicit review.
  }
}

export function reviewSummary(data, memory, quiet = false) {
  const rows = data.rows.filter(
    row => !row.screenshots || memory[row.key]?.dismissed !== row.screenshots
  );
  for (const key of data.sleeping || []) delete memory[key];
  const first = rows[0];
  const nudge =
    !quiet && first?.priority < routine && !(memory[first.key]?.priority <= first.priority);
  if (nudge) memory[first.key] = { priority: first.priority };
  return {
    ...data,
    rows,
    nudge: nudge ? first.key : '',
    passive: rows.filter(row => row.priority === routine).length
  };
}

export function savedReviewSummary(data) {
  return reviewSummary(data, readMemory(data.hq), true);
}

export async function readReview(hq, mode = '') {
  const query = new URLSearchParams({ workspace_id: hq, mode });
  const response = await fetch('/api/personal-hq/review?' + query, { cache: 'no-store' });
  if (!response.ok) throw new Error('Review unavailable');
  const data = await response.json();
  if (data.hq !== hq || !Array.isArray(data.rows)) throw new Error('Review changed');
  if (mode === 'waiting') data.rows = data.rows.filter(row => row.waiting);
  if (mode === 'cleanup') {
    const desktop = data.rows.find(row => row.kind === 'desktop');
    data.rows = data.rows.filter(row => row.kind === 'filing');
    if (desktop) {
      const view = await readDesktop(desktop.workspace, desktop.id);
      if (['Unavailable', 'Check incomplete'].includes(view.status)) data.partial = true;
      const count = view.rows.filter(
        row => row.group === 'Screenshots' && !row.kept && !row.folder
      ).length;
      if (count && view.screenshot_revision) {
        desktop.screenshots = view.screenshot_revision;
        desktop.read_only ||= !view.writable;
        desktop.title = `${count} ${count === 1 ? 'screenshot' : 'screenshots'} older than ${view.preference?.days || 7} days`;
        data.rows.unshift(desktop);
      }
    }
  }
  return data;
}

export function reviewPanel(review, expanded, escape) {
  const first = review.rows[0];
  const button = (action, title) =>
    `<button type="button" class="ws-cmd-mini-btn" data-cmd-hq-needs-action="review:${action}">${title}</button>`;
  const count = review.rows.length;
  const lead =
    first && review.nudge === first.key && !expanded
      ? `<span class="hq-review-line">${escape(first.reason)} · ${escape(first.title)}</span>`
      : '';
  const passive = review.passive
    ? `<span class="hq-review-count">${review.passive} for review</span>`
    : '';
  const gap = review.partial ? '<span class="hq-review-gap">Some sources unavailable</span>' : '';
  return `<header class="ws-hq-panel-head hq-review-head"><h3 class="ws-hq-panel-title" id="ws-hq-needs-title">Needs you</h3>
    <span class="ws-hq-panel-count">${review.loading ? '…' : count}</span>${lead}${passive}${gap}
    ${count ? button('next', 'Review next') : ''}${review.partial ? button('refresh', 'Retry') : ''}
    ${!expanded && !review.loading ? button('all', 'Show all') : ''}${expanded ? button('cleanup', 'Review cleanup') : ''}</header>`;
}

export function reviewRows(review) {
  return review.rows.map(row => ({
    key: 'review:' + row.key,
    category: row.reason,
    sentence: `${row.title} · ${row.owner}`,
    actions: [{ label: 'Review' }]
  }));
}

// A copied URL or a reload must not open a dialog or request Desktop.
// Bridge a single explicit click across noopener tabs, never any row data.
export function personalHandoff({ hq, mode, handoff }) {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/i.test(handoff) || !hq || !reviewMode(mode)) return '';
  const path = `/workspaces/${handoff}?mode=map`;
  try {
    const token = crypto.randomUUID();
    localStorage.setItem(prefix + 'visit:' + hq, JSON.stringify({ token, mode, at: Date.now() }));
    return `${path}&personal_review=${token}`;
  } catch {
    return path;
  }
}

function reviewMode(mode) {
  return ['next', 'waiting', 'cleanup'].includes(mode);
}

export function takeHandoff(hq, search) {
  const token = new URLSearchParams(search).get('personal_review');
  if (!token) return '';
  try {
    const key = prefix + 'visit:' + hq;
    const visit = JSON.parse(localStorage.getItem(key));
    if (visit?.token !== token) return '';
    localStorage.removeItem(key);
    return reviewMode(visit.mode) && Date.now() - visit.at < 60000 ? visit.mode : '';
  } catch {
    return '';
  }
}

export function reviewLine(data, mode) {
  const first = data.rows[0];
  const gap = data.partial ? 'Some sources unavailable.' : '';
  if (!first) {
    if (gap) return gap;
    if (mode === 'waiting') return 'No agents are waiting for you.';
    if (mode === 'cleanup') return 'No cleanup suggestions right now.';
    return 'Nothing needs you right now.';
  }
  const lead =
    first.priority === routine && mode !== 'cleanup'
      ? `${data.passive} for review`
      : `${first.reason} · ${first.title} · ${first.owner}`;
  return [lead, gap].filter(Boolean).join(' ');
}

export function createHQReview(view, hq) {
  let sequence = 0;
  const current = () =>
    view.isPersonalHQ() && view.watchtowerWorkspaceID() === hq && view.hqReview === review;
  let handoff = takeHandoff(hq, view.page?.arrivalSearch || window.location?.search);
  const review = {
    hq,
    rows: [],
    loading: true,
    async refresh() {
      if (!current()) return;
      const request = ++sequence;
      try {
        const data = await readReview(hq);
        if (!current() || request !== sequence) return;
        const memory = readMemory(hq);
        const quiet =
          handoff ||
          window.PersonalAssistantPanel?.isOpen?.() ||
          view.activeMapWindow ||
          !['map', 'details'].includes(view.viewMode);
        const summary = reviewSummary(data, memory, quiet);
        if (!quiet && summary.rows[0]?.key === review.nudge) summary.nudge = review.nudge;
        Object.assign(review, summary);
        saveMemory(hq, memory);
      } catch {
        if (!current() || request !== sequence) return;
        Object.assign(review, { rows: [], partial: true, passive: 0, nudge: '' });
      }
      review.loading = false;
      view.paintHQLive();
      if (handoff) {
        const mode = handoff;
        handoff = '';
        startReview({ hq, mode, current, refresh: review.refresh, handoff: true });
      }
    },
    run(key, trigger) {
      if (!current()) return;
      if (key === 'refresh') return void review.refresh();
      if (key === 'all') {
        view.hqNeedsYouExpanded = true;
        if (view.viewMode === 'map') view.runFlowNode('needs-you', trigger);
        else {
          view.render();
          view.container.querySelector('.ws-hq-needs-list button')?.focus();
        }
        return;
      }
      const mode = key === 'cleanup' ? key : '';
      const selected = mode
        ? null
        : key === 'next'
          ? review.rows[0]
          : review.rows.find(item => item.key === key);
      if (mode || selected)
        startReview({ hq, mode, selected, current, trigger, refresh: review.refresh });
    }
  };
  return review;
}

// A review has one in-memory cursor. Following a decision opens its existing
// workspace surface separately: the camera, pinned subject, reply and composer
// never leave the original page and aren't copied into browser storage.
export function startReview({ hq, mode = '', selected, current, trigger, refresh, handoff }) {
  if (!current() || document.querySelector('.hq-review-dialog')) return;
  const seen = new Set();
  const dialog = document.createElement('dialog');
  dialog.className = 'hq-review-dialog';
  dialog.setAttribute('aria-label', 'Review next');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const heading = document.createElement('h2');
  const notice = document.createElement('p');
  const actions = document.createElement('footer');
  dialog.append(status, heading, notice, actions);
  let pendingReturn;
  let busy = false;
  const stop = () => {
    if (!busy) dialog.close();
  };
  const active = () => dialog.open && current();
  function button(label, fn, primary = false) {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = primary ? 'btn btn-primary btn-sm' : 'btn btn-outline-secondary btn-sm';
    control.textContent = label;
    control.onclick = () => {
      if (!busy && active()) fn();
      else if (!current()) stop();
    };
    actions.append(control);
    return control;
  }
  function message(text, retry = false) {
    heading.textContent = text;
    notice.textContent = '';
    status.textContent = 'Personal HQ';
    actions.replaceChildren();
    if (retry) button('Check again', () => next(), true);
    button('Stop', stop).focus();
  }
  function present(row, data, feedback) {
    actions.replaceChildren();
    status.textContent = [feedback, row.reason, row.owner].filter(Boolean).join(' · ');
    heading.textContent = row.title;
    notice.textContent = [
      row.read_only ? 'Read only.' : 'Opens in a new tab. Close it to return here.',
      data.partial ? 'Some sources unavailable.' : ''
    ]
      .filter(Boolean)
      .join(' ');
    if (!row.read_only) {
      const labels = {
        ticket: row.waiting ? 'Answer' : 'Open ticket',
        follow_up: 'Open follow-up',
        filing: 'Open filing review',
        desktop: 'Preview screenshots',
        schedule: 'Open schedule'
      };
      button(
        labels[row.kind],
        () => {
          const query = new URLSearchParams({
            workspace_id: hq,
            mode,
            open: row.key,
            revision: row.revision
          });
          if (row.screenshots) query.set('screenshots', row.screenshots);
          window.open('/api/personal-hq/review?' + query, '_blank', 'noopener');
          seen.add(row.key);
          actions.replaceChildren();
          notice.textContent =
            'Return here when you’re finished. Opening a decision doesn’t complete it.';
          pendingReturn = () => {
            pendingReturn = null;
            void refresh?.();
            void next(null, '', row);
          };
          button('Continue review', pendingReturn, true);
          button('Stop', stop);
        },
        true
      );
    }
    if (row.snoozable)
      button('Snooze', () => {
        const until = new Date(Date.now() + 86400000);
        const when = until.toLocaleString(undefined, {
          timeZone: data.timezone,
          dateStyle: 'medium',
          timeStyle: 'short'
        });
        notice.textContent = `Remind me ${when} (${data.timezone}). The deadline and ticket won’t change.`;
        actions.replaceChildren();
        button(
          'Confirm snooze',
          async () => {
            busy = true;
            for (const control of actions.children) control.disabled = true;
            try {
              const response = await fetch('/api/personal-hq/review/reminder', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  hq,
                  key: row.key,
                  revision: row.revision,
                  until,
                  confirmed: true
                })
              });
              if (!response.ok || !(await response.json()).saved)
                throw new Error('Reminder unavailable');
              seen.add(row.key);
              const memory = readMemory(hq);
              delete memory[row.key];
              saveMemory(hq, memory);
              void window.WorkspaceFollowUps?.reload?.();
              void window.PersonalAssistantToday?.refresh?.();
              void refresh?.();
              if (active()) void next(null, 'Snooze saved');
            } catch {
              message('Could not verify the snooze. Check the current follow-up.', true);
            } finally {
              busy = false;
            }
          },
          true
        ).focus();
        button('Cancel', () => present(row, data));
        button('Stop', stop);
      });
    button('Skip', () => {
      seen.add(row.key);
      void next();
    });
    if (row.kind === 'desktop')
      button('Dismiss', () => {
        const memory = readMemory(hq);
        memory[row.key] = { dismissed: row.screenshots };
        saveMemory(hq, memory);
        seen.add(row.key);
        void next();
      });
    button('Stop', stop);
    actions.firstChild.focus();
  }
  async function next(target, feedback, returning) {
    status.textContent = 'Checking decisions…';
    heading.textContent = notice.textContent = '';
    actions.replaceChildren();
    button('Stop', stop);
    try {
      const data = await readReview(hq, mode);
      if (!active()) return stop();
      const summary = savedReviewSummary(data);
      const rows = summary.rows.filter(row => !seen.has(row.key));
      const row = target
        ? rows.find(item => item.key === target.key && item.revision === target.revision)
        : rows[0];
      if (target && !row)
        return message('This decision changed or its source is unavailable.', true);
      if (
        returning?.kind === 'filing' &&
        !data.rows.some(item => item.key === returning.key) &&
        data.partial
      )
        return message('Filing source unavailable.', true);
      if (!row) {
        if (data.partial)
          return message('Some sources unavailable. No more verified decisions.', true);
        if (handoff && !seen.size) return message(reviewLine(summary, mode));
        const end = [feedback, 'No more decisions in this review.'].filter(Boolean).join('. ');
        window.Toast?.info?.(end);
        return stop();
      }
      present(row, data, feedback);
    } catch {
      if (active()) message('Review unavailable. Nothing was changed.', true);
    }
  }
  const returned = () => {
    if (active()) pendingReturn?.();
  };
  window.addEventListener('focus', returned);
  // Escape belongs to the topmost review, not the panel or map under it.
  dialog.onkeydown = event => {
    if (event.key === 'Escape') event.stopPropagation();
  };
  dialog.oncancel = event => {
    if (busy) event.preventDefault();
  };
  dialog.onclose = () => {
    window.removeEventListener('focus', returned);
    dialog.remove();
    if (handoff) window.close();
    if (!current()) return;
    // A live paint can replace the opener while this modal owns focus.
    // Re-find only that action, and never take focus from another control.
    const action = trigger?.dataset.cmdHqNeedsAction;
    const restore = () => {
      if (!current() || document.activeElement !== document.body) return;
      const target = action
        ? document.querySelector(`[data-cmd-hq-needs-action="${CSS.escape(action)}"]`)
        : trigger;
      target?.focus({ preventScroll: true });
    };
    restore();
    void Promise.resolve(refresh?.()).then(restore);
  };
  document.body.append(dialog);
  dialog.showModal();
  void next(selected);
}

export function arriveForReview(page, params) {
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'btn btn-sm btn-secondary hq-review-return';
  back.textContent = 'Return to review';
  back.onclick = () => window.close();
  document.body.prepend(back);
  const desktop = params.get('review_desktop');
  const schedule = params.get('review_schedule');
  if (desktop && params.get('screenshots')) {
    const dir = page.directories?.find(
      item => item.id === desktop && item.desktop && !item.missing
    );
    if (dir)
      openDesktopWorkbench({
        workspace: page.workspaceId,
        dir,
        screenshots: params.get('screenshots'),
        back: () => window.close()
      });
    else back.textContent = 'Desktop unavailable · Return to review';
  } else if (schedule) page.openSchedule(schedule);
}
