/**
 * action-center.js
 *
 * Cross-workspace triage view for mission opportunities. Talks to
 * /api/action-center/opportunities. Standalone IIFE — no shared state with
 * the workspace-detail module so this page can load independently.
 */

(function () {
  'use strict';

  // --- DOM helpers ---
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  // --- State ---
  // Optional workspace scope from the URL (?workspace=<id>). When set, the list
  // is filtered to one workspace and a banner offers a way back to all findings.
  const workspaceFilter = new URLSearchParams(window.location.search).get('workspace') || '';
  // The single opportunity targeted by the open dismiss/snooze modal. Set
  // when the user clicks Dismiss/Snooze on a row; consumed when the modal's
  // primary action fires.
  let activeTarget = null;
  let loadGeneration = 0;
  let lastLoaded = null;
  let workspaceName = workspaceFilter;

  // --- Rendering ---
  const PRIORITY_CHIP_CLASSES = {
    critical: 'action-center-priority-danger',
    high: 'action-center-priority-warning',
    medium: 'action-center-priority-warning'
  };

  function escapeHtml(s) {
    if (s == null) return '';
    return String(s)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const now = Date.now();
    const diff = now - d.getTime();
    if (diff < 60_000) return 'just now';
    if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
    if (diff < 7 * 86_400_000) return `${Math.round(diff / 86_400_000)}d ago`;
    return d.toLocaleDateString();
  }

  function priorityChip(p) {
    const intent = Object.hasOwn(PRIORITY_CHIP_CLASSES, p) ? PRIORITY_CHIP_CLASSES[p] : '';
    const label = p ? String(p).toUpperCase() : 'UNRANKED';
    return `<span class="badge ${intent}">${escapeHtml(label)}</span>`;
  }

  function statusChip(s) {
    const labels = {
      new: 'New',
      snoozed: 'Snoozed',
      resolved: 'Resolved',
      dismissed: 'Dismissed',
      planned: 'Planned'
    };
    const muted = s === 'resolved' || s === 'dismissed' || s === 'planned';
    return `<span class="badge ${muted ? 'badge-secondary' : 'action-center-status-active'}">${escapeHtml(Object.hasOwn(labels, s) ? labels[s] : s || '')}</span>`;
  }

  function assistantSourceHTML(item) {
    if (item.source_type !== 'assistant_suggestion') return '';
    const label = item.source_label ? ` · ${escapeHtml(item.source_label)}` : '';
    const confidence = item.confidence ? ` · ${escapeHtml(item.confidence)} confidence` : '';
    const sourceURL = String(item.source_url || '').trim();
    const safeSourceURL = /^\/workspaces\/[a-z0-9-]+\/assistant$/.test(sourceURL)
      ? escapeHtml(sourceURL)
      : '';
    const evidence = item.evidence
      ? `<details class="action-center-details"><summary>Evidence</summary><div class="action-center-details-body">${escapeHtml(item.evidence)}</div></details>`
      : '';
    const sourceLink = safeSourceURL
      ? `<a href="${safeSourceURL}" class="action-center-source-link">Open source</a>`
      : '';
    return `<div class="action-center-source"><strong>Assistant suggestion</strong>${label}${confidence}${evidence}${sourceLink}</div>`;
  }

  // A goal run's summary row ("N suggested tasks in <workspace>") points at the
  // workspace's Backlog drawer, where the suggested tickets live. Only exactly
  // that address gets a link; triaging the row never touches the tickets.
  const GOAL_SUGGESTIONS_BACKLOG_LINK = /^\/workspaces\/[a-z0-9][a-z0-9-]{0,79}\?panel=backlog$/;

  function isGoalSuggestionsRow(item) {
    return item.source_type === 'goal_suggestions';
  }

  function goalSuggestionsHTML(item) {
    if (!isGoalSuggestionsRow(item)) return '';
    const sourceURL = String(item.source_url || '').trim();
    const link = GOAL_SUGGESTIONS_BACKLOG_LINK.test(sourceURL)
      ? `<a href="${escapeHtml(sourceURL)}" class="action-center-goal-backlog-link">Open Backlog</a>`
      : '';
    const titles = item.evidence
      ? `<details class="action-center-details"><summary>Suggested tickets</summary><div class="action-center-details-body">${escapeHtml(item.evidence)}</div></details>`
      : '';
    return `<div class="action-center-goal-suggestions">${titles}${link}</div>`;
  }

  // Goal-run findings (and other non-assistant findings) store evidence and a
  // recommended action; show both behind one expander (FR16, FR29).
  function findingDetailsHTML(item) {
    if (item.source_type === 'assistant_suggestion' || isGoalSuggestionsRow(item)) return '';
    const evidence = String(item.evidence || '').trim();
    const action = String(item.recommended_action || '').trim();
    if (!evidence && !action) return '';
    const parts = [];
    if (evidence) {
      parts.push(
        `<div class="action-center-details-label">Evidence</div><div class="action-center-details-body">${escapeHtml(evidence)}</div>`
      );
    }
    if (action) {
      parts.push(
        `<div class="action-center-details-label">Recommended action</div><div class="action-center-details-body">${escapeHtml(action)}</div>`
      );
    }
    return `<details class="action-center-details"><summary>Evidence and recommended action</summary>${parts.join('')}</details>`;
  }

  // A "Daily Brief ready" item links to the Daily Brief station in My HQ, where
  // the brief is read. The link is rendered only for exactly the station
  // address (/workspaces/<slug>?station=daily-brief, the shape
  // daily-brief-station.js builds); any other source_url on any other item
  // gets no link from here.
  const DAILY_BRIEF_STATION_LINK = /^\/workspaces\/[a-z0-9][a-z0-9-]{0,79}\?station=daily-brief$/;

  function dailyBriefLinkHTML(item) {
    const sourceURL = String(item.source_url || '').trim();
    if (!DAILY_BRIEF_STATION_LINK.test(sourceURL)) return '';
    return `<div class="action-center-source"><a href="${escapeHtml(sourceURL)}">Open Daily Brief</a></div>`;
  }

  function backlogActionHTML(item) {
    // A goal run's summary row already points at Backlog tickets; adding it to
    // the Backlog would only file a ticket about tickets.
    if (isGoalSuggestionsRow(item)) return '';
    // A planned finding already has a linked Backlog item — offer a direct
    // deep link to it (Group 5's ?panel=backlog&task= contract) instead of
    // re-showing the capture action; the endpoint is idempotent either way,
    // but a direct link is the clearer affordance once linked (FR26, 29).
    if (item.status === 'planned' && item.linked_task_id) {
      const slug = String(item.linked_workspace_slug || item.workspace_slug || '').trim();
      if (!slug)
        return '<span class="action-center-unavailable">Backlog workspace unavailable</span>';
      const href = `/workspaces/${encodeURIComponent(slug)}?panel=backlog&task=${encodeURIComponent(item.linked_task_id)}`;
      return `<a class="modern-btn modern-btn-secondary action-center-backlog" href="${href}" title="View in Backlog">View in Backlog</a>`;
    }
    return `<button class="modern-btn modern-btn-secondary action-center-backlog" data-action="add-to-backlog" title="Add to Backlog">Add to Backlog</button>`;
  }

  function rowHTML(item) {
    const unseen = !item.seen_at;
    const workspaceSlug = String(item.workspace_slug || '').trim();
    const opened = workspaceSlug ? `/workspaces/${encodeURIComponent(workspaceSlug)}` : '';
    const title = escapeHtml(item.title || 'Untitled finding');
    const workspaceName = escapeHtml(item.workspace_name || item.workspace_id);
    return `
      <div class="action-center-row" data-ws="${escapeHtml(item.workspace_id)}" data-workspace-slug="${escapeHtml(workspaceSlug)}" data-id="${escapeHtml(item.id)}"
           ${unseen ? 'data-unread="true"' : ''}>
        <div class="action-center-chips">
          ${priorityChip(item.priority)}
          ${statusChip(item.status)}
        </div>
        <div class="action-center-copy">
          <div class="action-center-title">
            ${unseen ? '<span role="img" aria-label="Unread" title="Unread" class="action-center-unread-dot"></span>' : ''}
            ${opened ? `<a href="${opened}" data-action="open">${title}</a>` : `<strong>${title}</strong>`}
          </div>
          <div class="action-center-summary">${escapeHtml(item.summary || '')}</div>
          ${assistantSourceHTML(item)}
          ${findingDetailsHTML(item)}
          ${goalSuggestionsHTML(item)}
          ${dailyBriefLinkHTML(item)}
          <div class="action-center-metadata">
            ${opened ? `<a href="${opened}">${workspaceName}</a>` : `<span>${workspaceName} · Workspace unavailable</span>`}
            · ${escapeHtml(fmtTime(item.updated_at))}
          </div>
        </div>
        <div class="action-center-actions">
          ${backlogActionHTML(item)}
          <button class="btn btn-secondary" type="button" data-action="resolve" title="Mark resolved">Resolve</button>
          <button class="btn btn-secondary" type="button" data-action="snooze" title="Snooze">Snooze</button>
          <button class="btn btn-outline-danger" type="button" data-action="dismiss" title="Dismiss">Dismiss</button>
        </div>
      </div>
    `;
  }

  function emptyHTML(status) {
    const scoped = Boolean(workspaceFilter);
    const labels = {
      new: 'new',
      snoozed: 'snoozed',
      resolved: 'resolved',
      dismissed: 'dismissed',
      planned: 'planned'
    };
    const title = !status
      ? `No active findings${scoped ? ' in this workspace' : ''}`
      : status === 'all' && !scoped
        ? 'No findings'
        : 'No matching findings';
    const detail = !status
      ? 'Nothing is waiting for triage in this view. Snoozed findings return when they are due.'
      : status === 'all'
        ? `There are no findings${scoped ? ' in this workspace' : ' across your workspaces'}.`
        : `There are no ${labels[status] || 'matching'} findings${scoped ? ' in this workspace' : ''}.`;
    const clear = scoped
      ? '<a href="/action-center?status=all" class="modern-btn modern-btn-secondary">Clear filters</a>'
      : status !== 'all'
        ? '<button type="button" data-action="clear-filters" class="modern-btn modern-btn-secondary">Show all findings</button>'
        : '';
    return `<h3>${title}</h3><p>${detail}</p><div class="action-center-empty-actions">${clear}<a href="/" class="modern-btn modern-btn-secondary">Open Workspace Map</a></div>`;
  }

  function render(items, status, mutationRow = null) {
    const list = $('#action-center-list');
    if (!list) return;
    // Only restore focus if the replaced list owned it. Filter/refresh controls
    // keep focus, and background responses never pull it away from another area.
    const focusedRow =
      document.activeElement?.closest?.('.action-center-row') ||
      (document.activeElement === document.body ? mutationRow : null);
    const rows = $$('.action-center-row');
    const index = rows.indexOf(focusedRow);
    list.innerHTML = items.map(rowHTML).join('');
    list.hidden = items.length === 0;
    const empty = $('#action-center-empty');
    if (empty) {
      empty.innerHTML = emptyHTML(status);
      empty.hidden = items.length > 0;
    }
    if (index >= 0) {
      const nextRows = $$('.action-center-row');
      const next =
        nextRows.find(
          row =>
            row.dataset.id === focusedRow.dataset.id && row.dataset.ws === focusedRow.dataset.ws
        ) || nextRows[Math.min(index, nextRows.length - 1)];
      (next?.querySelector('a, button') || $('#action-center-status'))?.focus();
    }
  }

  // --- Home library cards (library-manager-notifications FR 13) ---
  // Derived per request from each Home's scan digest and ready suggestions.
  // A card only links to the Home's suggestions shelf; there is nothing to
  // dismiss or resolve here, and it disappears once nothing is ready.
  const LIBRARY_SHELF_ROUTE = /^\/workspaces\/[^/?#\s]+\/assistant#projectLibraryProposals$/;

  function libraryCount(value) {
    return Number.isInteger(value) && value > 0 ? value : 0;
  }

  function libraryCardHTML(card) {
    if (!card || typeof card !== 'object') return '';
    const route = typeof card.route === 'string' ? card.route : '';
    if (!LIBRARY_SHELF_ROUTE.test(route)) return '';
    const fresh = libraryCount(card.new);
    const ready = libraryCount(card.activatable);
    const review = libraryCount(card.ready_proposals);
    // New songs the last scan found that still have no tags (lead-brings-up-tags).
    const untagged = libraryCount(card.new_untagged);
    if (!ready && !review && !untagged) return '';
    const parts = [];
    if (fresh) parts.push(`${fresh} new`);
    if (ready) parts.push(`${ready} ready to set up`);
    if (untagged) parts.push(`${untagged} to tag`);
    if (review) parts.push(`${review} ${review === 1 ? 'suggestion' : 'suggestions'} to review`);
    const name = String(card.home_name || '').trim() || 'Base';
    const scanned = card.scanned_at ? ` · scanned ${fmtTime(card.scanned_at)}` : '';
    const partial = card.coverage === 'partial' ? ' · partial scan' : '';
    return `
      <article class="action-center-library-card" data-home-id="${escapeHtml(card.home_id)}">
        <div class="action-center-library-copy">
          <strong>${escapeHtml(name)}</strong>
          <span class="action-center-library-counts">${escapeHtml(parts.join(' · ') + scanned + partial)}</span>
        </div>
        <a class="modern-btn modern-btn-secondary action-center-library-open" href="${escapeHtml(route)}" aria-label="${escapeHtml(`Open ${name} suggestions shelf`)}">Open shelf</a>
      </article>
    `;
  }

  function renderLibrary(cards) {
    const section = $('#action-center-library');
    const container = $('#action-center-library-cards');
    if (!section || !container) return;
    const visible = (Array.isArray(cards) ? cards : []).filter(
      card => !workspaceFilter || (card && card.home_id === workspaceFilter)
    );
    const html = visible.map(libraryCardHTML).filter(Boolean);
    container.innerHTML = html.join('');
    section.hidden = html.length === 0;
  }

  async function fetchLibrary() {
    try {
      const resp = await fetch('/api/action-center/library');
      if (!resp.ok) return [];
      const data = await resp.json();
      return Array.isArray(data.items) ? data.items : [];
    } catch (_) {
      return []; // Library cards are optional; findings still load.
    }
  }

  function renderFilterBanner(items) {
    const el = $('#action-center-filter-banner');
    if (!el) return;
    if (!workspaceFilter) {
      el.style.display = 'none';
      return;
    }
    // Prefer the human-readable workspace name from a returned item; fall back
    // to the id when the filtered workspace currently has no findings.
    const match = items.find(i => i.workspace_id === workspaceFilter);
    if (match?.workspace_name) workspaceName = match.workspace_name;
    el.style.display = '';
    el.innerHTML = `Showing findings for <strong>${escapeHtml(workspaceName)}</strong>. <a href="/action-center">Show all workspaces</a>`;
  }

  function setStatus(msg, kind) {
    const el = $('#action-center-status');
    if (!el) return;
    el.textContent = msg || '';
    el.setAttribute('data-kind', kind || 'info');
  }

  // Success message with a clickable link to the created/linked item, so the
  // user doesn't have to hunt for it after Add to Backlog (FR26, 29).
  function setStatusWithLink(msg, href, linkLabel) {
    const el = $('#action-center-status');
    if (!el) return;
    el.setAttribute('data-kind', 'info');
    el.innerHTML = `${escapeHtml(msg)} <a href="${href}">${escapeHtml(linkLabel)}</a>`;
  }

  // --- API ---
  async function fetchList(status, sort) {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (sort) params.set('sort', sort);
    if (workspaceFilter) params.set('workspace', workspaceFilter);
    const url = `/api/action-center/opportunities${params.toString() ? '?' + params.toString() : ''}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`status ${resp.status}`);
    return resp.json();
  }

  async function callMutation(workspaceID, opportunityID, action, body) {
    const url = `/api/action-center/opportunities/${encodeURIComponent(workspaceID)}/${encodeURIComponent(opportunityID)}/${action}`;
    const opts = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    const resp = await fetch(url, opts);
    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}));
      throw new Error(errBody.message || `status ${resp.status}`);
    }
    return resp.json();
  }

  function setHidden(selector, hidden) {
    const el = $(selector);
    if (el) el.hidden = hidden;
  }

  function showRetainedRows() {
    const el = $('#action-center-retained');
    if (!el) return;
    el.hidden = !lastLoaded?.count;
    el.textContent = lastLoaded?.count
      ? `Showing last-loaded findings: ${lastLoaded.label}${workspaceFilter ? ' · this workspace' : ' · all workspaces'}. Current filters have not been refreshed.`
      : '';
  }

  async function reload(mutationRow = null) {
    const generation = ++loadGeneration;
    const status = $('#action-center-status-filter').value || '';
    const sort = $('#action-center-sort').value || 'priority';
    const label = $('#action-center-status-filter').selectedOptions?.[0]?.textContent || 'Active';
    void fetchLibrary().then(cards => {
      if (generation === loadGeneration) renderLibrary(cards);
    });
    setHidden('#action-center-empty', true);
    setHidden('#action-center-error', true);
    showRetainedRows();
    $('#action-center-results')?.setAttribute('aria-busy', 'true');
    renderFilterBanner([]);
    setStatus('Loading findings…');
    try {
      const data = await fetchList(status, sort);
      if (generation !== loadGeneration) return false;
      if (!Array.isArray(data?.items) || data.items.some(item => !item || typeof item !== 'object'))
        throw new Error('Invalid findings response');
      const items = data.items;
      lastLoaded = { count: items.length, label };
      setHidden('#action-center-retained', true);
      setStatus(`${items.length} finding${items.length === 1 ? '' : 's'}`);
      render(items, status, mutationRow);
      renderFilterBanner(items);
      return true;
    } catch (_) {
      if (generation !== loadGeneration) return false;
      setStatus('Findings could not be refreshed.', 'error');
      setHidden('#action-center-error', false);
      return false;
    } finally {
      if (generation === loadGeneration)
        $('#action-center-results')?.setAttribute('aria-busy', 'false');
    }
  }

  function showMutationModal(el) {
    // Bootstrap ignores hide() during its opening transition. A fast mutation
    // must wait for the public shown event before trying to close the dialog.
    activeTarget.modalReady = new Promise(resolve => {
      el.addEventListener(
        'shown.bs.modal',
        () => {
          const first = el.querySelector(
            el.id === 'action-center-dismiss-modal'
              ? 'input[type="radio"]:checked'
              : '[data-snooze-preset]'
          );
          first?.focus();
          resolve();
        },
        { once: true }
      );
    });
    if (el.id === 'action-center-snooze-modal') clearSnoozeValidation();
    bootstrap.Modal.getOrCreateInstance(el).show();
  }

  // Wait for the modal to release its focus trap before restoring the row's
  // trigger. The subsequent render can then move focus if that row disappears.
  async function closeMutationModal(selector, trigger) {
    const el = $(selector);
    const restore = el?.contains(document.activeElement);
    if (typeof bootstrap !== 'undefined' && el) {
      const modal = bootstrap.Modal.getInstance(el);
      if (modal && el.classList.contains('show')) {
        await new Promise(resolve => {
          el.addEventListener('hidden.bs.modal', resolve, { once: true });
          modal.hide();
        });
      }
    }
    if (restore && trigger?.isConnected) trigger.focus();
  }

  async function handleMutation(target, action, body, modalSelector, modalButton) {
    const trigger = modalButton || target.trigger;
    const mutationRow =
      trigger === document.activeElement ? target.trigger?.closest('.action-center-row') : null;
    if (trigger) trigger.disabled = true;
    try {
      await callMutation(target.workspaceID, target.opportunityID, action, body);
      if (modalSelector) {
        await target.modalReady;
        await closeMutationModal(modalSelector, target.trigger);
      }
      await reload(mutationRow);
    } catch (e) {
      setStatus(
        `${action === 'resolve' ? 'Resolve' : action === 'dismiss' ? 'Dismiss' : 'Snooze'} failed: ${e.message}`,
        'error'
      );
    } finally {
      if (trigger) {
        trigger.disabled = false;
        if (mutationRow && trigger.isConnected && document.activeElement === document.body)
          trigger.focus();
      }
    }
  }

  // Add to Backlog (PRD workspace-backlog FR26-29): non-destructive like
  // Resolve, so it fires directly (no confirm modal) — but shows an explicit
  // pending state on the clicked button and a success link to the created
  // item, since unlike Resolve it produces a new record worth navigating to.
  async function handleAddToBacklog(workspaceID, opportunityID, triggerBtn) {
    const originalLabel = triggerBtn ? triggerBtn.textContent : '';
    const mutationRow =
      triggerBtn === document.activeElement ? triggerBtn?.closest('.action-center-row') : null;
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Adding…';
    }
    try {
      const data = await callMutation(workspaceID, opportunityID, 'add-to-backlog');
      if (!(await reload(mutationRow))) return; // Keep the reload failure and Retry visible.
      const item = data && data.item;
      const workspaceSlug = String(data?.workspace_slug || '').trim();
      if (item && item.id && workspaceSlug) {
        setStatusWithLink(
          'Added to backlog.',
          `/workspaces/${encodeURIComponent(workspaceSlug)}?panel=backlog&task=${encodeURIComponent(item.id)}`,
          'Open item'
        );
      } else {
        setStatus('Added to backlog.');
      }
    } catch (e) {
      setStatus(`Add to Backlog failed: ${e.message}`, 'error');
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = originalLabel;
        if (mutationRow && triggerBtn.isConnected && document.activeElement === document.body)
          triggerBtn.focus();
      }
    }
  }

  // --- Event wiring ---
  function handleRowClick(evt) {
    const row = evt.target.closest('.action-center-row');
    if (!row) return;
    const workspaceID = row.dataset.ws;
    const opportunityID = row.dataset.id;
    const triggerBtn = evt.target.closest('[data-action]');
    const action = triggerBtn?.dataset.action;
    if (!action) return;

    if (action === 'open') {
      // Keep native keyboard, modified-click and middle-click navigation.
      // keepalive lets the seen request finish after ordinary navigation too.
      if (evt.type === 'auxclick' && evt.button !== 1) return;
      void fetch(
        `/api/action-center/opportunities/${encodeURIComponent(workspaceID)}/${encodeURIComponent(opportunityID)}`,
        { keepalive: true }
      ).catch(() => {});
      return;
    }
    if (evt.type === 'auxclick') return;

    activeTarget = { workspaceID, opportunityID, trigger: triggerBtn };
    if (action === 'add-to-backlog') {
      void handleAddToBacklog(workspaceID, opportunityID, triggerBtn);
      return;
    }
    if (action === 'resolve') {
      void handleMutation(activeTarget, 'resolve');
      return;
    }
    if (action === 'dismiss') {
      const modalEl = $('#action-center-dismiss-modal');
      if (typeof bootstrap !== 'undefined' && modalEl) {
        showMutationModal(modalEl);
      } else {
        // Fallback: dismiss with no reason if Bootstrap isn't available.
        void handleMutation(activeTarget, 'dismiss');
      }
      return;
    }
    if (action === 'snooze') {
      const modalEl = $('#action-center-snooze-modal');
      if (typeof bootstrap !== 'undefined' && modalEl) {
        showMutationModal(modalEl);
      } else {
        void handleMutation(activeTarget, 'snooze', { preset: 'next_week' });
      }
    }
  }

  function clearSnoozeValidation() {
    const input = $('#action-center-snooze-custom');
    input?.classList.remove('is-invalid');
    input?.removeAttribute('aria-invalid');
    setHidden('#action-center-snooze-error', true);
  }

  function wireModals() {
    for (const selector of ['#action-center-dismiss-modal', '#action-center-snooze-modal']) {
      const modal = $(selector);
      modal?.addEventListener('hidden.bs.modal', () => {
        const trigger = activeTarget?.trigger;
        if (
          trigger?.isConnected &&
          (document.activeElement === document.body || modal.contains(document.activeElement))
        )
          trigger.focus();
      });
    }
    const dismissBtn = $('#action-center-dismiss-confirm');
    if (dismissBtn) {
      dismissBtn.addEventListener('click', async () => {
        if (!activeTarget) return;
        const reasonEl = document.querySelector(
          'input[name="action-center-dismiss-reason"]:checked'
        );
        const reason = reasonEl ? reasonEl.value : '';
        await handleMutation(
          activeTarget,
          'dismiss',
          reason ? { reason } : null,
          '#action-center-dismiss-modal',
          dismissBtn
        );
      });
    }

    $$('#action-center-snooze-modal [data-snooze-preset]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!activeTarget) return;
        await handleMutation(
          activeTarget,
          'snooze',
          { preset: btn.dataset.snoozePreset },
          '#action-center-snooze-modal',
          btn
        );
      });
    });

    $('#action-center-snooze-custom')?.addEventListener('input', clearSnoozeValidation);
    const customGo = $('#action-center-snooze-custom-go');
    if (customGo) {
      customGo.addEventListener('click', async () => {
        if (!activeTarget) return;
        const input = $('#action-center-snooze-custom');
        const raw = input.value;
        const date = new Date(raw);
        if (!raw || Number.isNaN(date.getTime())) {
          input.classList.add('is-invalid');
          input.setAttribute('aria-invalid', 'true');
          const error = $('#action-center-snooze-error');
          error.textContent = 'Choose a valid date and time.';
          error.hidden = false;
          input.focus();
          return;
        }
        await handleMutation(
          activeTarget,
          'snooze',
          { until: date.toISOString() },
          '#action-center-snooze-modal',
          customGo
        );
      });
    }
  }

  function init() {
    const list = $('#action-center-list');
    if (!list) return; // Action Center page not loaded.
    list.addEventListener('click', handleRowClick);
    list.addEventListener('auxclick', handleRowClick);
    const statusFilter = $('#action-center-status-filter');
    // Clear a workspace scope and status together via the empty state's link.
    if (new URLSearchParams(window.location.search).get('status') === 'all')
      statusFilter.value = 'all';
    statusFilter?.addEventListener('change', () => void reload());
    $('#action-center-sort')?.addEventListener('change', () => void reload());
    $('#action-center-refresh')?.addEventListener('click', () => void reload());
    $('#action-center-retry')?.addEventListener('click', () => {
      $('#action-center-refresh')?.focus();
      void reload();
    });
    $('#action-center-empty')?.addEventListener('click', evt => {
      if (!evt.target.closest('[data-action="clear-filters"]')) return;
      statusFilter.value = 'all';
      statusFilter.focus();
      void reload();
    });
    wireModals();
    reload();
  }

  // Test-only export surface (mirrors workspace-map.js/workspace-hub-smart-
  // input.js's window.X pattern) — purely additive, changes no runtime
  // behavior. init() still fires automatically below.
  window.ActionCenter = {
    rowHTML,
    statusChip,
    priorityChip,
    backlogActionHTML,
    assistantSourceHTML,
    findingDetailsHTML,
    goalSuggestionsHTML,
    dailyBriefLinkHTML,
    handleAddToBacklog,
    escapeHtml,
    fmtTime,
    libraryCardHTML,
    renderLibrary,
    emptyHTML,
    render,
    reload,
    handleRowClick
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
