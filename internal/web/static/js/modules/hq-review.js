// Decisions are ranked and scoped on the server. Browser storage holds only
// opaque identities and urgency, never a title, a conversation or a grant.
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
  const rows = data.rows.filter(row => memory[row.key]?.dismissed !== row.revision);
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

export async function readReview(hq, mode = '') {
  const query = new URLSearchParams({ workspace_id: hq, mode });
  const response = await fetch('/api/personal-hq/review?' + query, { cache: 'no-store' });
  if (!response.ok) throw new Error('Review unavailable');
  const data = await response.json();
  if (data.hq !== hq || !Array.isArray(data.rows)) throw new Error('Review changed');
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
    ${!expanded && !review.loading ? button('all', 'Show all') : ''}</header>`;
}

export function reviewRows(review) {
  return review.rows.map(row => ({
    key: 'review:' + row.key,
    category: row.reason,
    sentence: `${row.title} · ${row.owner}`,
    actions: [{ label: 'Review' }]
  }));
}

export function createHQReview(view, hq) {
  let sequence = 0;
  const current = () =>
    view.isPersonalHQ() && view.watchtowerWorkspaceID() === hq && view.hqReview === review;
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
      const row = key === 'next' ? review.rows[0] : review.rows.find(item => item.key === key);
      if (!row) return;
      const dialog = document.createElement('dialog');
      dialog.className = 'hq-review-dialog';
      dialog.setAttribute('aria-label', 'Review next');
      const title = document.createElement('h2');
      title.textContent = row.title;
      const reason = document.createElement('p');
      reason.textContent = `${row.reason} · ${row.owner}`;
      const stop = document.createElement('button');
      stop.textContent = 'Stop';
      stop.onclick = () => dialog.close();
      dialog.append(reason, title, stop);
      document.body.append(dialog);
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      dialog.showModal();
    }
  };
  return review;
}
