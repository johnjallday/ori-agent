// file-janitor-console.js — the File Janitor panel on the workspace detail
// page.
//
// It renders two states from one server response
// (GET /api/workspaces/{id}/file-janitor):
//
//   • Setup required — a card that names the folder Ori will watch, states
//     exactly what approving it allows (list + metadata, approved moves into
//     <folder>/Filed, recoverable Trash, never permanent deletion), shows the
//     daily catch-up time in local time, and notes that reading file contents
//     is a separate opt-in that stays off.
//   • Configured — the folder in use, a status summary (state, pending count,
//     last scan), a Scan now action, and the review batch: one row per
//     proposed file with its category, destination, reason, and confidence.
//
// Two rules this module follows deliberately:
//   • It mounts only when the server says the workspace is a File Janitor
//     workspace (status.applies). Provenance is decided server-side.
//   • The only path it ever sends is the one the user picked or typed and then
//     explicitly confirmed. Nothing here selects a folder on its own.
(function () {
  'use strict';

  const MOUNT_ID = 'fileJanitorMount';
  const WORKSPACE_VIEW_MODE_EVENT = 'ori:workspace-view-mode-changed';
  const WORKSPACE_VIEW_MODES = new Set(['details', 'map', 'tickets', 'dashboard']);

  // Set by renderSetupCard so the folder picker can re-enable the confirm
  // button after writing a path straight into the input.
  let syncSetupConfirmEnabled = null;

  let workspaceId = '';
  let busy = false;
  let lastStatus = null;
  let setupReview = null;
  let stationBuildWorkspace = '';
  let buildProgress = null;
  const buildObserver = window.FilingStationBuild?.observer({
    reduced: () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    async read(id) {
      const r = await fetch(apiBase(id) + '/setup-review?station=progress', { cache: 'no-store' });
      if (!r.ok) throw Error();
      const b = (await r.json()).build;
      if (id !== wsId() || disposed) throw Error();
      return { ...b, id };
    },
    paint(b) {
      const previous = buildProgress;
      buildProgress = b;
      notifySubscribers();
      document.dispatchEvent(new CustomEvent('ori:filing-build-progress'));
      if (consoleOpen) {
        const line = document.getElementById('fileJanitorBuildProgress');
        if (line && b.running && previous?.running && b.operation_id === previous.operation_id)
          line.textContent = b.line;
        else if (preparation || previous?.running || b.running) renderConsole();
      }
      if (!preparation && previous?.running && !b.running) void refresh();
    }
  });
  const stationBuildOpen = () => Boolean(stationBuildWorkspace && stationBuildWorkspace === wsId());
  let setupSelection = null;
  let setupReviewRequest = 0;
  let setupDraft = null;
  let preparation = null;
  // This page can celebrate only a receipt from its own explicit confirmation.
  let firstPreview = null;
  let statusRequest = 0;
  let batchRequest = 0;
  let historyRequest = 0;
  let receiptRequest = 0;
  let generation = 0;
  let disposed = false;
  let statusLoadState = 'loading';
  let historyLoadState = 'loading';
  let historyListLoadState = 'loading';
  let latestReceipt = null;
  let latestReceiptRecord = null;
  let receiptLoaded = false;
  let lastBatch = null;
  let lastCandidates = [];
  let reviewView = 'groups';
  let locatedCandidateID = '';
  let draftEnabled = true;
  let reviewDraft = null;
  let draftLoadState = 'idle';
  let draftRequest = 0;
  let draftWriteChain = Promise.resolve();
  let failedDraftEdit = null;
  // The picture of the folder after filing: one bounded read of the saved scan,
  // plus the one open "and N more" list. Both are projections; the saved choices
  // stay in reviewDraft and are only ever changed through submitReviewEdit.
  let picture = null;
  let pictureLoadState = 'idle';
  let pictureRequest = 0;
  let pictureMore = null;
  let pictureMoreRequest = 0;
  // The list that was open when a save changed the revisions it was read from.
  let pictureReopen = null;
  let savedBatches = [];
  let savedBatchOffset = 0;
  let savedBatchTotal = 0;
  let savedBatchLoadState = 'idle';
  let savedBatchRequest = 0;
  // Assistant-led setup may link to the exact first-review batch. Keep that
  // immutable identity until the user explicitly starts another scan.
  let linkedBatchID = (() => {
    try {
      const value = new URLSearchParams(window.location.search || '').get('batch_id') || '';
      return /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : '';
    } catch (_) {
      return '';
    }
  })();
  let categories = [];
  // Selected candidate IDs. Selection starts empty on every render and is
  // never pre-filled: opening the review surface must not be able to cause a
  // file mutation (FR-62).
  let selected = new Set();
  // Active state filter: '' (all), 'needs_review', 'pending', 'skipped'. The
  // server owns the filtering; this is only what to ask it for.
  let filter = '';
  // Server-side paging. A batch can hold hundreds of files, and rendering one
  // DOM row per candidate is what makes a large review unusable — so the page
  // is bounded and only the page is requested (FR-109, FR-150).
  const PAGE_SIZE = 50;
  // The most choices a default view is trusted to carry (a sanity bound; a stored
  // draft is capped at 1,000 by the server).
  const MAX_DEFAULT_CHOICES = 100000;
  let pageOffset = 0;
  // Counts for the WHOLE batch, from the server. The filter labels and the
  // "showing X of Y" line come from these rather than from the rows on screen,
  // which are only ever one page of them.
  let batchTotal = 0;
  let filteredTotal = 0;
  let filterCounts = {};
  // A failed read is not an empty batch. Keep its state separate from the last
  // successful payload so stale facts can be labelled and made inert.
  let batchLoadState = 'idle';
  let batchLoaded = false;
  // The latest successful transition distinguishes first use, a scan with no
  // proposals, and a batch whose candidates all reached outcomes.
  let emptyReviewState = 'unscanned';
  let reviewStatusMessage = '';
  // What filing would do right now (the server's plan check) and the person's
  // press on it. The plan is a read that issues no authority; one File press quotes
  // it, and the server works it out again before anything moves. Nothing here is
  // persisted: the Trash tick, the plan and any retry key live in this page only.
  let plan = null;
  let planLoadState = 'idle';
  let planRequest = 0;
  let planTimer = 0;
  // The Trash count the person ticked "Yes, move N files to Trash" for; 0 = not
  // ticked. It is never restored after a reload and is cleared whenever the count
  // it was ticked for changes.
  let trashAcknowledgedFor = 0;
  // The retry key of a press whose answer was lost, so pressing again reports the
  // first result instead of filing twice.
  let pendingPress = null;
  // Fences a press answer that arrives after the review it belonged to is gone.
  let approvalGeneration = 0;
  // The planned final name of each file the plan was asked about, by candidate id,
  // and which files those were (so a redraw that shows others asks again).
  let planItems = Object.create(null);
  let planAskedKey = '';
  // R36: after a press found the plan had changed (and moved nothing), the files
  // whose plan differs from what the person looked at. Cleared by the next save,
  // press or reload. lookedNames is what was on screen when that press happened.
  let changedMarks = new Set();
  let lookedNames = null;
  // What the last refused press said, shown beside the button until the person acts.
  let pressNotice = '';
  // A File request is in flight: the console does not close under it.
  let pressing = false;
  // What the last press reported, shown until the person leaves the Review tab,
  // closes the console, changes folder or presses again.
  let lastResults = null;
  // Undo all or "Scan again" is running: the buttons wait, and say so.
  let receiptBusy = false;
  // A scan this console made while a review was open; the open review is kept (R62).
  let newerScanID = '';
  // The most recent filing, for History's one line (R46), and which read it came from.
  let lastFiling = null;
  let lastFilingRequest = 0;
  // The file selected for the bar above the File button (R23); one at a time.
  let selectedFile = null;
  let candidateInspection = null;
  // Rows the person asked Ori to stop asking about, kept only for this page so the
  // row can say so and offer "Review again" (R22). Keyed by scan.
  const keptRows = new Map();
  let protectionFact = null;
  let protectionRequest = 0;
  let departingForProtection = false;
  let restoringProtection = false;
  let protectionCandidates = new Map();
  let protectionReturnRetry = null;
  const pendingDecisionWrites = new Set();
  const failedDecisionIDs = new Set();
  let decisionWriteChain = Promise.resolve();
  // Files the user has explicitly marked for Trash. Kept apart from `selected`
  // so a move selection and a removal can never be confused for one another.
  let trashMarked = new Set();
  // Expanded metadata belongs to a candidate within one batch. It survives
  // filters, paging, and benign same-batch repaints, but not a new folder or
  // scan batch.
  let expandedCandidates = new Set();
  let historyActions = [];
  // Receiving workspaces' names by ID, for History's "sent to <receiver>".
  let historyReceivers = {};
  let historyLoaded = false;
  let historyFilter = '';
  let historyQuery = '';
  let historyQueryInput = '';
  let historyLookup = null;
  // The last undo outcome, kept so the history reload that follows an undo does
  // not wipe the explanation the user needs to read.
  let historyStatusMessage = '';
  // True while a scan the user started is in flight, so the header can say so.
  let scanning = false;
  let scanFailed = false;
  let settingsOpen = false;
  let settingsMessage = '';
  // Revoking asks once before acting: it is the one control that takes
  // something away the user cannot get back with a click.
  let revokeConfirmed = false;

  // The URL carries a slug. API identity comes only from explicit state or the
  // UUID the server publishes before this deferred script runs.
  function wsId() {
    if (workspaceId) return workspaceId;
    if (typeof window === 'undefined') return '';
    return String(window.currentWorkspaceId || document.body?.dataset?.workspaceId || '');
  }

  function requestScope() {
    return { id: wsId(), generation };
  }

  function scopeCurrent(scope) {
    return !disposed && scope.id === wsId() && scope.generation === generation;
  }

  function completionTime(value) {
    if (!value || String(value).startsWith('0001-')) return null;
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }

  function invalidateFolderState() {
    generation++;
    keptRows.clear();
    lastResults = null;
    lastFiling = null;
    receiptBusy = false;
    newerScanID = '';
    discardProtectionApproval();
    protectionRequest++;
    protectionFact = null;
    protectionCandidates.clear();
    protectionReturnRetry = null;
    departingForProtection = false;
    failedDecisionIDs.clear();
    batchRequest++;
    historyRequest++;
    receiptRequest++;
    setupReviewRequest++;
    setupDraft = null;
    firstPreview = null;
    lastBatch = null;
    lastCandidates = [];
    resetPicture();
    resetReviewDraft();
    draftEnabled = true;
    reviewView = 'groups';
    locatedCandidateID = '';
    savedBatches = [];
    savedBatchOffset = 0;
    savedBatchTotal = 0;
    savedBatchLoadState = 'idle';
    savedBatchRequest++;
    categories = [];
    selected = new Set();
    trashMarked = new Set();
    expandedCandidates = new Set();
    linkedBatchID = '';
    pageOffset = 0;
    filter = '';
    batchTotal = 0;
    filteredTotal = 0;
    filterCounts = {};
    batchLoadState = 'idle';
    batchLoaded = false;
    historyActions = [];
    historyLoaded = false;
    historyFilter = '';
    historyQuery = historyQueryInput = '';
    historyLookup = null;
    historyLoadState = 'loading';
    historyListLoadState = 'loading';
    latestReceipt = null;
    latestReceiptRecord = null;
    receiptLoaded = false;
    historyStatusMessage = '';
    emptyReviewState = 'unscanned';
    reviewStatusMessage = '';
    scanning = false;
    scanFailed = false;
    busy = false;
  }

  // Page teardown invalidates asynchronous callbacks, not operations already sent.
  function dispose() {
    disposed = true;
    buildObserver?.reset();
    buildProgress = null;
    preparation = null;
    close({ keepUrl: true });
    invalidateFolderState();
    statusRequest++;
    lastStatus = null;
    setupReview = null;
    setupSelection = null;
    statusLoadState = 'loading';
    subscribers.clear();
  }

  // API_PREFIX is the canonical File Janitor route segment. Every request this
  // module makes goes through apiBase, so the prefix is stated once.
  //
  // The server still serves the legacy `downloads-janitor` prefix, and will for
  // this whole release — persisted deep links and any out-of-repo caller still
  // use it, and Go route-parity tests cover it (see
  // internal/filejanitorhttp/route_parity_test.go). In-repo callers use the
  // canonical prefix so the legacy alias can eventually be retired by deleting
  // it rather than by hunting for stragglers (FR-132).
  const API_PREFIX = 'file-janitor';

  function apiBase(id) {
    return '/api/workspaces/' + encodeURIComponent(id) + '/' + API_PREFIX;
  }

  // Anything captured for one press is dropped whenever the review it was captured
  // for may have changed (a saved edit, a departure to protection, closing the
  // console): the Trash tick is cleared, a late press answer is fenced out, and the
  // retry key is forgotten. The next press starts from the plan on screen.
  function discardProtectionApproval() {
    approvalGeneration++;
    trashAcknowledgedFor = 0;
    pendingPress = null;
    const acknowledgement = document.getElementById('fileJanitorTrashAck');
    if (acknowledgement) acknowledgement.checked = false;
  }

  async function loadProtection() {
    const scope = requestScope();
    const sequence = ++protectionRequest;
    if (!scope.id || disposed || !window.FileJanitorProtection) return;
    try {
      const response = await fetch(apiBase(scope.id) + '/protection');
      if (!response.ok) throw new Error('unavailable');
      const fact = await response.json();
      if (!scopeCurrent(scope) || sequence !== protectionRequest) return;
      protectionFact =
        fact.workspace_id === scope.id &&
        (!fact.root_generation || fact.root_generation === lastStatus?.settings?.root_id)
          ? fact
          : null;
    } catch (_) {
      if (scopeCurrent(scope) && sequence === protectionRequest) protectionFact = null;
    }
    if (scopeCurrent(scope)) renderBatch();
  }

  // The backup strip (R53 to R55): one sentence and two buttons, directly above the
  // File button. It is drawn only when Ori has protection information for this
  // folder that does not report it covered, and the person has not said "Not now"
  // for it. Otherwise the Review tab says nothing about backups; Check protection
  // stays on the Settings tab.
  function protectionStrip() {
    const trips = window.FileJanitorProtection;
    const fact = protectionFact;
    if (!trips || !fact?.destination || !fact?.binding_id) return null;
    const sentence = trips.stripSentence?.(fact) || '';
    if (!sentence || trips.isDismissed(fact.binding_id)) return null;
    const section = el('section', 'fj-protection');
    section.setAttribute('aria-label', 'Optional folder protection');
    section.appendChild(el('p', 'fj-protection-copy', sentence));
    const actions = el('div', 'fj-actions fj-protection-actions');
    const check = button(
      'Check protection',
      'fj-btn fj-btn-secondary',
      () => void checkProtection()
    );
    check.id = 'fileJanitorCheckProtection';
    check.disabled =
      Boolean(protectionReturnRetry) || departingForProtection || busy || !batchActionsAvailable();
    actions.appendChild(check);
    actions.appendChild(
      button('Not now', 'fj-btn fj-btn-secondary', () => {
        const durable = trips.dismiss(fact.binding_id);
        // Nothing about backups stays on the Review tab. The one thing worth saying is
        // that the choice could not be kept past this page.
        reviewStatusMessage = durable
          ? ''
          : 'Dismissed for this page only: browser storage is unavailable. Filing is still available.';
        renderBatch();
        focusReviewStart();
      })
    );
    section.appendChild(actions);
    return section;
  }

  // Check protection on the Settings tab, always there once Ori knows where to send
  // the person (R54), with the longer account of what Ori has seen.
  function protectionSettings() {
    const trips = window.FileJanitorProtection;
    const fact = protectionFact;
    if (!trips || !fact?.destination || !fact?.binding_id) return null;
    const section = el('div', 'fj-setting fj-setting-protection');
    section.appendChild(el('h4', 'fj-setting-heading', 'Protection'));
    section.appendChild(el('p', 'fj-setting-help', trips.sentence(fact)));
    const check = button(
      'Check protection',
      'fj-btn fj-btn-secondary',
      () => void checkProtection()
    );
    check.id = 'fileJanitorCheckProtectionSettings';
    // It sends the person away and brings them back to a review, so it needs one.
    check.disabled =
      !lastBatch ||
      Boolean(protectionReturnRetry) ||
      departingForProtection ||
      busy ||
      !batchActionsAvailable();
    section.appendChild(check);
    if (!lastBatch)
      section.appendChild(
        el(
          'p',
          'fj-setting-help',
          'Scan the folder first. Check protection returns you to that review.'
        )
      );
    return section;
  }

  // Focus for the start of the Review tab after the strip goes or a trip returns: the
  // picture, else the tab, never the top of the page.
  function focusReviewStart() {
    for (const id of [
      'fileJanitorPicture',
      'fileJanitorCheckProtection',
      'fileJanitorTab-review'
    ]) {
      const target = document.getElementById(id);
      if (target?.focus) {
        target.focus();
        return;
      }
    }
  }

  async function checkProtection() {
    const trips = window.FileJanitorProtection;
    if (!trips || !lastBatch || !protectionFact?.destination || busy || departingForProtection)
      return;
    const scope = requestScope();
    const batchID = lastBatch.id;
    departingForProtection = true;
    updateSelectionSummary();
    try {
      while (pendingDecisionWrites.size) await Promise.all([...pendingDecisionWrites]);
      if (draftEnabled && !draftChoicesResolved())
        throw new Error('Save or reload the current review choices before checking protection.');
      if (failedDecisionIDs.size)
        throw new Error(
          'A category change could not be saved. Retry that change before checking protection; review stays here.'
        );
      if (!scopeCurrent(scope) || lastBatch?.id !== batchID)
        throw new Error('The folder or review changed. Review the current files before leaving.');
      await loadProtection();
      if (!protectionFact?.root_generation || !protectionFact?.destination)
        throw new Error('Protection is unavailable for this folder. Review stays here.');
      const trip = trips.begin({
        workspaceId: scope.id,
        rootGeneration: protectionFact.root_generation,
        bindingId: protectionFact.binding_id,
        batchId: batchID,
        moves: [...selected],
        trash: [...trashMarked],
        filter,
        page: pageOffset
      });
      const target = protectionFact.destination;
      // Storage failure for cross-page trips is detected before hiding review.
      if (target.kind === 'workspace' && target.workspace_id !== scope.id) trips.persist();
      discardProtectionApproval();
      close();
      if (target.kind === 'chooser') {
        if (!window.OriProtectFolders?.open)
          throw new Error('The protection chooser is unavailable. Your choices are still here.');
        await window.OriProtectFolders.open({ returnNonce: trip.nonce });
      } else trips.openBackup(target);
    } catch (error) {
      open({ source: 'protection-return', tab: 'review' });
      showError(error.message || 'Could not open protection. Your review choices are still here.');
    } finally {
      departingForProtection = false;
      updateSelectionSummary();
      renderBatch();
    }
  }

  async function resumeProtectionTrip() {
    const trips = window.FileJanitorProtection;
    const trip = trips?.read();
    const nonce = new URLSearchParams(window.location.search || '').get('filing_return');
    if (!restoringProtection && trip?.workspaceId === wsId() && nonce === trip.nonce) {
      await restoreProtectionTrip(trip);
    } else if (!restoringProtection && trips && nonce && !trip && batchLoaded) {
      trips.scrub();
      open({ source: 'protection-return', tab: 'review' });
      showError(
        'This review return expired or is unavailable. Review the current files; no old approval was restored.'
      );
    }
  }

  async function restoreProtectionTrip(trip) {
    const trips = window.FileJanitorProtection;
    if (
      restoringProtection ||
      !trip ||
      !trips ||
      trips.read()?.nonce !== trip?.nonce ||
      trip.workspaceId !== wsId()
    )
      return;
    restoringProtection = true;
    protectionReturnRetry = null;
    departingForProtection = true;
    discardProtectionApproval();
    const scope = requestScope();
    let stale = false;
    try {
      const response = await fetch(apiBase(scope.id) + '/protection');
      if (!response.ok) {
        stale = true;
        throw new Error('Workspace access is no longer available. Old choices cannot be restored.');
      }
      const fact = await response.json();
      if (
        !scopeCurrent(scope) ||
        fact.workspace_id !== trip.workspaceId ||
        fact.binding_id !== trip.bindingId ||
        fact.root_generation !== trip.rootGeneration
      ) {
        stale = true;
        throw new Error(
          'The approved folder or its access changed. Old choices cannot be restored. Review the current folder.'
        );
      }
      if (draftEnabled) {
        // A return is navigation, not a replay of browser-held selections. The
        // canonical draft may have changed in another tab or partly completed.
        const batchResponse = await fetch(
          apiBase(scope.id) + '/batches/' + encodeURIComponent(trip.batchId) + '?limit=1'
        );
        if (!batchResponse.ok)
          throw new Error(
            'Could not reload the saved review. Retry returning; no choices were replayed.'
          );
        const saved = await batchResponse.json();
        if (!scopeCurrent(scope)) return;
        if (saved.batch?.id !== trip.batchId) {
          stale = true;
          throw new Error('The saved review is unavailable. No old choices were replayed.');
        }
        linkedBatchID = trip.batchId;
        filter = trip.filter;
        pageOffset = trip.page;
        failedDraftEdit = null;
        draftLoadState = 'idle';
        await loadBatch();
        if (!scopeCurrent(scope)) return;
        if (batchLoadState !== 'loaded' || draftLoadState !== 'saved')
          throw new Error(
            'Could not reconcile saved review choices. Retry returning; nothing was filed.'
          );
        const finalResponse = await fetch(apiBase(scope.id) + '/protection');
        const finalFact = finalResponse.ok ? await finalResponse.json() : null;
        if (!scopeCurrent(scope)) return;
        if (
          finalFact?.workspace_id !== trip.workspaceId ||
          finalFact?.binding_id !== trip.bindingId ||
          finalFact?.root_generation !== trip.rootGeneration
        ) {
          stale = true;
          throw new Error('Folder access changed while returning. No old choices were replayed.');
        }
        if (!trips.consume(trip.nonce))
          throw new Error('Could not consume this return safely. Retry returning.');
        protectionFact = finalFact;
        reviewStatusMessage =
          'Your saved choices were brought up to date for this scan, including changes made elsewhere. No old selections or approval were replayed. Look at the picture again, then press File; Trash needs a new tick.';
        open({ source: 'protection-return', tab: 'review' });
        return;
      }
      const latestResponse = await fetch(apiBase(scope.id) + '/batches/latest?limit=1');
      if (!latestResponse.ok)
        throw new Error(
          'Could not reload review. Return again to retry; choices have not been discarded.'
        );
      const latest = await latestResponse.json();
      if (latest.batch?.id !== trip.batchId) {
        stale = true;
        throw new Error('This review has changed or finished. Old choices cannot be restored.');
      }
      const candidates = new Map();
      let offset = 0;
      let total = null;
      do {
        const pageResponse = await fetch(
          apiBase(scope.id) +
            '/batches/' +
            encodeURIComponent(trip.batchId) +
            '?limit=200&offset=' +
            offset
        );
        if (!pageResponse.ok)
          throw new Error(
            'Could not validate every selected file. Return again to retry; choices are retained.'
          );
        const page = await pageResponse.json();
        if (
          page.batch?.id !== trip.batchId ||
          !Array.isArray(page.candidates) ||
          !Number.isSafeInteger(page.total) ||
          page.total < 0 ||
          page.total > 100000 ||
          (total !== null && total !== page.total)
        )
          throw new Error('The review changed while reloading. Return again to retry.');
        total = page.total;
        for (const candidate of page.candidates) candidates.set(candidate.id, candidate);
        offset += page.candidates.length;
        if (!page.candidates.length && offset < total)
          throw new Error('Not every file could be validated. Return again to retry.');
      } while (offset < total);
      // Revalidate the binding after all pages, not just before a slow read.
      const finalResponse = await fetch(apiBase(scope.id) + '/protection');
      const finalFact = finalResponse.ok ? await finalResponse.json() : null;
      if (
        !scopeCurrent(scope) ||
        finalFact?.binding_id !== trip.bindingId ||
        finalFact?.root_generation !== trip.rootGeneration
      ) {
        stale = true;
        throw new Error('Folder access changed while returning. Old choices cannot be restored.');
      }
      const finalBatchResponse = await fetch(apiBase(scope.id) + '/batches/latest?limit=1');
      if (!finalBatchResponse.ok)
        throw new Error('Could not check this review again. Return again to retry.');
      const finalBatch = await finalBatchResponse.json();
      if (!scopeCurrent(scope) || finalBatch.batch?.id !== trip.batchId) {
        stale = true;
        throw new Error('This review changed while returning. Old choices cannot be restored.');
      }
      if (!trips.consume(trip.nonce))
        throw new Error(
          'Could not consume this return safely. Your choices remain available to retry.'
        );
      protectionCandidates = candidates;
      const eligible = id => ['pending', 'approved'].includes(candidates.get(id)?.state);
      selected = new Set(
        trip.moves.filter(id => eligible(id) && !unresolvedNeedsReview(candidates.get(id)))
      );
      trashMarked = new Set(trip.trash.filter(eligible));
      const removed = trip.moves.length + trip.trash.length - selected.size - trashMarked.size;
      protectionFact = finalFact;
      filter = trip.filter;
      pageOffset = trip.page;
      linkedBatchID = trip.batchId;
      // Keep the batch identity while loadBatch reloads current canonical
      // categories. The snapshot contains no category decisions to replay.
      lastBatch = latest.batch;
      await loadBatch();
      reviewStatusMessage =
        (removed
          ? removed === 1
            ? '1 file you chose has changed or been filed, so it was taken out. '
            : removed + ' files you chose have changed or been filed, so they were taken out. '
          : 'Your valid review choices were kept. ') +
        'Look at the picture again, then press File.';
      open({ source: 'protection-return', tab: 'review' });
      focusReviewStart();
    } catch (error) {
      if (!scopeCurrent(scope)) return;
      if (stale) {
        trips.consume(trip.nonce);
        trips.scrub();
        selected.clear();
        trashMarked.clear();
        protectionCandidates.clear();
        linkedBatchID = '';
        await loadBatch();
      } else {
        protectionReturnRetry = trip;
      }
      open({ source: 'protection-return', tab: 'review' });
      showError(error.message || 'The review could not be restored. Nothing was filed.');
    } finally {
      restoringProtection = false;
      departingForProtection = false;
      renderBatch();
      focusReviewStart();
    }
  }

  function mount() {
    return document.getElementById(MOUNT_ID);
  }

  // Workspace Command owns which top-level workspace view is active and
  // publishes it outside the subtree it repeatedly rebuilds. Missing state is
  // intentionally Details: if Command fails to initialize, the compact summary
  // remains a useful setup/repair fallback rather than disappearing entirely.
  function workspaceViewMode() {
    if (typeof document === 'undefined') return 'details';
    const mode = String(document.body?.dataset?.workspaceViewMode || '').toLowerCase();
    return WORKSPACE_VIEW_MODES.has(mode) ? mode : 'details';
  }

  // This controller is the sole writer of the summary mount's hidden state.
  // Installed/applicable decides whether the summary exists; Command view mode
  // decides whether that existing summary is presented. Keeping those facts
  // separate prevents a late capability refresh from resurrecting the card in
  // Map, Tickets, or Dashboard.
  function syncSummaryVisibility(status = lastStatus) {
    if (disposed) return;
    const host = mount();
    if (!host) return;
    const settings = status?.settings || {};
    const neverSetUp =
      !isConfigured(status) &&
      (!settings.setup_completed_at || settings.setup_completed_at.startsWith('0001-')) &&
      (!settings.access_revoked_at || settings.access_revoked_at.startsWith('0001-')) &&
      status?.readiness?.state !== 'needs_attention';
    const nextActionAsks =
      document
        .getElementById('workspaceNextActionRegion')
        ?.getAttribute('data-filing-setup-ask') === 'true';
    host.hidden =
      !status?.applies || workspaceViewMode() !== 'details' || (neverSetUp && nextActionAsks);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  // Filenames are untrusted input, and this is the last point before they reach
  // a screen or a screen reader. Control characters forge line breaks and
  // bidirectional overrides disguise an extension: "invoice<RLO>gpj.exe"
  // renders as "invoice exe.jpg". The server sends a rendered-safe
  // display_name for candidates (filejanitor.DisplayFileName), but history
  // and journal entries carry the on-disk name by necessity, so the same rule
  // is applied here rather than trusting the field to have been cleaned
  // upstream. textContent already prevents markup; this is about what the
  // characters *look* like once rendered.
  const BIDI_CONTROLS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
  // eslint-disable-next-line no-control-regex
  const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
  const MAX_DISPLAY_NAME = 180;

  function safeName(value, fallback) {
    const raw = typeof value === 'string' ? value : '';
    const cleaned = raw.replace(CONTROL_CHARS, '').replace(BIDI_CONTROLS, '').trim();
    if (!cleaned) return fallback || '(unreadable name)';
    return Array.from(cleaned).length > MAX_DISPLAY_NAME
      ? Array.from(cleaned).slice(0, MAX_DISPLAY_NAME).join('') + '\u2026'
      : cleaned;
  }

  // displayName prefers the name the server already rendered safe, and cleans
  // whatever it is given either way.
  function displayName(item) {
    if (!item) return '(unreadable name)';
    return safeName(item.display_name || item.name || item.source_name);
  }

  function button(label, className, onClick) {
    const b = el('button', className, label);
    b.setAttribute('type', 'button');
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function clear(node) {
    if (!node) return;
    node.textContent = '';
  }

  // ---------------------------------------------------------------- rendering

  const STATE_LABELS = {
    setup_required: 'Setup required',
    ready: 'Ready',
    needs_attention: 'Needs attention'
  };

  const COMPONENT_LABELS = {
    directory_access: 'Folder access',
    destination: 'Filing folder',
    mcp_binding: 'Workspace access',
    persistence: 'Saved state',
    watcher: 'Folder watching',
    scheduler: 'Daily catch-up'
  };

  // Non-color status tokens accompany every row so state is never conveyed by
  // color alone.
  const STATUS_MARKS = { ok: '✓', failed: '!', pending: '–' };

  function stateBadge(state) {
    const badge = el('span', 'fj-badge fj-badge-' + String(state || '').replace(/_/g, '-'));
    badge.textContent = STATE_LABELS[state] || 'Unknown';
    return badge;
  }

  // activityState answers the question the user is actually asking of a
  // workspace header: is this thing doing anything, and does it need me?
  //
  // Readiness alone cannot answer it — a workspace can be perfectly configured
  // and still have twelve files waiting, or be perfectly configured and paused.
  // The order below is the order of urgency: a problem first, then work waiting
  // for the user, then what Ori is doing on its own.
  function activityState(status) {
    const readiness = (status && status.readiness) || {};
    const settings = (status && status.settings) || {};
    if (readiness.state === 'setup_required' || status?.downloads_review === 'access') {
      return { id: 'setup_required', label: 'Setup required' };
    }
    if (readiness.state === 'needs_attention') {
      return { id: 'needs_attention', label: 'Needs attention' };
    }
    if (status?.privacy?.consent_required) {
      return { id: 'consent_required', label: 'Consent required' };
    }
    const pending = (lastBatch && lastBatch.summary && lastBatch.summary.proposed) || 0;
    if (pending > 0) {
      return { id: 'review_ready', label: 'Review ready' };
    }
    if (scanning) return { id: 'scanning', label: 'Scanning…' };
    if (manualScansOnly(settings)) {
      return { id: 'ready', label: 'Ready · Manual scans' };
    }
    if (settings.paused) {
      return { id: 'paused', label: 'Paused' };
    }
    return { id: 'watching', label: 'Watching' };
  }

  function manualScansOnly(settings = {}) {
    const decision = settings.setup_decision;
    return Boolean(
      decision?.mode === 'manual' &&
      decision.root_id &&
      decision.root_id === settings.root_id &&
      settings.paused &&
      (!settings.automation_approved_at || settings.automation_approved_at.startsWith('0001-'))
    );
  }

  function disclosureList(rootLabel, filingRootName, dailyTime) {
    const list = el('ul', 'fj-disclosure');
    const points = [
      'Ori lists the files directly inside ' +
        rootLabel +
        ' and reads their names, types, sizes, and dates.',
      'Files you approve are moved into ' +
        rootLabel +
        '/' +
        (filingRootName || 'Filed') +
        '/<category> — always inside the same folder.',
      'Files you mark for Trash go to your system Trash, where you can restore them. Ori never deletes anything permanently.',
      'Nothing moves without your approval. Ori proposes; you decide.',
      'A catch-up scan runs daily at ' + (dailyTime || '09:00') + ' your local time.',
      'Reading what is inside your files is off, and is a separate choice you can make later.'
    ];
    points.forEach(text => list.appendChild(el('li', 'fj-disclosure-item', text)));
    return list;
  }

  function renderSetupCard(host, status) {
    const suggestion = status.suggestion || {};
    if (suggestion.review_selected_folder) {
      renderExpansionFolderChoice(host, null, suggestion);
      return;
    }
    const settings = status.settings || {};
    const label =
      suggestion.label && suggestion.label !== 'Folder to tidy'
        ? suggestion.label
        : 'Folder to file';
    // Only a preset may pre-fill a path. A generic in-place install starts
    // empty rather than proposing ~/Downloads: pre-filling a real folder the
    // user never chose, next to a button that grants access to it, turns an
    // explicit approval into a default (FR-44, FR-50).
    const suggestedPath = suggestion.suggested_path || '';

    const card = el('section', 'fj-card');
    card.setAttribute('role', 'group');
    card.setAttribute('aria-labelledby', 'fileJanitorTitle');

    const head = el('div', 'fj-head');
    const heading = el('div', 'fj-heading');
    const title = el('h2', 'fj-title', 'Filing');
    title.id = 'fileJanitorTitle';
    heading.appendChild(title);
    heading.appendChild(
      el('p', 'fj-sub', 'Choose the folder to file. Nothing is scanned or moved until you do.')
    );
    heading.appendChild(
      el(
        'p',
        'fj-sub fj-sub-muted',
        'Best for an inbox-style folder whose loose files pile up — Downloads, Desktop, Scans, an upload drop. ' +
          'Ori looks only at the files sitting directly in it, and never reorganizes folders inside it.'
      )
    );
    head.appendChild(heading);
    head.appendChild(stateBadge('setup_required'));
    card.appendChild(head);

    const field = el('div', 'fj-field');
    const inputId = 'fileJanitorPath';
    const inputLabel = el('label', 'fj-label', label);
    inputLabel.setAttribute('for', inputId);
    const input = el('input', 'fj-input');
    input.id = inputId;
    input.setAttribute('type', 'text');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('aria-describedby', 'fileJanitorDisclosure');
    input.setAttribute('placeholder', 'Choose a folder, or type its path');
    input.value = suggestedPath;
    const row = el('div', 'fj-field-row');
    row.appendChild(input);
    row.appendChild(button('Browse…', 'fj-btn fj-btn-secondary', browse));
    field.appendChild(inputLabel);
    field.appendChild(row);
    card.appendChild(field);

    const disclosure = el('div', 'fj-disclosure-wrap');
    disclosure.id = 'fileJanitorDisclosure';
    if (suggestion.access_disclosure) {
      disclosure.appendChild(el('p', 'fj-disclosure-lead', suggestion.access_disclosure));
    }
    disclosure.appendChild(
      disclosureList(
        'the folder you choose',
        suggestion.filing_root_name || settings.filing_root_name,
        suggestion.daily_scan_local_time || settings.daily_scan_local_time
      )
    );
    card.appendChild(disclosure);

    const actions = el('div', 'fj-actions');
    const confirm = button('Use this folder', 'fj-btn fj-btn-primary', () => {
      const chosen = document.getElementById(inputId);
      void confirmSetup(chosen ? chosen.value : '');
    });
    confirm.id = 'fileJanitorConfirm';
    // The grant needs a folder AND this explicit press. Browsing or typing a
    // path selects nothing on its own (FR-50), and with no pre-filled path
    // there is nothing to approve until the user supplies one.
    const syncConfirmEnabled = () => {
      confirm.disabled = String(input.value || '').trim() === '';
    };
    syncConfirmEnabled();
    input.addEventListener('input', syncConfirmEnabled);
    // The folder picker writes input.value directly, which fires no input
    // event, so browse() re-syncs through this rather than leaving the button
    // disabled after a successful pick.
    syncSetupConfirmEnabled = syncConfirmEnabled;
    actions.appendChild(confirm);
    card.appendChild(actions);

    card.appendChild(errorRegion());
    host.appendChild(card);
  }

  // -------------------------------------------------------------- formatting

  function formatSize(bytes) {
    const size = Number(bytes) || 0;
    if (size < 1024) return size + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = size / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    return (value < 10 ? value.toFixed(1) : Math.round(value)) + ' ' + units[unit];
  }

  function formatCount(value) {
    return Math.max(0, Number(value) || 0).toLocaleString();
  }

  function formatWhen(iso) {
    if (!iso) return '';
    const when = new Date(iso);
    if (isNaN(when.getTime())) return '';
    const elapsed = Date.now() - when.getTime();
    const minute = 60000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (elapsed < minute) return 'just now';
    if (elapsed < hour) return Math.round(elapsed / minute) + ' min ago';
    if (elapsed < day) return Math.round(elapsed / hour) + ' h ago';
    if (elapsed < 7 * day) return Math.round(elapsed / day) + ' d ago';
    return when.toLocaleDateString();
  }

  const SOURCE_LABELS = {
    manual: 'Scan now',
    test: 'Test scan',
    watcher: 'Folder activity',
    daily: 'Daily catch-up'
  };

  const STATE_ROW_LABELS = {
    pending: 'Pending',
    approved: 'Approved',
    applying: 'Applying…',
    applied: 'Filed',
    stale: 'Changed — needs a rescan',
    failed: 'Failed',
    skipped: 'Skipped'
  };

  // --------------------------------------------------------------- review UI

  // batchSummaryLine states what the scan produced, in words rather than only
  // colours or counts in isolation (FR-60).
  function batchSummaryLine(batch) {
    const summary = (batch && batch.summary) || {};
    const parts = [];
    parts.push((summary.proposed || 0) + ' proposed');
    if (summary.needs_review) parts.push(summary.needs_review + ' needing review');
    if (summary.skipped) parts.push(summary.skipped + ' skipped');
    if (summary.stale) parts.push(summary.stale + ' changed since the scan');
    if (summary.ineligible) parts.push(summary.ineligible + ' not eligible');
    const source = SOURCE_LABELS[batch && batch.source] || 'Scan';
    const when = formatWhen(batch && (batch.completed_at || batch.started_at));
    return parts.join(' · ') + ' — ' + source + (when ? ', ' + when : '');
  }

  function batchProgress(batch) {
    const summary = batch?.summary || {};
    const progress = el('section', 'fj-batch-progress');
    progress.setAttribute('aria-label', 'Whole scan progress');
    const stateLabels = {
      pending: 'Review in progress',
      partially_applied: 'Partially completed',
      resolved:
        summary.failed || summary.stale ? 'Review complete with problems' : 'Review complete'
    };
    progress.appendChild(
      el('p', 'fj-batch-progress-title', stateLabels[batch?.state] || 'Scan status')
    );
    progress.appendChild(
      el(
        'p',
        'fj-batch-progress-main',
        formatCount(summary.proposed) + ' remaining of ' + formatCount(summary.total) + ' files'
      )
    );

    const counts = el('dl', 'fj-batch-progress-counts');
    const add = (value, label, className = '') => {
      const item = el('div', 'fj-batch-progress-count' + (className ? ' ' + className : ''));
      item.appendChild(el('dt', 'fj-batch-progress-number', formatCount(value)));
      item.appendChild(el('dd', 'fj-batch-progress-label', label));
      counts.appendChild(item);
    };
    add(summary.needs_review, 'need review within remaining', 'is-attention');
    add(summary.applied, 'completed');
    add(summary.skipped, 'skipped');
    add((summary.failed || 0) + (summary.stale || 0), 'problems', 'is-problem');
    add(summary.ineligible, 'observed but not eligible');
    progress.appendChild(counts);
    return progress;
  }

  function batchActionsAvailable() {
    return !departingForProtection && batchLoadState !== 'loading' && batchLoadState !== 'error';
  }

  function draftChoicesResolved() {
    return (
      !draftEnabled ||
      (draftLoadState === 'saved' &&
        !failedDraftEdit &&
        reviewDraft?.batch_id === lastBatch?.id &&
        ['saved', 'empty', 'default'].includes(reviewDraft.state) &&
        pendingDecisionWrites.size === 0 &&
        (reviewView !== 'groups' || pictureMatchesDraft()))
    );
  }

  // The picture and the saved choices are two reads. Edits quote the saved
  // choices' revisions, so the picture is only actionable while both name the same
  // saved review; a change made in another window between the reads shows up here
  // as a mismatch and the screen reloads instead of acting on a stale picture.
  function pictureMatchesDraft() {
    return Boolean(
      picture &&
      pictureLoadState === 'loaded' &&
      picture.batch_id === lastBatch?.id &&
      reviewDraft?.batch_id === lastBatch?.id &&
      picture.draft_revision === reviewDraft.revision &&
      picture.revision === reviewDraft.group_revision
    );
  }

  function reviewEditsAvailable() {
    return batchActionsAvailable() && !busy && draftChoicesResolved();
  }

  // ------------------------------------------------------------ the plan check
  //
  // The plan is what filing would do right now: the final name of each file (so a
  // clash can be tagged "renamed"), the totals the button states, and a digest a
  // press quotes. It is a read: it issues no approval, creates no folder and
  // writes nothing. It follows the saved choices (so it is asked for after every
  // saved change, debounced) and only counts while it names the choices on screen.

  function planMatchesDraft() {
    return Boolean(
      plan &&
      planLoadState === 'loaded' &&
      plan.batch_id === lastBatch?.id &&
      reviewDraft?.batch_id === lastBatch?.id &&
      plan.revision === reviewDraft.revision &&
      plan.group_revision === reviewDraft.group_revision
    );
  }

  function currentReviewPlan() {
    return batchActionsAvailable() && draftChoicesResolved() && planMatchesDraft() ? plan : null;
  }

  function resetPlan() {
    planRequest++;
    clearTimeout(planTimer);
    planTimer = 0;
    plan = null;
    planLoadState = 'idle';
    planItems = Object.create(null);
    planAskedKey = '';
    changedMarks = new Set();
    lookedNames = null;
    pressNotice = '';
    trashAcknowledgedFor = 0;
    pendingPress = null;
  }

  // The files the picture is showing by name, so the plan can say which of them
  // will be renamed. At most 200, whichever five a card lists.
  function planFileIDs() {
    const ids = [];
    if (reviewView === 'groups' && picture?.batch_id === lastBatch?.id) {
      for (const folder of picture.folders) for (const file of folder.files) ids.push(file.id);
      if (fromMapDepot())
        for (const card of picture.leaving || [])
          for (const file of card.files || []) ids.push(file.id);
      if (pictureMore?.section === 'filed' && pictureMore.state === 'loaded')
        for (const file of pictureMore.files) ids.push(file.id);
    }
    return [...new Set(ids)].slice(0, 200);
  }

  function validPlan(value, batchID) {
    const count = number => Number.isSafeInteger(number) && number >= 0;
    return Boolean(
      value &&
      value.batch_id === batchID &&
      typeof value.revision === 'string' &&
      value.revision.length === 64 &&
      typeof value.group_revision === 'string' &&
      value.group_revision.length === 64 &&
      (value.over_limit === true
        ? value.plan_digest === ''
        : value.over_limit === false && /^[0-9a-f]{64}$/.test(value.plan_digest)) &&
      count(value.move_count) &&
      count(value.trash_count) &&
      count(value.total) &&
      (value.send_count === undefined || count(value.send_count)) &&
      value.total === value.move_count + (value.send_count || 0) + value.trash_count &&
      (value.sends === undefined || (Array.isArray(value.sends) && value.sends.length <= 8)) &&
      value.changed &&
      count(value.changed.total) &&
      Array.isArray(value.changed.items) &&
      value.changed.items.length <= 50 &&
      (value.items === undefined || (Array.isArray(value.items) && value.items.length <= 200))
    );
  }

  function schedulePlan(delay = 120) {
    clearTimeout(planTimer);
    planTimer = setTimeout(() => void loadReviewPlan(), delay);
  }

  async function loadReviewPlan() {
    const scope = requestScope();
    const batchID = lastBatch?.id;
    // Nothing draws a plan while the console is closed, and opening it asks again.
    if (!consoleOpen || !scope.id || !batchID || !reviewDraft || draftLoadState !== 'saved') return;
    const sequence = ++planRequest;
    const revision = reviewDraft.revision;
    const groupRevision = reviewDraft.group_revision;
    const current = () =>
      scopeCurrent(scope) &&
      sequence === planRequest &&
      lastBatch?.id === batchID &&
      reviewDraft?.revision === revision &&
      reviewDraft?.group_revision === groupRevision;
    const focusID = document.activeElement?.id;
    const visit = consoleVisit;
    planLoadState = 'loading';
    renderBatch();
    const ids = planFileIDs();
    planAskedKey = ids.join(',');
    try {
      const response = await fetch(
        apiBase(scope.id) +
          '/batches/' +
          encodeURIComponent(batchID) +
          '/plan?revision=' +
          encodeURIComponent(revision) +
          '&group_revision=' +
          encodeURIComponent(groupRevision) +
          (ids.length ? '&ids=' + ids.map(encodeURIComponent).join(',') : '')
      );
      const body = await response.json().catch(() => ({}));
      // An answer that arrives after a newer question, or after the saved choices
      // moved on, is dropped: only the latest plan for the choices on screen counts.
      if (!current()) return;
      if (
        !response.ok ||
        !validPlan(body.plan, batchID) ||
        body.plan.revision !== revision ||
        body.plan.group_revision !== groupRevision
      )
        throw new Error('plan unavailable');
      // A fresh plan may change with the same choices (for example a new clash).
      // An acknowledgement never transfers to a different digest.
      if (body.plan.plan_digest !== plan?.plan_digest) trashAcknowledgedFor = 0;
      plan = body.plan;
      planLoadState = 'loaded';
      planItems = Object.create(null);
      for (const item of plan.items || []) planItems[item.candidate_id] = item;
      if (lookedNames) {
        // R36: a file whose final name is not the one the person looked at.
        for (const item of plan.items || [])
          if (
            lookedNames.has(item.candidate_id) &&
            lookedNames.get(item.candidate_id) !== item.final_name
          )
            changedMarks.add(item.candidate_id);
        lookedNames = null;
      }
    } catch (_) {
      if (!current()) return;
      plan = null;
      planLoadState = 'error';
      trashAcknowledgedFor = 0;
    }
    if (!current()) return;
    renderBatch();
    // Rechecking temporarily removes the jump links and disables File. Put the
    // keyboard back only when that recheck displaced it, not if the user moved.
    if (
      visit === consoleVisit &&
      document.activeElement === document.body &&
      /^fileJanitor(?:Approve|JumpFiled|JumpLoose|JumpTrash)$/.test(focusID || '')
    )
      document.getElementById(focusID)?.focus?.();
  }

  function categoryPicker(candidate) {
    const editBinding = reviewEditBinding();
    const select = document.createElement('select');
    select.className = 'fj-category';
    select.id = 'fileJanitorCategory-' + candidateDOMToken(candidate.id);
    select.disabled = !reviewEditsAvailable();
    select.setAttribute('aria-label', 'Category for ' + displayName(candidate));
    const chosen = candidate.decision_category || candidate.category || '';
    const options = categories.length
      ? categories
      : [{ id: chosen, label: chosen }].filter(option => option.id);
    options.forEach(option => {
      const node = document.createElement('option');
      node.value = option.id;
      node.textContent = option.label || option.id;
      if (option.id === chosen) node.selected = true;
      select.appendChild(node);
    });
    // A category change is a decision, so it is recorded immediately rather
    // than held in the page: a reload must not lose the user's work (FR-74).
    select.addEventListener('change', () => {
      if (draftEnabled) {
        void submitReviewEdit(
          'set_category',
          { candidate_ids: [candidate.id], category: select.value },
          null,
          editBinding
        );
      } else {
        void submitDecisions([
          { candidate_id: candidate.id, decision: 'move', category: select.value }
        ]);
      }
    });
    return select;
  }

  function candidateDOMToken(value) {
    return Array.from(String(value || 'unknown'))
      .map(character => character.codePointAt(0).toString(16))
      .join('-');
  }

  function fileDetails(candidate) {
    const token = candidateDOMToken(candidate.id);
    const controlID = 'fileJanitorFileDetailsToggle-' + token;
    const panelID = 'fileJanitorFileDetails-' + token;
    const expanded = expandedCandidates.has(candidate.id);
    const wrap = el('div', 'fj-file-disclosure');
    const control = button(
      expanded ? 'Hide details' : 'File details',
      'fj-file-details-toggle',
      () => {
        const next = !expandedCandidates.has(candidate.id);
        if (next) expandedCandidates.add(candidate.id);
        else expandedCandidates.delete(candidate.id);
        control.textContent = next ? 'Hide details' : 'File details';
        control.setAttribute('aria-expanded', next ? 'true' : 'false');
        control.setAttribute(
          'aria-label',
          (next ? 'Hide' : 'Show') + ' file details for ' + displayName(candidate)
        );
        details.hidden = !next;
        if (next) details.scrollIntoView?.({ block: 'nearest' });
      }
    );
    control.id = controlID;
    control.setAttribute('data-fj-file-details', candidate.id);
    control.setAttribute('aria-controls', panelID);
    control.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    control.setAttribute(
      'aria-label',
      (expanded ? 'Hide' : 'Show') + ' file details for ' + displayName(candidate)
    );
    wrap.appendChild(control);

    const details = el('dl', 'fj-file-details');
    details.id = panelID;
    details.hidden = !expanded;
    [
      ['Type', candidate.extension || candidate.mime_type || 'Unknown'],
      ['Size', formatSize(candidate.size)],
      ['Modified', formatWhen(candidate.modified_at) || 'Unknown'],
      [
        'Classification',
        {
          metadata: 'Saved metadata classification',
          model: 'Saved model classification',
          content: 'Saved opted-in content classification',
          fallback: 'Unresolved fallback'
        }[candidate.classifier] || 'Provenance not recorded'
      ]
    ].forEach(([label, value]) => {
      const item = el('div', 'fj-file-detail');
      item.appendChild(el('dt', 'fj-file-detail-label', label));
      item.appendChild(el('dd', 'fj-file-detail-value', value));
      details.appendChild(item);
    });
    wrap.appendChild(details);
    return wrap;
  }

  function candidateRow(candidate, inspect) {
    const editBinding = reviewEditBinding();
    const token = candidateDOMToken(candidate.id);
    const row = el(
      'tr',
      'fj-row-item fj-row-state-' +
        (candidate.state || 'pending') +
        (candidate.needs_review ? ' is-needs-review' : '')
    );
    row.setAttribute('role', 'row');
    row.setAttribute('data-candidate-id', candidate.id);
    // A deep link naming this candidate marks it, so the row a notification
    // was about is findable in a batch of hundreds. The id is registered so
    // focusRequestedItem can reach it without a selector engine.
    if (consoleItem && candidate.id === consoleItem) {
      row.className += ' is-linked';
      row.id = 'fileJanitorLinkedRow';
      row.setAttribute('tabindex', '-1');
    }

    const selectCell = el('td', 'fj-cell fj-cell-select');
    selectCell.setAttribute('role', 'cell');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'fj-select';
    checkbox.id = 'fileJanitorSelect-' + token;
    checkbox.checked = selected.has(candidate.id);
    checkbox.setAttribute('aria-label', 'Select ' + displayName(candidate));
    checkbox.disabled = candidate.state !== 'pending' && candidate.state !== 'approved';
    checkbox.disabled =
      checkbox.disabled || trashMarked.has(candidate.id) || !reviewEditsAvailable();
    // A row Ori could not place confidently cannot be filed until the user
    // says where it goes. Leaving it selectable meant "Needs review" was
    // decoration: the row rode along in a bulk approval and was filed using
    // the very guess that was flagged as untrustworthy (FR-63, FR-64).
    if (unresolvedNeedsReview(candidate)) {
      checkbox.disabled = true;
      checkbox.setAttribute(
        'title',
        'Choose a category for this file first — Ori was not confident enough to guess.'
      );
    }
    checkbox.addEventListener('change', () => {
      if (draftEnabled) {
        const selecting = checkbox.checked;
        checkbox.checked = selected.has(candidate.id);
        void submitReviewEdit(
          selecting ? 'select_files' : 'exclude_files',
          { candidate_ids: [candidate.id] },
          null,
          editBinding
        );
        return;
      }
      if (checkbox.checked) selected.add(candidate.id);
      else selected.delete(candidate.id);
      updateSelectionSummary();
    });
    selectCell.appendChild(checkbox);
    row.appendChild(selectCell);

    const nameCell = el('td', 'fj-cell fj-cell-name');
    nameCell.setAttribute('role', 'cell');
    nameCell.appendChild(el('span', 'fj-name', displayName(candidate)));
    if (candidate.needs_review) {
      const flag = el('span', 'fj-flag', 'Needs review');
      flag.setAttribute('title', 'Ori could not place this confidently');
      nameCell.appendChild(flag);
    }
    nameCell.appendChild(fileDetails(candidate));
    row.appendChild(nameCell);

    const categoryCell = el('td', 'fj-cell fj-cell-category fj-cell-destination');
    categoryCell.setAttribute('role', 'cell');
    categoryCell.appendChild(el('span', 'fj-cell-mobile-label', 'Destination'));
    if (candidate.state === 'pending' || candidate.state === 'approved') {
      categoryCell.appendChild(categoryPicker(candidate));
    } else {
      categoryCell.appendChild(
        el('span', 'fj-category-static', candidate.decision_category || candidate.category || '—')
      );
    }
    categoryCell.appendChild(el('span', 'fj-destination', candidate.destination || ''));
    row.appendChild(categoryCell);

    const reasonCell = el('td', 'fj-cell fj-cell-reason fj-cell-why-status');
    reasonCell.setAttribute('role', 'cell');
    reasonCell.appendChild(el('span', 'fj-cell-mobile-label', 'Why / Status'));
    reasonCell.appendChild(el('span', 'fj-reason', candidate.reason || 'No rationale available.'));
    const cautionLabels = {
      sensitive: 'Sensitive-looking name',
      versions: 'Possible copy/version',
      audio: 'Audio or related material',
      unresolved: 'Category needs review',
      unmatched: 'No folder matched'
    };
    const cautions = (candidate.cautions || []).map(code => cautionLabels[code]).filter(Boolean);
    if (cautions.length)
      reasonCell.appendChild(el('span', 'fj-state-reason', cautions.join(' · ')));
    if (candidate.confidence) {
      const confidence = el(
        'span',
        'fj-confidence fj-confidence-' + candidate.confidence,
        candidate.confidence + ' confidence'
      );
      reasonCell.appendChild(confidence);
    }
    reasonCell.appendChild(
      el(
        'span',
        'fj-state',
        (draftEnabled && candidate.state === 'skipped'
          ? 'Kept in this scan'
          : STATE_ROW_LABELS[candidate.state]) ||
          candidate.state ||
          'Unknown'
      )
    );
    if (candidate.state_reason) {
      reasonCell.appendChild(el('span', 'fj-state-reason', candidate.state_reason));
    }
    row.appendChild(reasonCell);

    const actionCell = el('td', 'fj-cell fj-cell-actions');
    actionCell.setAttribute('role', 'cell');
    actionCell.appendChild(el('span', 'fj-cell-mobile-label', 'Actions'));
    if (inspect && candidate.can_inspect === true) {
      const controls = window.FileJanitorPicture?.renderInspectionControls(
        document,
        { id: candidate.id, name: displayName(candidate), viewer: candidate.viewer },
        inspect,
        'fileJanitorInspect-' + token
      );
      for (const control of controls || []) actionCell.appendChild(control);
    }
    if (candidate.state === 'pending' || candidate.state === 'approved') {
      // Trash is a per-file choice with its own toggle. It is never part of the
      // move selection, so a bulk selection cannot become a removal (FR-66).
      const marked = trashMarked.has(candidate.id);
      const trashToggle = button(
        marked ? 'Trash ✓' : 'Trash',
        'fj-btn fj-btn-quiet' + (marked ? ' fj-btn-destructive' : ''),
        () => {
          if (draftEnabled) {
            void submitReviewEdit(
              trashMarked.has(candidate.id) ? 'unmark_trash' : 'mark_trash',
              { candidate_ids: [candidate.id] },
              null,
              editBinding
            );
            return;
          }
          if (trashMarked.has(candidate.id)) trashMarked.delete(candidate.id);
          else {
            trashMarked.add(candidate.id);
            // Marking for Trash takes the file out of the move selection:
            // one file, one decision.
            selected.delete(candidate.id);
          }
          renderBatch();
        }
      );
      trashToggle.id = 'fileJanitorTrash-' + token;
      trashToggle.disabled = !reviewEditsAvailable();
      trashToggle.setAttribute('aria-pressed', marked ? 'true' : 'false');
      trashToggle.setAttribute(
        'aria-label',
        (marked ? 'Unmark' : 'Mark') + ' ' + displayName(candidate) + ' for Trash'
      );
      actionCell.appendChild(trashToggle);
      const skip = button(draftEnabled ? 'Keep here' : 'Skip', 'fj-btn fj-btn-quiet', () => {
        if (draftEnabled)
          void submitReviewEdit('keep_files', { candidate_ids: [candidate.id] }, null, editBinding);
        else void submitDecisions([{ candidate_id: candidate.id, decision: 'skip' }]);
      });
      skip.id = 'fileJanitorSkip-' + token;
      skip.disabled = !reviewEditsAvailable();
      actionCell.appendChild(skip);
    } else if (candidate.state === 'failed' && draftEnabled) {
      const retry = button(
        'Review retry',
        'fj-btn fj-btn-secondary',
        reviewEditCallback('retry_files', { candidate_ids: [candidate.id] })
      );
      retry.disabled = !reviewEditsAvailable();
      retry.setAttribute('aria-label', 'Review retry for ' + displayName(candidate));
      actionCell.appendChild(retry);
      actionCell.appendChild(
        el(
          'span',
          'fj-muted',
          'Revalidates this file for a new unselected review. Nothing runs again automatically.'
        )
      );
    } else if (candidate.state === 'skipped') {
      if (draftEnabled && candidate.skip_remembered === true) {
        const reconsider = button(
          'Review again',
          'fj-btn fj-btn-secondary',
          reviewEditCallback('reconsider_files', { candidate_ids: [candidate.id] })
        );
        reconsider.disabled = !reviewEditsAvailable();
        reconsider.setAttribute('aria-label', 'Review ' + displayName(candidate) + ' again');
        actionCell.appendChild(reconsider);
      } else
        actionCell.appendChild(
          el(
            'span',
            'fj-muted',
            draftEnabled
              ? 'No active skip. Choose Scan now to look again; this old file stays inactive.'
              : 'Dismissed'
          )
        );
    }
    row.appendChild(actionCell);

    return row;
  }

  // The page the server returned, already filtered. Filtering here as well
  // would make the row count disagree with the counts beside the filters.
  function visibleCandidates() {
    return lastCandidates;
  }

  // unresolvedNeedsReview reports a low-confidence row the user has not yet
  // ruled on. Skipping or marking for Trash also resolves it; those are handled
  // by the state and trash checks beside this one.
  function unresolvedNeedsReview(candidate) {
    return Boolean(
      candidate &&
      candidate.needs_review &&
      (!candidate.decision_category || candidate.decision_from_group)
    );
  }

  // dropIneligibleSelections removes IDs that can no longer be acted on.
  //
  // Selection is deliberately kept across page changes and refreshes — a user
  // reviewing 300 files should not lose their work by turning a page (FR-109).
  // But a file that has since been filed, skipped, or gone stale must not stay
  // silently selected: it would ride along into the next approval, and the user
  // would be approving something they can no longer see. Only candidates ON
  // THIS PAGE can be judged; ones on other pages are left alone and revalidated
  // by the server at approval time (FR-82).
  function dropIneligibleSelections() {
    if (draftEnabled) return; // canonical draft reconciliation owns every page
    lastCandidates.forEach(candidate => {
      const eligible = candidate.state === 'pending' || candidate.state === 'approved';
      if (!eligible || unresolvedNeedsReview(candidate)) selected.delete(candidate.id);
      // Trash is an independent explicit choice; it needs no filing category.
      if (!eligible) trashMarked.delete(candidate.id);
    });
  }

  const FILTERS = [
    { id: '', label: 'All' },
    { id: 'needs_review', label: 'Needs review' },
    { id: 'pending', label: 'Pending' },
    { id: 'skipped', label: draftEnabled ? 'Kept here' : 'Skipped' }
  ];

  function filterBar() {
    const bar = el('div', 'fj-filters');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Filter review items');
    FILTERS.forEach(option => {
      const count = filterCounts[option.id || 'all'];
      const control = button(
        option.label,
        'fj-filter' + (filter === option.id ? ' fj-filter-active' : ''),
        () => selectFilter(option.id)
      );
      // The count comes from the server's whole-batch tally, not from the rows
      // on screen — those are one page of them.
      if (typeof count === 'number') {
        control.appendChild(el('span', 'fj-filter-count', formatCount(count)));
        control.setAttribute('aria-label', option.label + ', ' + formatCount(count) + ' files');
      }
      control.setAttribute('aria-pressed', filter === option.id ? 'true' : 'false');
      control.disabled = !batchActionsAvailable();
      bar.appendChild(control);
    });
    return bar;
  }

  function selectFilter(next) {
    if (filter === next) return;
    filter = next;
    // A new filter is a new list; staying on page 4 of the old one would land
    // the user somewhere arbitrary, or on nothing at all.
    pageOffset = 0;
    void loadBatch();
  }

  // pager renders the page controls, or nothing when the whole filtered set
  // fits on one page. It states the range and the total in words, so "showing
  // 51-100 of 500" is available to a screen reader as one sentence rather than
  // as three numbers scattered across controls.
  function pager() {
    if (filteredTotal <= lastCandidates.length && pageOffset === 0) return null;
    const nav = el('div', 'fj-pager');
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', 'Review pages');

    const from = filteredTotal === 0 ? 0 : pageOffset + 1;
    const to = pageOffset + lastCandidates.length;
    // When a filter is on, the batch total is stated too, so the user can see
    // how much they have filtered out rather than believing the batch is
    // smaller than it is.
    const filtered =
      filter && batchTotal > filteredTotal
        ? ' (filtered from ' + formatCount(batchTotal) + ')'
        : '';
    const status = el(
      'p',
      'fj-pager-status',
      'Showing ' +
        formatCount(from) +
        '\u2013' +
        formatCount(to) +
        ' of ' +
        formatCount(filteredTotal) +
        ' files' +
        filtered
    );
    status.id = 'fileJanitorPagerStatus';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const previous = button('Previous', 'fj-btn fj-btn-secondary', () =>
      goToPage(pageOffset - PAGE_SIZE)
    );
    previous.id = 'fileJanitorPagePrev';
    previous.disabled = pageOffset <= 0 || !batchActionsAvailable();
    const next = button('Next', 'fj-btn fj-btn-secondary', () => goToPage(pageOffset + PAGE_SIZE));
    next.id = 'fileJanitorPageNext';
    next.disabled = to >= filteredTotal || !batchActionsAvailable();

    nav.appendChild(previous);
    nav.appendChild(status);
    nav.appendChild(next);
    return nav;
  }

  function goToPage(offset) {
    const next = Math.max(0, Math.min(offset, Math.max(0, filteredTotal - 1)));
    if (next === pageOffset) return;
    pageOffset = next;
    void loadBatch();
  }

  function resetReviewDraft() {
    draftRequest++;
    reviewDraft = null;
    draftLoadState = 'idle';
    failedDraftEdit = null;
    draftWriteChain = Promise.resolve();
    resetPlan();
  }

  function applyReviewDraft(view) {
    if (
      view?.batch_id !== lastBatch?.id ||
      typeof view.revision !== 'string' ||
      view.revision.length !== 64 ||
      typeof view.group_revision !== 'string' ||
      view.group_revision.length !== 64 ||
      !Array.isArray(view.choices) ||
      // A stored draft holds at most 1,000 choices. A scan nobody has touched can
      // tick more confident files than that: its default view is drawn and the
      // button says what to do (R39); the first edit has to leave 1,000 or fewer.
      view.choices.length > (view.state === 'default' ? MAX_DEFAULT_CHOICES : 1000) ||
      !Array.isArray(view.groups) ||
      view.groups.length > 13 ||
      !['empty', 'default', 'saved', 'invalid', 'stale'].includes(view.state)
    )
      throw new Error('Saved review choices are unavailable.');
    if (['invalid', 'stale'].includes(view.state) && view.choices.length)
      throw new Error('Invalid saved choices cannot be restored.');
    for (const group of view.groups) {
      if (
        typeof group.id !== 'string' ||
        ['eligible', 'selected', 'trash', 'group_marked'].some(
          key => !Number.isSafeInteger(group[key]) || group[key] < 0
        )
      )
        throw new Error('Saved group counts could not be validated.');
    }
    const ids = new Set();
    for (const choice of view.choices) {
      if (
        typeof choice.candidate_id !== 'string' ||
        !choice.candidate_id ||
        (choice.operation === 'move' &&
          (typeof choice.category !== 'string' || !choice.category)) ||
        ids.has(choice.candidate_id) ||
        !['move', 'trash'].includes(choice.operation)
      )
        throw new Error('Saved choices could not be validated.');
      ids.add(choice.candidate_id);
    }
    if (reviewDraft && reviewDraft.revision !== view.revision) discardProtectionApproval();
    reviewDraft = view;
    selected = new Set(
      view.choices.filter(choice => choice.operation === 'move').map(choice => choice.candidate_id)
    );
    trashMarked = new Set(
      view.choices.filter(choice => choice.operation === 'trash').map(choice => choice.candidate_id)
    );
    draftLoadState = 'saved';
    // What filing would do follows the saved choices: ask again (debounced, and an
    // older answer is dropped), so the button states what is on screen.
    if (!planMatchesDraft()) schedulePlan();
  }

  async function loadReviewDraft() {
    if (!draftEnabled || draftLoadState === 'saving' || failedDraftEdit) return;
    const scope = requestScope();
    const batchID = lastBatch?.id;
    if (!scope.id || !batchID) return;
    const sequence = ++draftRequest;
    const current = () =>
      scopeCurrent(scope) && sequence === draftRequest && lastBatch?.id === batchID;
    draftLoadState = 'loading';
    try {
      const response = await fetch(
        apiBase(scope.id) + '/batches/' + encodeURIComponent(batchID) + '/draft'
      );
      const body = await response.json();
      if (!current()) return;
      if (!response.ok) throw new Error('Saved choices unavailable');
      applyReviewDraft(body.draft);
    } catch (_) {
      if (!current()) return;
      draftLoadState = 'error';
      selected.clear();
      trashMarked.clear();
      discardProtectionApproval();
    }
    if (current()) renderBatch();
  }

  function reviewEditBinding() {
    return {
      scope: requestScope(),
      batchID: lastBatch?.id,
      revision: reviewDraft?.revision,
      groupRevision: reviewDraft?.group_revision
    };
  }

  function reviewEditCallback(action, fields = {}) {
    const binding = reviewEditBinding();
    return () => void submitReviewEdit(action, fields, null, binding);
  }

  function submitReviewEdit(action, fields = {}, retry = null, displayed = null) {
    // Every rendered mutation control carries the displayed exact snapshot.
    // Detached controls must not select a similarly named group in a new batch.
    if (
      !displayed ||
      !scopeCurrent(displayed.scope) ||
      displayed.batchID !== lastBatch?.id ||
      displayed.revision !== reviewDraft?.revision ||
      displayed.groupRevision !== reviewDraft?.group_revision
    )
      return Promise.resolve(false);
    const scope = requestScope();
    const batchID = lastBatch?.id;
    const clearingInvalid =
      action === 'clear_all' &&
      draftLoadState === 'saved' &&
      ['invalid', 'stale'].includes(reviewDraft?.state);
    if (!draftEnabled || !batchID || (!retry && !clearingInvalid && !reviewEditsAvailable()))
      return Promise.resolve(false);
    const request = retry || {
      action,
      ...fields,
      expected_revision: displayed.revision,
      expected_group_revision: displayed.groupRevision
    };
    const sequence = ++draftRequest;
    const focusID = String(document.activeElement?.id || '');
    const fileFocus = captureFileFocus();
    const openChoice = selectedFile;
    discardProtectionApproval();
    // The person is changing the plan: what a refused press said no longer applies.
    changedMarks = new Set();
    pressNotice = '';
    markRemovedSeen();
    draftLoadState = 'saving';
    failedDraftEdit = null;
    // What the picture showed before this change, to say what it did afterwards (R66).
    const shownBefore =
      picture?.batch_id === batchID ? window.FileJanitorPicture?.folderCounts?.(picture) : null;
    const write = draftWriteChain.then(async () => {
      if (!scopeCurrent(scope) || lastBatch?.id !== batchID) return false;
      try {
        const response = await fetch(
          apiBase(scope.id) + '/batches/' + encodeURIComponent(batchID) + '/draft',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(request)
          }
        );
        const body = await response.json().catch(() => ({}));
        if (!scopeCurrent(scope) || lastBatch?.id !== batchID || sequence !== draftRequest)
          return false;
        if (!response.ok) {
          const apiError = body.error || body;
          const error = new Error(apiError.message || 'The edit is not confirmed saved.');
          // A file that changed since the scan cannot be ticked: the saved choices
          // are fine and the person can act (scan again), so it is not a conflict.
          error.memberChanged = apiError.code === 'review_member_changed';
          error.conflict = response.status === 409 && !error.memberChanged;
          // The edit would leave more than one press can file (R39). It was not
          // saved and nothing is wrong with the saved choices: say what to do.
          error.bounds = response.status === 413;
          throw error;
        }
        applyReviewDraft(body.draft);
        if (selectedFile === openChoice) selectedFile = null;
        // In the picture the answer is said beside the File button, in view and
        // announced, not at the top of the page; the row itself already says "Ori
        // will not ask about these again".
        if (request.action === 'reconsider_files') {
          const said = 'Ori will offer these again the next time it scans.';
          if (reviewView === 'groups') pressNotice = said;
          else reviewStatusMessage = said;
        }
        if (
          (request.action === 'keep_group' || request.action === 'keep_files') &&
          reviewView !== 'groups'
        )
          reviewStatusMessage =
            'Left here. Ori will not ask about these again unless a file changes.';
        showError('');
        await loadBatch();
        if (shownBefore && picture?.batch_id === batchID)
          announce(
            window.FileJanitorPicture?.changeAnnouncement?.(
              shownBefore,
              window.FileJanitorPicture.folderCounts(picture)
            ) || ''
          );
        return true;
      } catch (error) {
        if (!scopeCurrent(scope) || lastBatch?.id !== batchID || sequence !== draftRequest)
          return false;
        if (error.bounds || error.memberChanged) {
          // Not a failed save: nothing changed and nothing is wrong with the saved
          // choices. The line beside the button says what to do instead.
          draftLoadState = 'saved';
          failedDraftEdit = null;
          pressNotice = error.bounds
            ? window.FileJanitorPicture?.OVER_LIMIT_NOTE || error.message
            : error.message;
          renderBatch();
          return false;
        }
        if (error.conflict) {
          // Another window changed this review (R63). Nothing was overwritten: read it
          // again, say so, and leave the person's last click unsaved rather than
          // replaying it against a picture it was not made for.
          draftLoadState = 'idle';
          failedDraftEdit = null;
          saySomethingChanged('Updated from another window. Your last change was not saved.');
          await loadBatch();
          return false;
        }
        draftLoadState = 'error';
        failedDraftEdit = { request, batchID, binding: displayed, message: error.message };
        renderBatch();
        return false;
      }
    });
    draftWriteChain = write.catch(() => false);
    pendingDecisionWrites.add(write);
    const finished = () => {
      pendingDecisionWrites.delete(write);
      if (scopeCurrent(scope)) {
        const active = document.activeElement;
        const activeFile = captureFileFocus();
        renderBatch();
        if (fileFocus) {
          if (
            reviewView === 'groups' &&
            lastBatch?.id === batchID &&
            (active === document.body ||
              activeFile?.row === fileFocus.row ||
              [fileFocus.section, 'fileJanitorPicture'].includes(active?.id) ||
              fileFocus.neighbors.includes(activeFile?.row))
          )
            restoreFileFocus(fileFocus);
          return;
        }
        const target =
          document.getElementById(focusID) ||
          (request.group_id &&
            document.getElementById('fileJanitorGroup-select-' + request.group_id));
        if (target && !target.disabled) target.focus?.();
        else {
          const fallback =
            document.getElementById('fileJanitorDraftStatus')?.querySelector('button') ||
            document.getElementById('fileJanitorKept') ||
            document.getElementById('fileJanitorView-groups');
          if (fallback) fallback.focus?.();
          else focusInPicture();
        }
      }
    };
    void write.then(finished, finished);
    renderBatch();
    return write;
  }

  // One line beside the File button in the picture, and in the status line of the
  // All files list, saying the review was read again because it changed (R63).
  function saySomethingChanged(message) {
    if (reviewView === 'groups') pressNotice = message;
    else reviewStatusMessage = message;
  }

  function reloadSavedChoices() {
    showError('');
    failedDraftEdit = null;
    draftLoadState = 'idle';
    discardProtectionApproval();
    void loadBatch();
  }

  // How many ticked files the server took out of the saved choices because they
  // changed, that the person has not yet seen the footer say (it is said once).
  const removedSeen = new Map();
  function unseenRemoved() {
    const total = Number(reviewDraft?.removed_stale) || 0;
    return Math.max(0, total - (removedSeen.get(reviewDraft?.batch_id) || 0));
  }
  function markRemovedSeen() {
    if (reviewDraft?.batch_id)
      removedSeen.set(reviewDraft.batch_id, Number(reviewDraft.removed_stale) || 0);
  }

  function draftSaveStatus() {
    const node = el('div', 'fj-draft-status');
    node.id = 'fileJanitorDraftStatus';
    const problem = draftLoadState === 'error';
    node.setAttribute('role', problem ? 'alert' : 'status');
    node.setAttribute('aria-live', 'polite');
    // A saved choice needs no label at all (R58): the main button already says
    // "Saving…" while one is in flight. This says something only when saving failed,
    // the saved choices are out of date, or files were taken out.
    let message = '';
    if (problem)
      message = failedDraftEdit
        ? 'This edit is not confirmed saved. ' + failedDraftEdit.message
        : 'Saved choices are unavailable. Filing is disabled until they can be reloaded.';
    if (draftLoadState === 'saved' && ['invalid', 'stale'].includes(reviewDraft?.state)) {
      message = 'Old saved choices are invalid for this review. Clear them before choosing again.';
      node.appendChild(button('Clear invalid choices', 'fj-btn', reviewEditCallback('clear_all')));
    } else if (draftLoadState === 'saved' && unseenRemoved() > 0) {
      // Said once, until the person acts. The count is kept with the saved choices,
      // so without this it would sit in the footer for as long as the review lives.
      const gone = unseenRemoved();
      message =
        gone === 1
          ? '1 file you ticked changed since you looked, so it was taken out.'
          : formatCount(gone) +
            ' files you ticked changed since you looked, so they were taken out.';
    }
    if (message) node.appendChild(el('p', 'fj-sub', message));
    if (problem) {
      if (failedDraftEdit) {
        const failed = failedDraftEdit;
        node.appendChild(
          button(
            'Retry that change',
            'fj-btn',
            () => void submitReviewEdit(failed.request.action, {}, failed.request, failed.binding)
          )
        );
      }
      node.appendChild(button('Reload saved choices', 'fj-btn', reloadSavedChoices));
    }
    return node;
  }

  function resetPicture() {
    selectedFile = null;
    pictureRequest++;
    pictureMoreRequest++;
    picture = null;
    pictureLoadState = 'idle';
    pictureMore = null;
    pictureReopen = null;
  }

  // A picture the server sent is checked for shape and bounds before it is drawn,
  // so a malformed or unbounded reply is "unavailable", never a half-drawn folder.
  function validPicture(value, batchID) {
    const count = number => Number.isSafeInteger(number) && number >= 0;
    const section = item =>
      Boolean(item) && count(item.count) && Array.isArray(item.files) && item.files.length <= 12;
    return Boolean(
      value &&
      value.batch_id === batchID &&
      typeof value.revision === 'string' &&
      value.revision.length === 64 &&
      typeof value.draft_revision === 'string' &&
      value.draft_revision.length === 64 &&
      ['empty', 'default', 'saved', 'invalid', 'stale'].includes(value.draft_state) &&
      ['none', 'some', 'unknown'].includes(value.content_read) &&
      count(value.waiting) &&
      count(value.counts?.candidates) &&
      Array.isArray(value.folders) &&
      value.folders.length <= 16 &&
      value.folders.every(
        folder =>
          typeof folder.category === 'string' &&
          count(folder.count) &&
          count(folder.unfiled_count) &&
          Array.isArray(folder.files) &&
          folder.files.length <= 5 &&
          Array.isArray(folder.unfiled_files) &&
          folder.unfiled_files.length <= 5
      ) &&
      Array.isArray(value.loose) &&
      value.loose.length <= 8 &&
      value.loose.every(
        row =>
          typeof row.group_id === 'string' &&
          count(row.count) &&
          count(row.loose_count) &&
          Array.isArray(row.singles) &&
          row.singles.length <= 12
      ) &&
      section(value.left_out) &&
      section(value.trash) &&
      section(value.could_not_file) &&
      // Leaving: one card per connection that is on, three names each at most.
      (value.leaving === undefined ||
        (Array.isArray(value.leaving) &&
          value.leaving.length <= 8 &&
          value.leaving.every(
            card =>
              typeof card.connection_id === 'string' &&
              typeof card.receiver_name === 'string' &&
              count(card.count) &&
              count(card.not_sent_count) &&
              count(card.kept_count) &&
              Array.isArray(card.files) &&
              card.files.length <= 3 &&
              Array.isArray(card.not_sent_files) &&
              card.not_sent_files.length <= 3
          ))) &&
      // The agent's suggestion: its paragraph and one card per workspace.
      (value.suggestion === undefined ||
        (value.suggestion &&
          typeof value.suggestion.paragraph === 'string' &&
          value.suggestion.paragraph.length <= 700 &&
          Array.isArray(value.suggestion.cards) &&
          value.suggestion.cards.length <= 8 &&
          value.suggestion.cards.every(
            card =>
              typeof card.connection_id === 'string' &&
              count(card.count) &&
              Array.isArray(card.files) &&
              card.files.length <= 3
          )))
    );
  }

  async function loadReviewPicture() {
    const scope = requestScope();
    const batchID = lastBatch?.id;
    if (!scope.id || !batchID) return;
    const sequence = ++pictureRequest;
    const current = () =>
      scopeCurrent(scope) && sequence === pictureRequest && lastBatch?.id === batchID;
    pictureLoadState = 'loading';
    try {
      const response = await fetch(
        apiBase(scope.id) + '/batches/' + encodeURIComponent(batchID) + '/picture'
      );
      const body = await response.json();
      if (!current()) return;
      if (!response.ok || !validPicture(body.picture, batchID))
        throw new Error('The picture is unavailable');
      picture = { ...body.picture, canReveal: body.can_reveal === true };
      pictureLoadState = 'loaded';
      // An open list is pinned to the scan and choices it was read from. When a
      // save changes them, loadBatch reads the same page again against the new
      // revisions (see pictureReopen) instead of showing different files.
      if (
        pictureMore &&
        (pictureMore.revision !== picture.revision ||
          pictureMore.draftRevision !== picture.draft_revision)
      ) {
        pictureReopen = {
          section: pictureMore.section,
          key: pictureMore.key,
          offset: pictureMore.offset
        };
        pictureMore = null;
        pictureMoreRequest++;
      }
      // A different picture may expose different plan lines. Don't interrupt
      // keyboard use to recheck the same plan for an identical reread.
      if (!planMatchesDraft() || planAskedKey !== planFileIDs().join(',')) schedulePlan();
    } catch (_) {
      if (!current()) return;
      picture = null;
      pictureLoadState = 'error';
      pictureMore = null;
      pictureMoreRequest++;
    }
    if (current()) renderBatch();
  }

  // One page of the list behind an "and N more" control. The page is pinned to
  // the revisions on screen: if the scan or the saved choices moved on, the server
  // refuses it and the list says so instead of showing different files.
  async function loadPictureFiles(section, key, offset = 0, focus = true) {
    const scope = requestScope();
    const batchID = lastBatch?.id;
    if (!scope.id || !batchID || !pictureMatchesDraft()) return;
    const revision = picture.revision;
    const draftRevision = picture.draft_revision;
    const sequence = ++pictureMoreRequest;
    const current = () =>
      scopeCurrent(scope) &&
      sequence === pictureMoreRequest &&
      lastBatch?.id === batchID &&
      picture?.revision === revision &&
      picture?.draft_revision === draftRevision;
    pictureMore = {
      section,
      key,
      offset,
      limit: PAGE_SIZE,
      state: 'loading',
      total: 0,
      files: [],
      revision,
      draftRevision
    };
    renderBatch();
    try {
      const response = await fetch(
        apiBase(scope.id) +
          '/batches/' +
          encodeURIComponent(batchID) +
          '/picture/files?section=' +
          encodeURIComponent(section) +
          '&key=' +
          encodeURIComponent(key) +
          '&limit=' +
          PAGE_SIZE +
          '&offset=' +
          offset +
          '&revision=' +
          encodeURIComponent(revision) +
          '&draft_revision=' +
          encodeURIComponent(draftRevision)
      );
      const body = await response.json();
      if (!current()) return;
      const page = body.page;
      if (
        !response.ok ||
        page?.batch_id !== batchID ||
        page.section !== section ||
        page.revision !== revision ||
        page.draft_revision !== draftRevision ||
        !Array.isArray(page.files) ||
        page.files.length > PAGE_SIZE ||
        !Number.isSafeInteger(page.total) ||
        page.total < 0 ||
        !Number.isSafeInteger(page.offset) ||
        page.offset < 0
      )
        throw new Error('These files are unavailable');
      pictureMore = {
        ...pictureMore,
        state: 'loaded',
        total: page.total,
        files: page.files,
        offset: page.offset
      };
      schedulePlan();
    } catch (_) {
      if (!current()) return;
      pictureMore = { ...pictureMore, state: 'error' };
    }
    if (current()) {
      renderBatch();
      if (focus) {
        const panel = document.getElementById('fileJanitorMorePanel');
        panel?.focus?.({ preventScroll: true });
        panel?.scrollIntoView?.({ block: 'start' });
      }
    }
  }

  function closePictureMore() {
    const previous = pictureMore;
    pictureMore = null;
    pictureMoreRequest++;
    renderBatch();
    if (previous)
      document
        .getElementById('fileJanitorMore-' + previous.section + '-' + previous.key)
        ?.focus?.();
  }

  async function loadSavedBatches() {
    const scope = requestScope();
    const sequence = ++savedBatchRequest;
    savedBatchLoadState = 'loading';
    try {
      const response = await fetch(
        apiBase(scope.id) + '/batches?summary_only=true&limit=20&offset=' + savedBatchOffset
      );
      const body = await response.json();
      if (!scopeCurrent(scope) || sequence !== savedBatchRequest) return;
      if (!response.ok || !Array.isArray(body.batches) || body.batches.length > 20)
        throw new Error('Saved reviews unavailable');
      savedBatches = body.batches;
      savedBatchTotal = Number(body.total) || 0;
      savedBatchLoadState = 'loaded';
    } catch (_) {
      if (!scopeCurrent(scope) || sequence !== savedBatchRequest) return;
      savedBatchLoadState = 'error';
    }
  }

  function savedBatchPicker() {
    const wrap = el('div', 'fj-saved-batches');
    const label = el('label', 'fj-label', 'Saved scan');
    label.setAttribute('for', 'fileJanitorBatchChoice');
    wrap.appendChild(label);
    const select = document.createElement('select');
    select.id = 'fileJanitorBatchChoice';
    select.className = 'fj-input';
    select.disabled =
      !batchActionsAvailable() ||
      busy ||
      pendingDecisionWrites.size > 0 ||
      Boolean(failedDraftEdit);
    if (!lastBatch) {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Choose a saved review';
      placeholder.selected = true;
      select.appendChild(placeholder);
    }
    const choices =
      !lastBatch || savedBatches.some(batch => batch.id === lastBatch.id)
        ? savedBatches
        : [lastBatch, ...savedBatches];
    choices.forEach(batch => {
      const option = document.createElement('option');
      option.value = batch.id;
      option.selected = batch.id === lastBatch?.id;
      option.textContent =
        (formatWhen(batch.completed_at || batch.started_at) || batch.id) +
        ' · ' +
        formatCount(batch.summary?.proposed || 0) +
        ' pending · ' +
        (batch.state === 'resolved' ? 'recorded outcomes' : 'saved review');
      select.appendChild(option);
    });
    select.addEventListener('change', () => {
      if (!select.value || select.value === lastBatch?.id) return;
      discardProtectionApproval();
      linkedBatchID = select.value;
      consoleItem = '';
      pageOffset = 0;
      filter = '';
      resetPicture();
      void loadBatch();
    });
    wrap.appendChild(select);
    if (savedBatchLoadState === 'error') {
      wrap.appendChild(
        el('p', 'fj-muted', 'Other saved reviews are unavailable, not necessarily empty.')
      );
      wrap.appendChild(
        button('Retry saved reviews', 'fj-btn', async () => {
          await loadSavedBatches();
          renderBatch();
        })
      );
    }
    if (savedBatchTotal > 20) {
      const pages = el('div', 'fj-actions');
      for (const [label, offset, disabled] of [
        ['Newer reviews', Math.max(0, savedBatchOffset - 20), savedBatchOffset === 0],
        ['Older reviews', savedBatchOffset + 20, savedBatchOffset + 20 >= savedBatchTotal]
      ]) {
        const control = button(label, 'fj-btn', async () => {
          savedBatchOffset = offset;
          await loadSavedBatches();
          renderBatch();
        });
        control.disabled = disabled || savedBatchLoadState === 'loading';
        pages.appendChild(control);
      }
      wrap.appendChild(pages);
    }
    return wrap;
  }

  function reviewViewSwitch() {
    const bar = el('div', 'fj-filters');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Review view');
    for (const [view, label] of [
      ['groups', 'Picture'],
      ['all', 'All files']
    ]) {
      const control = button(label, 'fj-filter', () => {
        reviewView = view;
        // The header offers All files only from the picture, so repaint it too.
        renderConsole();
        document.getElementById('fileJanitorView-' + view)?.focus?.();
      });
      control.id = 'fileJanitorView-' + view;
      control.setAttribute('aria-pressed', reviewView === view ? 'true' : 'false');
      bar.appendChild(control);
    }
    return bar;
  }

  // ------------------------------------------------ answers on the loose rows
  //
  // Row menus and per-file choices are the person's answers to what Ori could not
  // decide. Each is one of the existing saved-choice edits, quoting the revisions
  // the picture was drawn from, so a stale control changes nothing. They only record
  // what the person chose: files move when File is pressed.

  // When the control the person was on has gone, focus goes to the next thing they
  // can act on in the picture: a row menu, or the picture itself. A disabled File
  // button cannot take focus, so it is not the fallback.
  const ROW_KEYS = ['sensitive', 'versions', 'audio', 'unresolved', 'unmatched'];
  function focusInPicture() {
    const target =
      ROW_KEYS.map(key => document.getElementById('fileJanitorRowMenu-' + key)).find(Boolean) ||
      document.getElementById('fileJanitorPicture');
    target?.focus?.();
  }

  // Inspection doesn't select the row, submit a draft, or redraw the list.
  function inspectionAction(displayed, view) {
    if (!displayed?.canReveal) return undefined;
    const scope = requestScope();
    const visit = consoleVisit;
    const current = () =>
      consoleOpen &&
      visit === consoleVisit &&
      consoleTab === 'review' &&
      reviewView === view &&
      scopeCurrent(scope) &&
      batchLoadState === 'loaded' &&
      lastBatch?.id === displayed.batch_id &&
      (view === 'groups'
        ? picture === displayed && pictureLoadState === 'loaded'
        : candidateInspection === displayed) &&
      // If a later read observed different membership, do not offer the old
      // row against it. Never borrow a revision from another response.
      (reviewDraft?.batch_id !== displayed.batch_id ||
        reviewDraft.group_revision === displayed.revision);
    if (!current()) return undefined;
    return async (file, action) => {
      if (!current() || !['open', 'reveal'].includes(action)) return;
      const failure =
        action === 'open'
          ? 'The file could not be opened. Your choices are unchanged.'
          : 'Finder could not show this file. Your choices are unchanged.';
      const path =
        apiBase(scope.id) +
        '/batches/' +
        encodeURIComponent(displayed.batch_id) +
        '/picture/files/' +
        encodeURIComponent(file.id) +
        '/' +
        action +
        '?revision=' +
        encodeURIComponent(displayed.revision);
      try {
        const response = await fetch(path, {
          method: 'POST',
          headers: { 'X-Ori-Filing-Action': action }
        });
        if (!current()) return;
        if (!response.ok) {
          showError(
            response.status === 409
              ? 'This file or its review changed. Scan again before inspecting it.'
              : failure
          );
          return;
        }
        announce(
          action === 'open'
            ? 'Open request sent to ' + file.viewer + '.'
            : 'Selected in Finder. Press Space there for Quick Look.'
        );
      } catch (_) {
        if (current()) showError(failure);
      }
    };
  }

  function selectFile(rowID, expand) {
    if (reviewView !== 'groups' || !document.getElementById(rowID)) return;
    selectedFile = expand ? rowID : null;
    renderBatch();
    const target = document.getElementById(rowID + (expand ? '-choice' : '-name'));
    if (target?.disabled) document.getElementById(rowID)?.focus?.({ preventScroll: true });
    else target?.focus?.();
  }

  function captureFileFocus() {
    const active = document.activeElement;
    const row = active?.closest?.('[data-fj-file-row]');
    if (!row) return null;
    const siblings = Array.from(row.parentElement.children);
    const index = siblings.indexOf(row);
    return {
      id: active.id,
      row: row.id,
      neighbors: [...siblings.slice(index + 1), ...siblings.slice(0, index).reverse()].map(
        item => item.id
      ),
      section: row.getAttribute('data-fj-file-row')
    };
  }

  function restoreFileFocus(context) {
    const lookup = id => document.getElementById(id);
    const control = row =>
      [lookup(row + '-name'), lookup(row + '-choice')].find(node => node && !node.disabled);
    const previous = lookup(context.id);
    const sameRow = lookup(context.row);
    const target =
      (previous && !previous.disabled && previous) ||
      (sameRow && (control(context.row) || sameRow)) ||
      context.neighbors.map(control).find(Boolean) ||
      lookup(context.section) ||
      lookup('fileJanitorPicture');
    if (!target) return;
    target.focus({ preventScroll: true });
    const rect = target.getBoundingClientRect?.();
    const scroller = consoleScroller()?.getBoundingClientRect?.();
    const footer = lookup('fileJanitorApprove')?.closest?.('.fj-footer')?.getBoundingClientRect();
    if (
      rect &&
      scroller &&
      (rect.top < scroller.top || rect.bottom > Math.min(scroller.bottom, footer?.top ?? Infinity))
    )
      target.scrollIntoView?.({ block: 'center' });
  }

  // R19, R20, R21, R22: the one menu on a question row.
  async function answerRow(row, choice, binding) {
    if (choice.kind === 'move') {
      await submitReviewEdit(
        'select_group',
        { group_id: row.group_id, category: choice.category },
        null,
        binding
      );
    } else if (choice.kind === 'send') {
      // FR 27: the row's files go to that workspace on the press.
      await submitReviewEdit(
        'send_group',
        { group_id: row.group_id, connection_id: choice.connectionId },
        null,
        binding
      );
    } else if (choice.kind === 'connect') {
      // "Send to another workspace…" opens the connect step in Settings (FR 4).
      renderBatch();
      openConnectFromReview();
    } else if (choice.kind === 'leave') {
      // Nothing recorded for the row any more; nothing to ask the server when
      // nothing was placed or sent.
      if (row.placed_count > 0 || row.sent_count > 0)
        await submitReviewEdit('clear_group', { group_id: row.group_id }, null, binding);
      else renderBatch();
    } else if (choice.kind === 'stop') {
      await stopAskingAboutRow(row, binding);
    }
  }

  // The Leaving card's controls (FR 22, 23): its tick, "Keep these in <folder>
  // instead" and "Send them to <receiver>".
  async function answerLeaving(card, action, binding) {
    const sentence = {
      send_connection: count =>
        (count === 1 ? '1 file will' : count + ' files will') +
        ' go to ' +
        card.receiver_name +
        '.',
      unsend_connection: () => 'Nothing will go to ' + card.receiver_name + '.',
      keep_connection: () =>
        'These files will stay in ' + compactFolderName(lastStatus?.settings?.root_path) + '.'
    }[action];
    const saved = await submitReviewEdit(
      action,
      { connection_id: card.connection_id },
      null,
      binding
    );
    if (saved && sentence) {
      const after = (picture?.leaving || []).find(
        item => item.connection_id === card.connection_id
      );
      announce(sentence(after ? after.count : 0));
    }
  }

  // The agent slice is on only with a model set and a Filing agent here (FR 42).
  let askingAgent = false;

  function suggestionAgentName() {
    const settings = (lastStatus && lastStatus.settings) || {};
    const guidance = lastStatus && lastStatus.guidance;
    if (!settings.content_mode || settings.content_mode === 'metadata_only') return '';
    if (!guidance || !guidance.available) return '';
    if (!picture || !(picture.leaving || []).length || !(picture.waiting > 0)) return '';
    return guidance.agent_name || 'The Curator';
  }

  async function askAgentForSuggestion() {
    const name = suggestionAgentName();
    const batchID = lastBatch?.id;
    if (!name || !batchID || askingAgent) return;
    askingAgent = true;
    renderBatch();
    try {
      const response = await fetch(
        apiBase(wsId()) + '/batches/' + encodeURIComponent(batchID) + '/suggestion',
        { method: 'POST' }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = body.error || body;
        throw new Error((apiError && apiError.message) || name + ' could not be asked.');
      }
      const suggestion = body.suggestion || {};
      const count = (suggestion.cards || []).reduce((total, card) => total + (card.count || 0), 0);
      announce(
        suggestion.empty || count === 0
          ? name + ' had no suggestion.'
          : name + ' suggested ' + (count === 1 ? '1 file' : count + ' files') + ' to send.'
      );
    } catch (error) {
      showError(error.message);
    }
    askingAgent = false;
    await loadReviewPicture();
  }

  // openConnectFromReview switches to Settings with the connect card open.
  function openConnectFromReview() {
    selectTab('settings');
    if (connectionsLoadState === 'ready') {
      openConnectStep();
      renderSettings();
      return;
    }
    connectAfterLoad = true;
  }

  // The files "Leave here, stop asking" will cover, which Review again must be able
  // to name afterwards: the row's members, except those drawn elsewhere (a Trash
  // mark or a choice of the person's own for that one file).
  async function rowMemberIDs(row) {
    const scope = requestScope();
    const batchID = lastBatch?.id;
    const elsewhere = new Set(
      (reviewDraft?.choices || [])
        .filter(
          choice =>
            choice.operation === 'trash' ||
            (choice.operation === 'move' && choice.source_group_id !== row.group_id)
        )
        .map(choice => choice.candidate_id)
    );
    const ids = [];
    for (let offset = 0; offset < row.count; offset += 200) {
      const response = await fetch(
        apiBase(scope.id) +
          '/batches/' +
          encodeURIComponent(batchID) +
          '/groups/' +
          encodeURIComponent(row.group_id) +
          '/members?limit=200&offset=' +
          offset +
          '&revision=' +
          encodeURIComponent(reviewDraft.group_revision)
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(body.candidates)) throw new Error('members unavailable');
      for (const member of body.candidates) if (!elsewhere.has(member.id)) ids.push(member.id);
      if (body.candidates.length === 0) break;
    }
    return ids;
  }

  async function stopAskingAboutRow(row, binding) {
    if (!reviewEditsAvailable()) return;
    const batchID = lastBatch?.id;
    let ids;
    busy = true;
    try {
      ids = await rowMemberIDs(row);
    } catch (_) {
      showError('Ori could not read these files, so nothing was changed. Try again.');
      return;
    } finally {
      busy = false;
      updateSelectionSummary();
    }
    if (lastBatch?.id !== batchID) return;
    const saved = await submitReviewEdit('keep_group', { group_id: row.group_id }, null, binding);
    if (saved && ids.length) {
      keptRows.set(batchID, [
        ...(keptRows.get(batchID) || []).filter(item => item.key !== row.key),
        { key: row.key, count: ids.length, ids }
      ]);
      reviewStatusMessage = '';
      renderBatch();
      // The row's menu is gone; land on the note that replaced it.
      document.getElementById('fileJanitorReviewAgain-' + row.key)?.focus?.();
    }
  }

  // R22: Ori forgets the choice, and the files come back in the next scan.
  async function reviewKeptAgain(kept, binding) {
    const batchID = lastBatch?.id;
    const saved = await submitReviewEdit(
      'reconsider_files',
      { candidate_ids: kept.ids },
      null,
      binding
    );
    if (saved && batchID) {
      keptRows.set(
        batchID,
        (keptRows.get(batchID) || []).filter(item => item.key !== kept.key)
      );
      pressNotice = 'Ori will offer these again the next time it scans.';
      renderBatch();
      // The note that held this button is gone.
      focusInPicture();
    }
  }

  // Every file of a bundle with where it is now. A card shows at most twelve; when it
  // holds more, the rest are read (pinned to the revisions on screen) so one choice
  // really covers the whole bundle.
  async function bundleMembers(bundle) {
    if (!bundle.more) return bundle.files;
    const scope = requestScope();
    const files = [];
    for (let offset = 0; offset < bundle.count; offset += 200) {
      const response = await fetch(
        apiBase(scope.id) +
          '/batches/' +
          encodeURIComponent(lastBatch.id) +
          '/picture/files?section=bundle&key=' +
          encodeURIComponent(bundle.bundle_id) +
          '&limit=200&offset=' +
          offset +
          '&revision=' +
          encodeURIComponent(picture.revision) +
          '&draft_revision=' +
          encodeURIComponent(picture.draft_revision)
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(body.page?.files)) throw new Error('bundle unavailable');
      files.push(...body.page.files);
      if (body.page.files.length === 0) break;
    }
    return files;
  }

  // R32: one choice for a bundle applies to every file in it, and they all go to the
  // same folder. A file already in Trash is a file the person decided about on its
  // own: a bundle choice never overwrites that.
  async function answerBundle(bundle, choice, binding) {
    if (!reviewEditsAvailable()) return;
    let members;
    busy = true;
    try {
      members = await bundleMembers(bundle);
    } catch (_) {
      showError('Ori could not read these files, so nothing was changed. Try again.');
      return;
    } finally {
      busy = false;
      updateSelectionSummary();
    }
    const notTrashed = members.filter(file => file.placement !== 'trash').map(file => file.id);
    if (choice.kind === 'move')
      await submitReviewEdit(
        'select_files',
        { candidate_ids: notTrashed, category: choice.category },
        null,
        binding
      );
    else if (choice.kind === 'stop')
      await submitReviewEdit('keep_files', { candidate_ids: notTrashed }, null, binding);
    else if (choice.kind === 'leave') {
      const placed = members.filter(file => file.placement === 'filed').map(file => file.id);
      if (placed.length)
        await submitReviewEdit('exclude_files', { candidate_ids: placed }, null, binding);
      else renderBatch();
    }
  }

  // R23: what the person chose for the one selected file.
  async function answerFile(file, choice, binding) {
    const ids = { candidate_ids: [file.id] };
    if (choice.kind === 'move')
      await submitReviewEdit('select_files', { ...ids, category: choice.category }, null, binding);
    else if (choice.kind === 'trash') await submitReviewEdit('mark_trash', ids, null, binding);
    else if (choice.kind === 'stop') await submitReviewEdit('keep_files', ids, null, binding);
    else if (choice.kind === 'leave')
      await submitReviewEdit(
        file.placement === 'trash' ? 'unmark_trash' : 'exclude_files',
        ids,
        null,
        binding
      );
  }

  // True only for a picture that was read and has no file in any part of it: no
  // folder card, no loose row, nothing left out, for Trash or that could not be
  // filed, no file whose saved state is not understood, and no row kept this session.
  function pictureIsEmpty() {
    const read = picture;
    if (!read || read.batch_id !== lastBatch?.id || pictureLoadState !== 'loaded') return false;
    return (
      read.waiting === 0 &&
      (read.counts?.unknown || 0) === 0 &&
      (read.folders || []).length === 0 &&
      (read.loose || []).length === 0 &&
      (read.left_out?.count || 0) === 0 &&
      (read.trash?.count || 0) === 0 &&
      (read.could_not_file?.count || 0) === 0 &&
      (keptRows.get(lastBatch.id) || []).length === 0
    );
  }

  // "Nothing to file. {folder} is tidy." with the one thing to do next: scan again.
  function tidyState() {
    const wrap = el('div', 'fj-empty fj-picture-tidy');
    // Focusable by script, like the picture it stands in for.
    wrap.id = 'fileJanitorPicture';
    wrap.setAttribute('tabindex', '-1');
    const folder = compactFolderName(lastStatus?.settings?.root_path);
    // Files the person told Ori to leave are not waiting, but the folder is not tidy
    // either: say what is true.
    const left = Number(lastBatch?.summary?.skipped) || 0;
    // Files still waiting in another scan mean the folder is not tidy either, and "this
    // scan" is the honest scope of "nothing to file".
    const elsewhere = waitingInOtherScan();
    wrap.appendChild(
      el(
        'p',
        'fj-empty-title',
        elsewhere
          ? 'Nothing to file in this scan.'
          : left > 0
            ? 'Nothing to file. ' +
              (left === 1 ? '1 file stays' : formatCount(left) + ' files stay') +
              ' where you left ' +
              (left === 1 ? 'it' : 'them') +
              '.'
            : 'Nothing to file. ' + folder + ' is tidy.'
      )
    );
    wrap.appendChild(button('Scan now', 'fj-btn fj-btn-secondary', () => void scanNow()));
    return wrap;
  }

  // R62: a scan newer than the one on screen. Said in one line with one button; the
  // picture the person is looking at is never swapped by itself. It is known from the
  // scan this console just ran, or from the newest of the saved scans.
  function newerScanAvailable() {
    if (!lastBatch) return '';
    if (newerScanID && newerScanID !== lastBatch.id) return newerScanID;
    const newest = savedBatchOffset === 0 ? savedBatches[0] : null;
    if (!newest || newest.id === lastBatch.id) return '';
    const newestAt = Date.parse(newest.started_at || newest.completed_at);
    const openAt = Date.parse(lastBatch.started_at || lastBatch.completed_at);
    return newestAt > openAt ? newest.id : '';
  }

  function newerScanLine() {
    const id = newerScanAvailable();
    if (!id) return null;
    const line = el('div', 'fj-newer-scan');
    line.id = 'fileJanitorNewerScan';
    line.setAttribute('role', 'status');
    line.appendChild(el('span', 'fj-newer-scan-text', 'A newer scan is ready.'));
    const show = button('Show the newer scan', 'fj-link', () => showScan(id));
    show.id = 'fileJanitorShowNewerScan';
    line.appendChild(show);
    return line;
  }

  // Files still waiting in a different saved scan of this folder. A scan does not
  // propose a file that an earlier scan still holds, so without this the files of the
  // scan that is not open are in no picture at all. Only scans that have something to
  // file count; a finished one does not.
  function waitingInOtherScan() {
    if (!lastBatch || savedBatchOffset !== 0) return null;
    const openAt = Date.parse(lastBatch.started_at || lastBatch.completed_at);
    let found = null;
    let foundAt = -Infinity;
    let count = 0;
    for (const batch of savedBatches) {
      if (batch.id === lastBatch.id || batch.state === 'resolved') continue;
      // Files that need review are a part of the proposed ones, not more of them.
      const waiting = Number(batch.summary?.proposed) || 0;
      if (waiting <= 0) continue;
      count += waiting;
      const at = Date.parse(batch.started_at || batch.completed_at) || 0;
      if (at > foundAt) {
        found = batch;
        foundAt = at;
      }
    }
    return found ? { id: found.id, count, earlier: foundAt < openAt } : null;
  }

  // "N files are still waiting in an earlier scan." with the one button that opens it.
  // A newer scan has its own line, so this is only for earlier ones.
  function otherScanLine() {
    const other = waitingInOtherScan();
    if (!other || !other.earlier) return null;
    const line = el('div', 'fj-newer-scan');
    line.id = 'fileJanitorOtherScan';
    line.setAttribute('role', 'status');
    line.appendChild(
      el(
        'span',
        'fj-newer-scan-text',
        (other.count === 1 ? '1 file is' : formatCount(other.count) + ' files are') +
          ' still waiting in an earlier scan.'
      )
    );
    const show = button('Show the earlier scan', 'fj-link', () => showScan(other.id));
    show.id = 'fileJanitorShowOtherScan';
    line.appendChild(show);
    return line;
  }

  // Opens another saved scan. The picture is drawn again for it, so focus goes back to
  // the picture once it has loaded instead of to the page.
  function showScan(id) {
    discardProtectionApproval();
    newerScanID = '';
    linkedBatchID = id;
    consoleItem = '';
    pageOffset = 0;
    filter = '';
    lastResults = null;
    announce('');
    resetPicture();
    void loadBatch().then(() => focusReviewStart());
  }

  // The Review tab: the folder as it will look after filing. This only draws what
  // the picture read says. A tick or untick is one saved edit through the same
  // lifecycle as every other choice, and the picture is redrawn from the server's
  // next read, never from this module's own arithmetic.
  let shelfVisit = null,
    methodVisit = null;
  let returnVisit = null;
  function showReturnReview(container) {
    if (
      !consoleOpen ||
      consoleTab !== 'review' ||
      !lastStatus?.documents_review ||
      !window.FilingReturnReview
    )
      return;
    const scope = requestScope(),
      root = lastStatus.settings.root_id,
      visit = consoleVisit;
    if (!returnVisit?.current()) {
      const panel = {
        current: () =>
          returnVisit === panel &&
          scopeCurrent(scope) &&
          consoleOpen &&
          !consoleSuspended &&
          consoleTab === 'review' &&
          consoleVisit === visit &&
          lastStatus?.documents_review &&
          lastStatus.settings.root_id === root
      };
      returnVisit = panel;
      panel.surface = window.FilingReturnReview.create({
        base: apiBase(scope.id),
        current: panel.current,
        canEdit: () => !busy && !pressing && !shelfVisit?.surface?.pending(),
        changed: async () => {
          if (!panel.current()) return;
          const shelves = shelfVisit;
          discardProtectionApproval();
          await loadBatch();
          if (panel.current() && shelves && shelfVisit === shelves)
            await shelves.surface.refreshChoices();
        },
        el,
        button
      });
      container.appendChild(panel.surface.host);
      void panel.surface.load();
    } else container.appendChild(returnVisit.surface.host);
  }
  function filingMethod() {
    const s = lastStatus?.settings;
    return s?.filing_method || (s?.deferred_destination ? '' : 'by_kind');
  }
  function changeMethod() {
    if (!window.FilingStationMethod || busy || pressing || shelfVisit?.surface?.pending()) return;
    const scope = requestScope();
    const root = lastStatus?.settings?.root_id;
    if (!root) return;
    const was = filingMethod();
    const visit = { scope, root };
    methodVisit = visit;
    const current = () =>
      methodVisit === visit &&
      consoleOpen &&
      scopeCurrent(scope) &&
      lastStatus?.settings?.root_id === root;
    visit.surface = window.FilingStationMethod.create({
      doc: document,
      base: apiBase(scope.id),
      current,
      hasPicture: !!shelfVisit,
      cancel: was
        ? () => {
            if (current()) {
              methodVisit = null;
              renderBatch();
              document.getElementById('fileJanitorChangeMethod')?.focus();
            }
          }
        : null,
      send: () => {
        if (current()) {
          methodVisit = null;
          openConnectFromReview();
        }
      },
      saved(method) {
        if (!current()) return;
        methodVisit = null;
        if (method !== was) {
          shelfVisit = null;
          discardProtectionApproval();
          resetPicture();
          // The method revision is part of the displayed File plan, even if
          // the batch and the selected candidate IDs haven't changed.
          resetPlan();
        }
        lastStatus.settings.filing_method = method;
        renderBatch();
        void refresh();
      }
    });
    reviewView = 'groups';
    if (consoleTab !== 'review') selectTab('review');
    renderBatch();
    void visit.surface.load();
  }
  function methodControl() {
    const m = filingMethod();
    const row = el('div', 'fj-shelf-tools');
    row.appendChild(
      el(
        'span',
        'fj-label',
        m === 'own_folders'
          ? 'Filing into my folders'
          : m === 'by_kind'
            ? 'Filing by kind'
            : 'How this folder is filed'
      )
    );
    const b = button(m ? 'Change' : 'Choose filing method', 'fj-link', changeMethod);
    b.id = 'fileJanitorChangeMethod';
    row.appendChild(b);
    return row;
  }
  function openShelfPicture() {
    if (!lastBatch || !window.FilingStationShelves || shelfVisit || busy) return;
    const scope = requestScope(),
      batch = lastBatch.id;
    const visit = { batch, scope };
    const current = () => shelfVisit === visit && scopeCurrent(scope) && lastBatch?.id === batch;
    shelfVisit = visit;
    lastResults = null;
    visit.surface = window.FilingStationShelves.create({
      doc: document,
      batch,
      base: apiBase(scope.id) + '/batches/' + encodeURIComponent(batch),
      current,
      key: newClientKey,
      back() {
        if (current()) changeMethod();
      },
      async receipt(result) {
        if (!current()) return;
        await showReceipt(scope, result);
        if (!current()) return;
        shelfVisit = null;
        await loadBatch();
        if (!scopeCurrent(scope)) return;
        await loadHistory();
      }
    });
    void visit.surface.load();
  }
  function singleFileReview(binding) {
    const { scope, batchID, revision, groupRevision } = binding;
    const visit = consoleVisit;
    const current = () =>
      scopeCurrent(scope) &&
      consoleOpen &&
      consoleVisit === visit &&
      consoleTab === 'review' &&
      lastBatch?.id === batchID &&
      reviewDraft?.revision === revision &&
      reviewDraft?.group_revision === groupRevision;
    const base = apiBase(scope.id) + '/batches/' + encodeURIComponent(batchID);
    const onFiled = async result => {
      if (!scopeCurrent(scope) || consoleVisit !== visit) return;
      await loadBatch();
      if (!scopeCurrent(scope) || consoleVisit !== visit) return;
      await showReceipt(scope, result);
      await loadHistory();
    };
    const folder = (selected, suggested) => {
      if (!current()) return;
      window.FilingFolderChoice.openFolderChoice({
        workspace: scope.id,
        endpoint: base + '/chosen-folder',
        selection: { ...selected, revision: groupRevision, draft_revision: revision },
        suggested,
        current,
        onFiled
      });
    };
    return { folder, current, base, onFiled };
  }

  function renderDestinationReview(container) {
    const drawing = window.DownloadsDestinationReview;
    if (
      !drawing ||
      !window.FilingFolderChoice ||
      !pictureMatchesDraft() ||
      !reviewEditsAvailable()
    ) {
      const failed =
        pictureLoadState === 'error' ||
        draftLoadState === 'error' ||
        ['stale', 'invalid'].includes(reviewDraft?.state);
      container.appendChild(
        el(
          'p',
          'fj-sub',
          failed ? 'This review is unavailable. Nothing was moved.' : 'Checking destinations…'
        )
      );
      if (failed) container.appendChild(button('Reload review', 'fj-btn', () => void refresh()));
      return;
    }
    const binding = reviewEditBinding();
    const one = singleFileReview(binding);
    container.appendChild(
      drawing.renderDownloadsReview(document, lastCandidates, picture, reviewDraft.choices, {
        send: (file, route) => void drawing.reviewSend(file, route, one, binding),
        folder: (file, example) => one.folder({ candidate_id: file.id }, example),
        leave: async (file, choice) => {
          if (!one.current()) return;
          if (
            choice &&
            !(await submitReviewEdit('exclude_files', { candidate_ids: [file.id] }, null, binding))
          ) {
            showError('The review changed. Reload it before choosing again.');
            return;
          }
          if (!scopeCurrent(binding.scope) || lastBatch?.id !== binding.batchID) return;
          reviewStatusMessage = file.name + ' was left in Downloads.';
          renderBatch();
          announce(reviewStatusMessage);
          document.getElementById('fj-route-' + file.id + '-leave')?.focus();
        }
      })
    );
    const nav = pager();
    if (nav) container.appendChild(nav);
  }

  function renderPictureView() {
    const section = el('section', 'fj-picture-host');
    const drawing = window.FileJanitorPicture;
    const hasPicture = picture?.batch_id === lastBatch?.id;
    if (pictureLoadState === 'error' || (!hasPicture && pictureLoadState === 'loaded')) {
      const notice = el(
        'p',
        'fj-empty-copy',
        'The picture of your folder is unavailable. Nothing was changed, and this does not mean the folder is tidy. Retry, or use All files.'
      );
      notice.setAttribute('role', 'alert');
      section.appendChild(notice);
      section.appendChild(button('Retry', 'fj-btn', () => void loadReviewPicture()));
      return section;
    }
    if (!hasPicture || !drawing) {
      const notice = el('p', 'fj-empty-copy', 'Loading your folder…');
      notice.setAttribute('role', 'status');
      section.appendChild(notice);
      return section;
    }
    // R59: nothing waiting anywhere. This is only said of a picture that loaded and
    // has no file in any part of it; an unreadable one never gets here.
    if (pictureIsEmpty()) {
      section.appendChild(tidyState());
      return section;
    }
    const binding = reviewEditBinding();
    const currentPlan = currentReviewPlan();
    const checked = currentPlan ? { ...currentPlan, items: planItems } : undefined;
    const folderName = compactFolderName(lastStatus?.settings?.root_path);
    section.appendChild(
      drawing.renderPicture(document, picture, {
        mapReview: fromMapDepot(),
        folderName,
        editsAvailable: reviewEditsAvailable(),
        more: pictureMore,
        // The plan check names the final file names (R7) and, after a refused
        // press, the files that changed since the person looked (R36).
        plan: checked,
        changedIds: changedMarks,
        // Answers on the loose rows and for one file (R19 to R25). Every one is an
        // existing saved-choice edit; nothing here moves a file.
        destinations: categories,
        filedRoot: lastStatus?.settings?.filing_root_name || 'Filed',
        selectedFile,
        keptRows: keptRows.get(lastBatch.id) || [],
        onInspect: inspectionAction(picture, 'groups'),
        onSelectFile: selectFile,
        onRowChoice: (row, choice) => void answerRow(row, choice, binding),
        onFileChoice: (file, choice) => void answerFile(file, choice, binding),
        onChooseFolder:
          window.FilingFolderChoice && reviewEditsAvailable()
            ? singleFileReview(binding).folder
            : null,
        onForgetExample: example => void editFolderExample(example, 'forget', binding.scope),
        onReviewAgain: kept => void reviewKeptAgain(kept, binding),
        onRetry: file =>
          void submitReviewEdit('retry_files', { candidate_ids: [file.id] }, null, binding),
        // Possible copies and music bundles (R26 to R33): a copy marked for Trash
        // (one file, never a row or a pair), put back, and one choice for a bundle.
        onTrashCopy: file =>
          void submitReviewEdit('mark_trash', { candidate_ids: [file.id] }, null, binding),
        onPutBack: file =>
          void submitReviewEdit('unmark_trash', { candidate_ids: [file.id] }, null, binding),
        onBundleChoice: (bundle, choice) => void answerBundle(bundle, choice, binding),
        onTickFolder: (folder, ticked) =>
          void submitReviewEdit(
            ticked ? 'select_group' : 'deselect_group',
            { group_id: folder.group_id },
            null,
            binding
          ),
        // Leaving (FR 21 to 23, FR 27): a card's tick and its two switches, and one
        // "Send to <receiver>" entry per connection in each row menu.
        onTickLeaving: (card, ticked) =>
          void answerLeaving(card, ticked ? 'send_connection' : 'unsend_connection', binding),
        onKeepLeaving: card => void answerLeaving(card, 'keep_connection', binding),
        onSendLeaving: card => void answerLeaving(card, 'send_connection', binding),
        // The agent's suggestion (FR 42 to 48): asked only on the button, and only
        // with a model set; its card's tick is the one way its files become sends.
        askAgent: suggestionAgentName(),
        asking: askingAgent,
        onAskAgent: () => void askAgentForSuggestion(),
        onTickSuggestion: (card, ticked) =>
          void submitReviewEdit(
            ticked ? 'send_suggested' : 'unsend_suggested',
            { connection_id: card.connection_id },
            null,
            binding
          ),
        onOpenMore: (pickedSection, key) => {
          if (pictureMore?.section === pickedSection && pictureMore?.key === key)
            closePictureMore();
          else void loadPictureFiles(pickedSection, key, 0);
        },
        onMorePage: offset => {
          if (!pictureMore) return;
          if (pictureMore.state === 'error') {
            // The page could not be read against what is on screen; start over
            // from the saved review rather than retrying a stale request.
            pictureMore = null;
            pictureMoreRequest++;
            void loadBatch();
            return;
          }
          void loadPictureFiles(pictureMore.section, pictureMore.key, offset, false);
        },
        onCloseMore: closePictureMore,
        onShowEarlier: () => {
          reviewView = 'all';
          filter = picture.counts.kept ? 'skipped' : '';
          pageOffset = 0;
          void loadBatch();
        }
      })
    );
    const expand = document.getElementById('fileJanitorExpand');
    if (expand) {
      section.className += ' fj-review-layout';
      const preview = drawing.destinationPreview(document, picture, checked, folderName);
      preview.hidden = !previewExpanded;
      section.appendChild(preview);
      expand.hidden = false;
    }
    if (picture.counts.unknown > 0) {
      const unknown = el(
        'p',
        'fj-batch-load-notice',
        'Some files have a saved state this version does not understand. They were not counted as filed. Open All files before continuing.'
      );
      unknown.setAttribute('role', 'alert');
      section.appendChild(unknown);
    }
    return section;
  }

  function reviewTable(candidates = visibleCandidates()) {
    const table = el('table', 'fj-table');
    table.setAttribute('role', 'table');
    table.setAttribute('aria-label', 'Files proposed for filing');

    const head = document.createElement('thead');
    head.setAttribute('role', 'rowgroup');
    const headRow = document.createElement('tr');
    headRow.setAttribute('role', 'row');
    // The select column's header is a screen-reader label, not a select-all:
    // a select-all control on a list that can include Trash decisions is how
    // bulk mistakes happen.
    [
      { label: 'Select', className: 'fj-th-select' },
      { label: 'File' },
      { label: 'Destination' },
      { label: 'Why / Status' },
      { label: 'Actions' }
    ].forEach(column => {
      const cell = el('th', 'fj-th ' + (column.className || ''), column.label);
      cell.setAttribute('scope', 'col');
      cell.setAttribute('role', 'columnheader');
      headRow.appendChild(cell);
    });
    head.appendChild(headRow);
    table.appendChild(head);

    const body = document.createElement('tbody');
    body.className = 'fj-tbody';
    body.setAttribute('role', 'rowgroup');
    const inspect = inspectionAction(candidateInspection, 'all');
    candidates.forEach(candidate => body.appendChild(candidateRow(candidate, inspect)));
    table.appendChild(body);
    return table;
  }

  function updateSelectionSummary() {
    const protectionControl = document.getElementById('fileJanitorCheckProtection');
    if (protectionControl)
      protectionControl.disabled =
        Boolean(protectionReturnRetry) || departingForProtection || busy || !reviewEditsAvailable();
    const settingsProtection = document.getElementById('fileJanitorCheckProtectionSettings');
    if (settingsProtection)
      settingsProtection.disabled =
        !lastBatch ||
        Boolean(protectionReturnRetry) ||
        departingForProtection ||
        busy ||
        !reviewEditsAvailable();
    const model = fileButtonState();
    const node = document.getElementById('fileJanitorSelection');
    if (node) node.textContent = pressNotice || model.note;
    const approve = document.getElementById('fileJanitorApprove');
    if (approve) {
      // R35: the one main button states exactly what pressing it will do, and is
      // disabled until pressing it is safe to offer.
      approve.textContent = model.label;
      approve.disabled = model.disabled;
      approve.setAttribute('aria-disabled', model.disabled ? 'true' : 'false');
      // Point the disabled control at the line that says why, so the reason is
      // available to a screen reader reading the button.
      approve.setAttribute('aria-describedby', 'fileJanitorSelection');
    }
  }

  // The button's state from what is on screen. The label table and every rule about
  // when it may be pressed live in the picture module; this only gathers the facts.
  function fileButtonState() {
    const drawing = window.FileJanitorPicture;
    const saveState =
      draftLoadState === 'saving' || pendingDecisionWrites.size > 0
        ? 'saving'
        : failedDraftEdit
          ? 'failed'
          : draftLoadState === 'error'
            ? 'unavailable'
            : '';
    if (!drawing) return { label: 'Nothing to file', note: '', disabled: true, moves: 0, trash: 0 };
    const currentPlan = currentReviewPlan();
    return drawing.fileButtonModel({
      plan: currentPlan,
      planCurrent: Boolean(currentPlan),
      saveState,
      trashAcknowledged: Boolean(plan) && trashAcknowledgedFor === plan.trash_count,
      editsAvailable:
        batchActionsAvailable() && !busy && !departingForProtection && draftChoicesResolved()
    });
  }

  function batchLoadNotice(hasLastKnownBatch) {
    if (batchLoadState !== 'loading' && batchLoadState !== 'error') return null;
    const failed = batchLoadState === 'error';
    const notice = el(
      'div',
      'fj-batch-load-notice ' + (failed ? 'fj-batch-load-error' : 'fj-batch-loading')
    );
    notice.setAttribute('role', failed ? 'alert' : 'status');
    notice.appendChild(
      el('p', 'fj-batch-load-title', failed ? 'Review unavailable' : 'Loading latest review…')
    );
    notice.appendChild(
      el(
        'p',
        'fj-batch-load-copy',
        failed
          ? hasLastKnownBatch
            ? 'Showing the last known scan. Review actions are disabled until the latest data loads.'
            : 'Ori could not load the review data. This does not mean the folder is empty.'
          : hasLastKnownBatch
            ? 'Last known counts remain visible but cannot be acted on while they refresh.'
            : 'Checking for the latest scan.'
      )
    );
    if (failed) {
      notice.appendChild(button('Retry', 'fj-btn fj-btn-secondary', () => void loadBatch()));
    }
    return notice;
  }

  // renderBatch repaints only the review section, so changing a filter or
  // recording one decision does not rebuild (and re-focus) the whole card.
  function renderBatch() {
    const container = document.getElementById('fileJanitorBatch');
    if (!container) return;
    const focusedReviewControl = document.activeElement;
    const focusedReviewControlID = String(focusedReviewControl?.id || '');
    const restoreSurfaceFocus = surface => {
      // The chooser and shelf controls are retained nodes. A batch refresh
      // temporarily detaches them; keep a keyboard user's exact control.
      if (focusedReviewControl && surface?.contains?.(focusedReviewControl))
        focusedReviewControl.focus({ preventScroll: true });
    };
    const fileFocus = captureFileFocus();
    const scroller = consoleScroller();
    const scrollTop = scroller?.scrollTop;
    clear(container);
    const expand = document.getElementById('fileJanitorExpand');
    if (expand) expand.hidden = true;
    // In the picture, #fileJanitorView-all is the header's button; in All files it
    // is the view switch (the two are never on screen together).
    const headerAllFiles = document.getElementById('fileJanitorView-all');
    if (headerAllFiles && reviewView === 'groups') headerAllFiles.hidden = !lastBatch;
    if (protectionReturnRetry) {
      const retry = button(
        'Retry returning to review',
        'fj-btn fj-btn-secondary',
        () => void restoreProtectionTrip(protectionReturnRetry)
      );
      container.appendChild(
        el(
          'p',
          'fj-protection-copy',
          'Saved choices have not been discarded. Retry the canonical reload before another protection trip.'
        )
      );
      container.appendChild(retry);
    }

    showReturnReview(container);
    restoreSurfaceFocus(returnVisit?.surface?.host);
    const loadNotice = batchLoadNotice(Boolean(lastBatch));
    if (loadNotice) container.appendChild(loadNotice);
    const preview = currentPreview();
    const statusMessage = preview?.batchId
      ? reviewCountLabel(preview.count) + '. Nothing moved.'
      : preview
        ? 'Initial scan finished. No eligible files are ready for review. Nothing moved.'
        : reviewStatusMessage;
    if (statusMessage) {
      const notice = el('p', 'fj-batch-scan-status', statusMessage);
      notice.setAttribute('role', 'status');
      notice.setAttribute('aria-live', 'polite');
      container.appendChild(notice);
    }
    const newerScan = newerScanLine();
    if (newerScan) container.appendChild(newerScan);
    const otherScan = otherScanLine();
    if (otherScan) container.appendChild(otherScan);

    const routing =
      consoleOpen && downloadsReviewRequested() && lastStatus?.downloads_review === 'ready';
    if (routing && lastBatch) {
      renderDestinationReview(container);
      if (focusedReviewControlID.startsWith('fj-route-'))
        document.getElementById(focusedReviewControlID)?.focus({ preventScroll: true });
      return;
    }
    if (
      !routing &&
      consoleOpen &&
      window.FilingStationMethod &&
      lastStatus?.settings?.root_id &&
      reviewView === 'groups'
    ) {
      if (
        methodVisit &&
        (!scopeCurrent(methodVisit.scope) || methodVisit.root !== lastStatus.settings.root_id)
      )
        methodVisit = null;
      if (!methodVisit && !filingMethod() && !lastResults && !busy && !pressing) {
        changeMethod();
        return;
      }
      if (methodVisit) {
        container.appendChild(methodVisit.surface.host);
        restoreSurfaceFocus(methodVisit.surface.host);
        if (headerAllFiles) headerAllFiles.hidden = true;
        return;
      }
      if (!lastResults && filingMethod() !== 'own_folders') container.appendChild(methodControl());
    }
    if (!lastBatch) {
      if (batchLoadState === 'loading' || batchLoadState === 'error') return;
      const empty = el('div', 'fj-empty');
      const folder = compactFolderName(lastStatus?.settings?.root_path);
      const states = {
        no_proposals: {
          title: 'Initial scan complete — no eligible files',
          copy: 'Files may still be settling. Scan again when you choose; nothing moves without your approval.'
        },
        scan_empty: {
          title: lastStatus?.documents_review
            ? 'No new filing candidates'
            : 'Nothing to file. ' + folder + ' is tidy.',
          copy: 'Ori found no new eligible files. No changes were made.'
        },
        completed: {
          title: 'Nothing to file. ' + folder + ' is tidy.',
          copy: 'Every file in the last scan has a recorded result. View History for the file-by-file record.'
        },
        unscanned: {
          title: 'Not scanned in this session',
          copy: 'Scan this folder to look for files to review. Nothing moves without your approval.'
        }
      };
      const state = states[emptyReviewState] || states.unscanned;
      empty.appendChild(el('p', 'fj-empty-title', state.title));
      empty.appendChild(el('p', 'fj-empty-copy', state.copy));
      // A finished or empty scan offers the next step in the state itself (R59).
      if (emptyReviewState === 'scan_empty' || emptyReviewState === 'completed') {
        empty.appendChild(button('Scan now', 'fj-btn fj-btn-secondary', () => void scanNow()));
      }
      if (emptyReviewState === 'completed') {
        empty.appendChild(
          button('View History', 'fj-btn fj-btn-secondary', () => selectTab('history'))
        );
      }
      container.appendChild(empty);
      if (savedBatches.length || savedBatchLoadState === 'error')
        container.appendChild(savedBatchPicker());
      return;
    }

    const protection = protectionStrip();
    if (reviewView === 'groups') {
      // The picture owns the decision summary. All files stays reachable from
      // the header and owns the progress, picker and filters.
      if (shelfVisit && (!scopeCurrent(shelfVisit.scope) || shelfVisit.batch !== lastBatch.id))
        shelfVisit = null;
      if (consoleOpen && filingMethod() === 'own_folders' && window.FilingStationShelves) {
        if (lastResults) return;
        if (!shelfVisit) openShelfPicture();
        if (shelfVisit?.surface) {
          container.appendChild(shelfVisit.surface.host);
          restoreSurfaceFocus(shelfVisit.surface.host);
        }
        return;
      }
      container.appendChild(renderPictureView());
      if (protection) container.appendChild(protection);
      appendReviewFooter(container, focusedReviewControlID);
      if (fileFocus) {
        if (Number.isFinite(scrollTop)) scroller.scrollTop = scrollTop;
        restoreFileFocus(fileFocus);
      }
      // The plan names the files this picture draws. Coming back from All files, or
      // a different list opening, means it was asked about other files: ask again.
      if (planLoadState === 'loaded' && planAskedKey !== planFileIDs().join(',')) schedulePlan();
      return;
    }
    if (protection) container.appendChild(protection);
    if (picture?.batch_id === lastBatch.id && picture.counts?.unknown > 0) {
      const unknown = el(
        'p',
        'fj-batch-load-notice',
        'Some files have a saved state this version does not understand. They were not counted as completed; inspect All files before continuing.'
      );
      unknown.setAttribute('role', 'alert');
      container.appendChild(unknown);
    } else container.appendChild(batchProgress(lastBatch));
    const summary = el('p', 'fj-batch-summary', batchSummaryLine(lastBatch));
    summary.setAttribute('role', 'status');
    summary.setAttribute('aria-live', 'polite');
    container.appendChild(summary);
    container.appendChild(savedBatchPicker());
    container.appendChild(reviewViewSwitch());
    container.appendChild(filterBar());

    const rows = visibleCandidates();
    if (rows.length === 0) {
      const summaryData = lastBatch.summary || {};
      let emptyCopy = 'No files match this filter.';
      if (!filter && lastBatch.state === 'resolved') {
        const problems = (summaryData.failed || 0) + (summaryData.stale || 0);
        emptyCopy = problems
          ? 'No files are waiting, but ' +
            formatCount(problems) +
            (problems === 1 ? ' problem still needs attention.' : ' problems still need attention.')
          : summaryData.total
            ? 'Review complete. Every file has a recorded result.'
            : 'Scan complete. No files needed filing.';
      }
      container.appendChild(el('p', 'fj-empty-copy', emptyCopy));
    } else {
      const scroller = el('div', 'fj-table-scroll');
      scroller.appendChild(reviewTable());
      container.appendChild(scroller);
    }
    const pageControls = pager();
    if (pageControls) container.appendChild(pageControls);

    appendReviewFooter(container, focusedReviewControlID);
  }

  function appendReviewFooter(container, focusedReviewControlID) {
    const footer = el('div', 'fj-footer');
    if (fromMapDepot() && reviewView === 'groups') {
      const outcome = window.FileJanitorPicture?.reviewOutcome(picture, currentReviewPlan());
      if (outcome) footer.appendChild(el('p', 'fj-footer-outcome', outcome.summary));
    } else if (reviewView === 'groups' && picture?.loose.some(row => row.loose_count > 0))
      footer.appendChild(
        el('p', 'fj-footer-note', 'Files without a decision stay where they are.')
      );
    const selection = el('p', 'fj-selection');
    selection.id = 'fileJanitorSelection';
    selection.setAttribute('role', 'status');
    selection.setAttribute('aria-live', 'polite');
    footer.appendChild(selection);
    if (draftEnabled) footer.appendChild(draftSaveStatus());

    // R37: files marked for Trash need their own tick, naming the count, before the
    // button works. It is never ticked by Ori and is cleared when the count changes.
    const model = fileButtonState();
    if (model.needsTrashTick && planMatchesDraft()) {
      const ack = el('label', 'fj-trash-ack');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = 'fileJanitorTrashAck';
      box.checked = trashAcknowledgedFor === plan.trash_count;
      const askedFor = plan.trash_count;
      box.addEventListener('change', () => {
        trashAcknowledgedFor = box.checked ? askedFor : 0;
        updateSelectionSummary();
      });
      ack.appendChild(box);
      const ackText = el(
        'span',
        'fj-trash-ack-text',
        window.FileJanitorPicture.trashTickLabel(askedFor)
      );
      ackText.id = 'fileJanitorTrashAckText';
      ack.appendChild(ackText);
      footer.appendChild(ack);
    }
    // More than one press can file (R39). Unticking a folder is the way out; when
    // no single folder brings it under the limit, starting from nothing is.
    if (draftEnabled && currentReviewPlan()?.over_limit)
      footer.appendChild(
        button('Untick everything', 'fj-btn fj-btn-secondary', reviewEditCallback('clear_all'))
      );
    if (planLoadState === 'error')
      footer.appendChild(button('Check again', 'fj-btn fj-btn-secondary', () => void loadBatch()));
    const approve = button(
      model.label,
      'fj-btn fj-btn-primary' + (model.trash > 0 ? ' fj-btn-destructive' : ''),
      () => void pressFile()
    );
    approve.id = 'fileJanitorApprove';
    footer.appendChild(approve);
    container.appendChild(footer);

    updateSelectionSummary();
    // The plan check redraws after the person acted, so focus has to come back to
    // whatever they were on: a folder tick, an "and N more" control, the Trash tick
    // or the main button as much as a table control.
    if (
      /^fileJanitor(?:(?:Select|Category|FileDetailsToggle|Trash|Skip|Group|Folder|More|RowMenu|BundleMenu|ReviewAgain|Retry|Inspect|KeepLeaving|SendLeaving)-|Approve$|TrashAck$|ShowEarlier$|Picture$|Jump(?:Filed|Loose|Trash)$|(?:Filed|Loose|Trash)Title$)/.test(
        focusedReviewControlID
      )
    ) {
      document.getElementById(focusedReviewControlID)?.focus?.();
    }
  }

  // ------------------------------------------------------------------ the press

  // One press files exactly the plan on screen, or nothing (R36). The request quotes
  // the saved choices, the plan's digest and the Trash tick; the server works the
  // plan out again, and if it differs in any way nothing moves and the fresh plan
  // comes back. A retry key makes pressing twice, or retrying after a lost
  // connection, report the first result instead of filing again (R41).
  async function pressFile() {
    const id = wsId();
    const model = fileButtonState();
    if (
      !id ||
      !lastBatch ||
      !planMatchesDraft() ||
      model.disabled ||
      busy ||
      disposed ||
      departingForProtection ||
      batchLoadState !== 'loaded'
    )
      return;
    const scope = requestScope();
    const batchId = lastBatch.id;
    const epoch = approvalGeneration;
    const pressed = plan;
    // The key belongs to this exact plan. A press whose answer was lost reuses it;
    // any other plan gets a new one.
    if (!pendingPress || pendingPress.digest !== pressed.plan_digest)
      pendingPress = { digest: pressed.plan_digest, key: newClientKey() };
    const press = pendingPress;
    busy = true;
    pressing = true;
    showError('');
    pressNotice = '';
    lastResults = null;
    markRemovedSeen();
    updateSelectionSummary();
    const control = document.getElementById('fileJanitorApprove');
    if (control) control.textContent = 'Filing…';
    try {
      const response = await fetch(
        apiBase(id) + '/batches/' + encodeURIComponent(batchId) + '/file',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expected_revision: pressed.revision,
            expected_group_revision: pressed.group_revision,
            plan_digest: pressed.plan_digest,
            trash_acknowledged: pressed.trash_count > 0 ? trashAcknowledgedFor : 0,
            client_key: press.key
          })
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!scopeCurrent(scope) || lastBatch?.id !== batchId || epoch !== approvalGeneration) return;
      if (!response.ok) {
        const apiError = body.error || body;
        const code = apiError?.code || '';
        if (code === 'plan_changed' || code === 'trash_not_acknowledged') {
          // Nothing moved. Redraw from what is true now and say which files changed.
          pendingPress = null;
          trashAcknowledgedFor = 0;
          const fresh = apiError.details?.plan;
          changedMarks = new Set();
          lookedNames = new Map(
            Object.entries(planItems).map(([key, item]) => [key, item.final_name])
          );
          for (const gone of fresh?.changed?.items || []) changedMarks.add(gone.candidate_id);
          pressNotice =
            code === 'plan_changed'
              ? 'The folder changed since you looked. Nothing was filed. Look at the picture, then press File again.'
              : 'Files are going to the Trash and that was not confirmed. Nothing was filed.';
          resetPlanKeepingMarks();
          await loadBatch();
          return;
        }
        // A refusal that is not about the plan (the review moved, too large, or
        // unavailable) states itself and the review is read again; nothing was
        // filed. A review that moved is a different plan, so its key is dropped.
        if (code === 'review_conflict') pendingPress = null;
        throw new Error((apiError && apiError.message) || 'Ori could not file these files.');
      }
      const result = body.filing || {};
      pendingPress = null;
      trashAcknowledgedFor = 0;
      // Reload first so the picture reflects the new states, then report the
      // outcome beneath it. History gains the entries this press just wrote.
      await loadBatch();
      if (!scopeCurrent(scope)) return;
      await showReceipt(scope, result);
      await loadHistory();
    } catch (error) {
      if (!scopeCurrent(scope)) return;
      // The answer was lost or refused. The key is kept: pressing again reports the
      // first result if the press did go through, and files once if it did not.
      showError(error.message || 'Ori could not file these files.');
      await loadBatch();
    } finally {
      pressing = false;
      if (scopeCurrent(scope)) {
        busy = false;
        updateSelectionSummary();
      }
    }
  }

  // A fresh key for one press: random, URL-safe, 16 to 128 characters.
  function newClientKey() {
    const bytes = new Uint8Array(18);
    (window.crypto || globalThis.crypto).getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  // After a refused press the plan is asked for again, but what the person was told
  // about the refusal (the marks, the notice) must survive that.
  function resetPlanKeepingMarks() {
    const marks = changedMarks;
    const looked = lookedNames;
    const notice = pressNotice;
    resetPlan();
    changedMarks = marks;
    lookedNames = looked;
    pressNotice = notice;
  }

  // ------------------------------------------------------------- privacy & settings

  // privacyLine states what Ori reads, in the card itself rather than behind a
  // settings link. A user should never have to go looking to find out whether
  // their files are being read.
  function privacyLine(status) {
    const privacy = (status && status.privacy) || {};
    const wrap = el('div', 'fj-privacy');
    wrap.id = 'fileJanitorPrivacy';

    const mark = el('span', 'fj-privacy-mark', privacy.leaves_device ? '↗' : '⌂');
    mark.setAttribute('aria-hidden', 'true');
    wrap.appendChild(mark);

    const text = el('span', 'fj-privacy-text');
    text.appendChild(el('span', 'fj-privacy-headline', privacy.headline || ''));
    if (privacy.detail) text.appendChild(el('span', 'fj-privacy-detail', ' ' + privacy.detail));
    wrap.appendChild(text);

    // A configured-but-unconfirmed provider is the one state where something
    // is pending on the user, so it gets the action rather than a note.
    if (privacy.consent_required) {
      wrap.appendChild(
        button(
          'Confirm ' + (privacy.provider || 'provider'),
          'fj-btn fj-btn-quiet',
          () => void grantConsent(privacy.provider)
        )
      );
    }
    return wrap;
  }

  const CONTENT_MODES = [
    {
      id: 'metadata_only',
      label: 'Names and file details only',
      help: 'Ori never opens your files. This is the default.'
    },
    {
      id: 'local_model',
      label: 'Also read a little text, on this device',
      help: 'For files Ori cannot place, it may read the first few kilobytes of plain text documents. Nothing leaves this device.'
    },
    {
      id: 'cloud_model',
      label: 'Also read a little text, using a cloud provider',
      help: 'Short extracts from plain text documents are sent to the provider you configure. Ori asks you to confirm before anything is sent.'
    }
  ];

  function renderSettings() {
    const host = document.getElementById('fileJanitorSettingsHost');
    if (!host) return;
    clear(host);
    if (!settingsOpen) return;

    const settings = (lastStatus && lastStatus.settings) || {};
    const panel = el('section', 'fj-settings');
    panel.setAttribute('aria-labelledby', 'fileJanitorSettingsTitle');
    const title = el('h3', 'fj-settings-title', 'Settings');
    title.id = 'fileJanitorSettingsTitle';
    panel.appendChild(title);
    if (window.FilingStationMethod && consoleOpen && settings.root_id)
      panel.appendChild(methodControl());
    if (consoleOpen && settings.filing_method && window.FilingStationShelves?.placementSettings)
      panel.appendChild(
        window.FilingStationShelves.placementSettings(document, apiBase(wsId()), () => {
          shelfVisit = null;
          void loadBatch();
        })
      );

    // Daily catch-up time.
    const timeRow = el('div', 'fj-setting');
    const timeLabel = el('label', 'fj-label', 'Daily catch-up time');
    timeLabel.setAttribute('for', 'fileJanitorDailyTime');
    const timeInput = document.createElement('input');
    timeInput.type = 'time';
    timeInput.id = 'fileJanitorDailyTime';
    timeInput.className = 'fj-input fj-input-time';
    timeInput.value = settings.daily_scan_local_time || '09:00';
    timeInput.addEventListener('change', () => {
      void saveSettings({ daily_scan_local_time: timeInput.value });
    });
    timeRow.appendChild(timeLabel);
    timeRow.appendChild(timeInput);
    timeRow.appendChild(el('p', 'fj-setting-help', 'Shown in your local time.'));
    panel.appendChild(timeRow);

    // Content inspection, with each option's consequence spelled out.
    const contentRow = el('fieldset', 'fj-setting fj-setting-content');
    const legend = el('legend', 'fj-label', 'What Ori may read');
    contentRow.appendChild(legend);
    const currentMode = settings.content_mode || 'metadata_only';
    CONTENT_MODES.forEach(mode => {
      const option = el('label', 'fj-radio');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'fileJanitorContentMode';
      input.value = mode.id;
      input.checked = currentMode === mode.id;
      input.addEventListener('change', () => {
        if (input.checked) void saveSettings({ content_mode: mode.id });
      });
      option.appendChild(input);
      option.appendChild(el('span', 'fj-radio-label', mode.label));
      option.appendChild(el('span', 'fj-radio-help', mode.help));
      contentRow.appendChild(option);
    });
    panel.appendChild(contentRow);

    // How it is working: the folder in use, whether the watcher is running, and
    // every readiness check with its repair. Settings is where a user goes when
    // something seems wrong, so the diagnosis belongs here and not only on the
    // Review tab they may never reach (FR-58, FR-112).
    const health = el('div', 'fj-setting fj-setting-health');
    health.appendChild(el('h4', 'fj-setting-heading', 'How it is working'));
    const folderLine = el('p', 'fj-setting-help');
    folderLine.textContent = settings.root_path
      ? 'Managing ' + safeName(settings.root_path)
      : 'No folder chosen yet.';
    health.appendChild(folderLine);
    health.appendChild(
      el(
        'p',
        'fj-setting-help',
        manualScansOnly(settings)
          ? 'Ready · Manual scans. Watching and daily scans are off.'
          : settings.paused
            ? 'Automatic scanning is paused. You can still scan on demand.'
            : 'Watching this folder, with a daily catch-up.'
      )
    );
    health.appendChild(readinessRows(lastStatus));
    const repair = repairAction(lastStatus);
    if (repair) health.appendChild(repair);
    panel.appendChild(health);

    connectionSections().forEach(section => panel.appendChild(section));

    const protectionSection = protectionSettings();
    if (protectionSection) panel.appendChild(protectionSection);

    panel.appendChild(curatorSection());

    // Folder actions. Relink and revoke are grouped away from the rest and
    // labelled by what they do to the user's access, not by verb.
    const actions = el('div', 'fj-settings-actions');
    actions.appendChild(
      button('Run a test scan', 'fj-btn fj-btn-secondary', () => void testScan())
    );
    actions.appendChild(
      button('Reset skipped files', 'fj-btn fj-btn-secondary', () => void resetSkipped())
    );
    actions.appendChild(
      button('Choose a different folder', 'fj-btn fj-btn-secondary', () => void relink())
    );
    actions.appendChild(
      button(
        'Stop using this folder',
        'fj-btn fj-btn-secondary fj-btn-destructive',
        () => void revoke()
      )
    );
    panel.appendChild(actions);
    panel.appendChild(removalSection());

    const status = el('p', 'fj-settings-status', settingsMessage);
    status.id = 'fileJanitorSettingsStatus';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    panel.appendChild(status);

    host.appendChild(panel);
  }

  // ------------------------------------------------------------ connections
  //
  // "Sends to" and "Receives from": the one-way connections that let this
  // workspace's Filing send reviewed files to another workspace's folder. The
  // drawing lives in file-janitor-connections.js; this owns the state and every
  // request. A request names the other workspace or the connection by ID, never a
  // folder: the server works out both folders itself.
  let connections = null; // the last /connections answer for this workspace
  let connectionsLoadState = 'idle'; // idle | loading | ready | error
  let connectionsWorkspace = '';
  let connectCard = null; // { receiverId, kinds: [ids], error } while the card is open
  let connectionBusy = ''; // '' | 'connect' | the connection id being turned off
  let connectAfterLoad = false; // a review row asked for the connect step before the list loaded

  function resetConnections() {
    connections = null;
    connectionsLoadState = 'idle';
    connectionsWorkspace = '';
    connectCard = null;
    connectionBusy = '';
    connectAfterLoad = false;
  }

  // connectionAgentName is the agent named on the connect card, only when the
  // agent can suggest sends: Filing uses a model and an agent helps here (FR 42).
  function connectionAgentName() {
    const settings = (lastStatus && lastStatus.settings) || {};
    const guidance = lastStatus && lastStatus.guidance;
    const usesModel = settings.content_mode && settings.content_mode !== 'metadata_only';
    if (!usesModel || !guidance || !guidance.available) return '';
    return guidance.agent_name || 'The Curator';
  }

  function connectionSections() {
    const drawing = window.FileJanitorConnections;
    const settings = (lastStatus && lastStatus.settings) || {};
    if (!drawing || !settings.root_path) return [];
    const id = wsId();
    if (connectionsWorkspace !== id) {
      resetConnections();
      connectionsWorkspace = id;
    }
    if (connectionsLoadState === 'idle') void loadConnections();
    if (connectionsLoadState !== 'ready') {
      const section = el('div', 'fj-setting fj-setting-sends');
      section.appendChild(el('h4', 'fj-setting-heading', 'Sends to'));
      section.appendChild(
        el(
          'p',
          'fj-setting-help',
          connectionsLoadState === 'error'
            ? 'Ori could not read which workspaces this one sends to. Close Settings and open it again.'
            : 'Reading which workspaces this one sends to…'
        )
      );
      return [section];
    }
    const ctx = {
      card: connectCard,
      busyId: connectionBusy,
      agentName: connectionAgentName(),
      onConnectStart: startConnect,
      onConnectCancel: cancelConnect,
      onReceiverChange: changeConnectReceiver,
      onKindToggle: toggleConnectKind,
      onConnectAllow: (receiverId, kinds) => void allowConnect(receiverId, kinds),
      onTurnOff: view => void turnOffConnection(view)
    };
    const out = [drawing.renderSendsTo(document, connections, ctx)];
    const receives = drawing.renderReceivesFrom(document, connections, ctx);
    if (receives) out.push(receives);
    return out;
  }

  async function connectionRequest(path, options) {
    const id = wsId();
    const response = await fetch(apiBase(id) + '/connections' + (path || ''), options);
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.connections) {
      const apiError = body.error || body;
      const error = new Error(
        (apiError && apiError.message) || 'Ori could not change this connection.'
      );
      error.refused = apiError && apiError.code === 'connection_refused';
      throw error;
    }
    return body.connections;
  }

  async function loadConnections() {
    const id = wsId();
    if (!id) return;
    connectionsLoadState = 'loading';
    try {
      const loaded = await connectionRequest('', { method: 'GET' });
      if (wsId() !== id) return;
      connections = loaded;
      connectionsLoadState = 'ready';
      if (connectAfterLoad) {
        connectAfterLoad = false;
        openConnectStep();
      }
    } catch {
      if (wsId() !== id) return;
      connectionsLoadState = 'error';
    }
    if (settingsOpen) renderSettings();
  }

  // openConnectStep opens the connect card, from Settings or from a review
  // row's "Send to another workspace…" (FR 4).
  function openConnectStep() {
    const receivers = (connections && connections.receivers) || [];
    const first = receivers.find(option => !option.refusal) || receivers[0];
    const drawing = window.FileJanitorConnections;
    connectCard = {
      receiverId: first ? first.workspace_id : '',
      kinds: first && drawing ? drawing.preTicked(first) : [],
      error: ''
    };
  }

  function startConnect() {
    openConnectStep();
    renderSettings();
    document.getElementById('fileJanitorConnectTitle')?.focus?.();
  }

  function cancelConnect() {
    connectCard = null;
    renderSettings();
    document.getElementById('fileJanitorConnectStart')?.focus?.();
  }

  function changeConnectReceiver(receiverId) {
    const receiver = ((connections && connections.receivers) || []).find(
      option => option.workspace_id === receiverId
    );
    const drawing = window.FileJanitorConnections;
    connectCard = {
      receiverId,
      kinds: receiver && drawing ? drawing.preTicked(receiver) : [],
      error: ''
    };
    renderSettings();
    document.getElementById('fileJanitorConnectReceiver')?.focus?.();
  }

  function toggleConnectKind(kind, checked) {
    if (!connectCard) return;
    const kinds = new Set(connectCard.kinds || []);
    if (checked) kinds.add(kind);
    else kinds.delete(kind);
    connectCard = { ...connectCard, kinds: [...kinds], error: '' };
    renderSettings();
    document.getElementById('fileJanitorConnectKind-' + kind)?.focus?.();
  }

  async function allowConnect(receiverId, kinds) {
    if (connectionBusy || !connectCard) return;
    connectionBusy = 'connect';
    renderSettings();
    try {
      connections = await connectionRequest('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ receiver_workspace_id: receiverId, kinds })
      });
      connectCard = null;
      connectionBusy = '';
      const view = (connections.sends_to || []).find(
        item => item.receiver_workspace_id === receiverId
      );
      const name = view ? view.receiver_name : 'that workspace';
      renderSettings();
      setSettingsMessage(
        `On. ${name} can now receive files, and each send waits for you on Review.`
      );
      announce(`Sends to ${name} is on.`);
      // The review's picture and plan depend on which connections are on.
      void loadBatch();
    } catch (error) {
      connectionBusy = '';
      if (connectCard) connectCard = { ...connectCard, error: error.message };
      renderSettings();
      setSettingsMessage(error.message);
    }
  }

  async function turnOffConnection(view) {
    if (connectionBusy || !view || !view.id) return;
    connectionBusy = view.id;
    renderSettings();
    try {
      connections = await connectionRequest('/' + encodeURIComponent(view.id) + '/turn-off', {
        method: 'POST'
      });
      connectionBusy = '';
      renderSettings();
      const sending = view.sender_workspace_id === wsId();
      const message = sending
        ? `Turned off. Nothing more goes to ${view.receiver_name}; files already sent stay there.`
        : `Turned off. ${view.sender_name} can no longer send files here; files already sent stay here.`;
      setSettingsMessage(message);
      announce(message);
      // Review must not keep drawing a Leaving card for a connection that is off.
      void loadBatch();
    } catch (error) {
      connectionBusy = '';
      renderSettings();
      setSettingsMessage(error.message);
    }
  }

  // The removal confirmation, kept in state so the section can render either
  // the entry point or the confirmation itself. It holds the server's summary,
  // never a locally composed description of what removal will do.
  let removalSummary = null;
  let removalConfirming = false;
  let removalCompanionChecked = false;

  // removalSection renders **Remove File Janitor** and, once pressed, the
  // confirmation built from the server's dry run.
  //
  // The confirmation is a step inside Settings rather than a second modal: the
  // console is already the one active dialog, and a dialog on top of it would
  // put the destructive question above the context that explains it (FR-112,
  // FR-119).
  function removalSection() {
    const section = el('div', 'fj-setting fj-setting-removal');
    section.appendChild(el('h4', 'fj-setting-heading', 'Remove Filing'));

    if (!removalConfirming) {
      section.appendChild(
        el(
          'p',
          'fj-setting-help',
          'Stops managing this folder and removes Filing from this workspace. ' +
            'Your files are not moved or deleted.'
        )
      );
      const start = button(
        'Remove Filing',
        'fj-btn fj-btn-secondary fj-btn-destructive',
        () => void beginRemoval()
      );
      start.id = 'fileJanitorRemove';
      section.appendChild(start);
      return section;
    }

    const summary = removalSummary || {};
    const confirmation = el('div', 'fj-removal-confirm');
    confirmation.setAttribute('role', 'group');
    confirmation.setAttribute('aria-label', 'Confirm removing Filing');

    // Name the folder. A confirmation the user cannot evaluate is not one.
    confirmation.appendChild(
      el(
        'p',
        'fj-removal-lead',
        summary.managed_folder
          ? 'Ori will stop managing ' + safeName(summary.managed_folder) + '.'
          : 'Ori will remove Filing from this workspace.'
      )
    );

    const consequences = el('ul', 'fj-disclosure-list');
    (summary.stops_automation || []).forEach(line =>
      consequences.appendChild(el('li', 'fj-disclosure-item', 'Stops: ' + line))
    );
    consequences.appendChild(
      el('li', 'fj-disclosure-item', 'Ori gives up its access to the folder.')
    );
    // The single most important sentence in the dialog.
    consequences.appendChild(
      el(
        'li',
        'fj-disclosure-item',
        'No files are moved, renamed, deleted, or restored. Your folder is left exactly as it is.'
      )
    );
    (summary.retained_audit || []).forEach(line =>
      consequences.appendChild(el('li', 'fj-disclosure-item', 'Kept: ' + line))
    );
    if ((summary.kept_shared || summary.shared || []).length > 0) {
      consequences.appendChild(
        el(
          'li',
          'fj-disclosure-item',
          'Anything shared with another feature stays available to it.'
        )
      );
    }
    confirmation.appendChild(consequences);

    // The companion is a separate decision, presented as one.
    if (summary.companion && summary.companion.removable) {
      const label = el('label', 'fj-removal-companion');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = 'fileJanitorRemoveCompanion';
      box.checked = removalCompanionChecked;
      box.addEventListener('change', () => {
        removalCompanionChecked = box.checked;
      });
      label.appendChild(box);
      label.appendChild(el('span', '', ' Also remove the Curator agent from this workspace'));
      confirmation.appendChild(label);
    } else if (summary.companion) {
      confirmation.appendChild(
        el('p', 'fj-setting-help', summary.companion.reason || 'The Curator agent is left alone.')
      );
    }

    const buttons = el('div', 'fj-settings-actions');
    const confirm = button(
      'Remove Filing',
      'fj-btn fj-btn-destructive',
      () => void completeRemoval()
    );
    confirm.id = 'fileJanitorRemoveConfirm';
    const cancel = button('Keep Filing', 'fj-btn fj-btn-secondary', () => {
      removalConfirming = false;
      removalSummary = null;
      removalCompanionChecked = false;
      setSettingsMessage('');
      renderSettings();
    });
    cancel.id = 'fileJanitorRemoveCancel';
    buttons.appendChild(cancel);
    buttons.appendChild(confirm);
    confirmation.appendChild(buttons);

    section.appendChild(confirmation);
    return section;
  }

  // beginRemoval asks the server what removal would do, and shows that.
  //
  // The description is fetched rather than written here so it states what will
  // happen to THIS workspace — which folder, what stops, what is kept. Copy
  // composed in the browser cannot know, and would drift from the behavior it
  // claims to describe (FR-24, FR-25).
  async function beginRemoval() {
    const id = wsId();
    if (!id || busy) return;
    busy = true;
    setSettingsMessage('');
    try {
      const response = await fetch(
        '/api/workspaces/' + encodeURIComponent(id) + '/capabilities/file-janitor/removal'
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.message || 'Ori could not describe what removing this would do.');
      }
      removalSummary = body.removal || {};
      removalConfirming = true;
      removalCompanionChecked = false;
      renderSettings();
    } catch (error) {
      setSettingsMessage(error.message || 'Ori could not describe what removing this would do.');
    } finally {
      busy = false;
    }
  }

  async function completeRemoval() {
    const id = wsId();
    if (!id || busy) return;
    busy = true;
    setSettingsMessage('Removing Filing…');
    try {
      const response = await fetch(
        '/api/workspaces/' + encodeURIComponent(id) + '/capabilities/file-janitor',
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ remove_companion: removalCompanionChecked })
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.message || 'Ori could not remove Filing.');
      }
      removalConfirming = false;
      removalSummary = null;
      removalCompanionChecked = false;

      // The console is showing a capability this workspace no longer has, so
      // it closes rather than lingering over controls that would now fail. The
      // catalog reload is what makes the station and the card disappear and the
      // capability offer itself again as Available (FR-24, FR-10).
      close();
      lastStatus = { applies: false };
      render(lastStatus);
      const catalog = typeof window === 'undefined' ? null : window.WorkspaceCapabilities;
      if (catalog && typeof catalog.reload === 'function') await catalog.reload();
    } catch (error) {
      setSettingsMessage(error.message || 'Ori could not remove Filing.');
      renderSettings();
    } finally {
      busy = false;
    }
  }

  // curatorSection reports whether the optional Curator is present and offers
  // to add one if not.
  //
  // The Curator is optional by design: File Janitor works fully without it, so
  // this states that plainly rather than presenting the agent as something
  // missing. The server verifies the install's actual current attachment — a
  // stale resource or an agent's display name is not evidence of guidance.
  function curatorSection() {
    const section = el('div', 'fj-setting fj-setting-curator');
    section.appendChild(el('h4', 'fj-setting-heading', 'Curator'));

    const guidance = lastStatus?.guidance;
    if (guidance?.available) {
      section.appendChild(
        el(
          'p',
          'fj-setting-help',
          `${guidance.agent_name || 'A Curator'} is helping in this workspace. It explains proposals and answers questions; ` +
            'it cannot approve, move, or delete anything. Built-in filing and backup guidance is available. ' +
            'This is product advice, not an enabled user skill or permission to act.'
        )
      );
      return section;
    }

    section.appendChild(
      el(
        'p',
        'fj-setting-help',
        'No Curator in this workspace. Filing works fully without one — a Curator only ' +
          'helps you understand what is proposed, and can never act on your files.'
      )
    );
    if (guidance?.candidates?.length) {
      section.appendChild(
        el(
          'p',
          'fj-setting-help',
          'Ori could not verify a companion association. Choose an existing agent explicitly or add a Curator; no shared instructions or tools will change.'
        )
      );
      const label = el('label', 'fj-setting-help', 'Existing workspace agent');
      label.htmlFor = 'fileJanitorCuratorCandidate';
      const select = el('select', 'fj-select');
      select.id = 'fileJanitorCuratorCandidate';
      for (const candidate of guidance.candidates) {
        const option = el('option', '', candidate.name);
        option.value = candidate.id;
        select.appendChild(option);
      }
      const associate = button(
        'Use as Curator',
        'fj-btn fj-btn-secondary',
        () => void addCurator(select.value)
      );
      associate.id = 'fileJanitorAssociateCurator';
      section.appendChild(label);
      section.appendChild(select);
      section.appendChild(associate);
    }
    const add = button('Add a Curator', 'fj-btn fj-btn-secondary', () => void addCurator());
    add.id = 'fileJanitorAddCurator';
    section.appendChild(add);
    return section;
  }

  async function addCurator(instanceId = '') {
    const id = wsId();
    if (!id || busy) return;
    busy = true;
    setSettingsMessage('Adding a Curator\u2026');
    try {
      const response = await fetch(
        '/api/workspaces/' + encodeURIComponent(id) + '/capabilities/file-janitor/companion',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          ...(instanceId ? { body: JSON.stringify({ agent_instance_id: instanceId }) } : {})
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(
          body.message || (body.error && body.error.message) || 'Ori could not add a Curator.'
        );
      }
      setSettingsMessage(
        body.already_present
          ? 'A Curator is already helping here.'
          : 'Added ' + safeName(body.display_name || 'a Curator') + '.'
      );
      const catalog = typeof window === 'undefined' ? null : window.WorkspaceCapabilities;
      if (catalog && typeof catalog.reload === 'function') await catalog.reload();
      await refresh();
      renderSettings();
    } catch (error) {
      setSettingsMessage(error.message || 'Ori could not add a Curator.');
    } finally {
      busy = false;
    }
  }

  function setSettingsMessage(message) {
    settingsMessage = message || '';
    const node = document.getElementById('fileJanitorSettingsStatus');
    if (node) node.textContent = settingsMessage;
  }

  async function saveSettings(patch) {
    const id = wsId();
    if (!id) return;
    setSettingsMessage('Saving…');
    try {
      const response = await fetch(apiBase(id) + '/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = body.error || body;
        throw new Error((apiError && apiError.message) || 'Ori could not save that.');
      }
      render(body.status);
      settingsOpen = true;
      renderSettings();
      setSettingsMessage('Saved.');
      await loadBatch();
    } catch (error) {
      setSettingsMessage(error.message || 'Ori could not save that.');
    }
  }

  async function grantConsent(provider) {
    const id = wsId();
    if (!id) return;
    try {
      const response = await fetch(apiBase(id) + '/content-consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = body.error || body;
        throw new Error((apiError && apiError.message) || 'Ori could not record that.');
      }
      render(body.status);
    } catch (error) {
      showError(error.message || 'Ori could not record that.');
    }
  }

  async function testScan() {
    const id = wsId();
    if (!id) return;
    setSettingsMessage('Checking…');
    try {
      const response = await fetch(apiBase(id) + '/test-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error('The test scan could not run.');
      const report = body.report || {};
      // A test scan is a check, and says so: it changes nothing.
      setSettingsMessage(
        report.eligible_count +
          (report.eligible_count === 1 ? ' file would be proposed' : ' files would be proposed') +
          (report.ineligible_count ? ', ' + report.ineligible_count + ' skipped' : '') +
          '. Nothing was changed.'
      );
    } catch (error) {
      setSettingsMessage(error.message || 'The test scan could not run.');
    }
  }

  async function resetSkipped() {
    const id = wsId();
    if (!id) return;
    setSettingsMessage('Resetting…');
    try {
      const response = await fetch(apiBase(id) + '/skipped/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (!response.ok) throw new Error('Ori could not reset those.');
      setSettingsMessage('Previously skipped files can be proposed again.');
      await loadBatch();
    } catch (error) {
      setSettingsMessage(error.message || 'Ori could not reset those.');
    }
  }

  async function relink() {
    const id = wsId();
    if (!id) return;
    setSettingsMessage('');
    let picked = '';
    try {
      const response = await fetch('/api/folder-picker/select-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Choose a different folder to file' })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success)
        throw new Error(result.error || 'Folder picker unavailable');
      if (!result.selected || !result.path) return;
      picked = result.path;
    } catch (error) {
      setSettingsMessage(error.message || 'Could not open the folder picker.');
      return;
    }

    setSettingsMessage('Switching folders…');
    try {
      const response = await fetch(apiBase(id) + '/relink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: picked })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = body.error || body;
        throw new Error((apiError && apiError.message) || 'Ori could not change the folder.');
      }
      render(body.status);
      settingsOpen = true;
      renderSettings();
      setSettingsMessage(
        'Now tidying the new folder. Anything waiting for review from the old one was cleared.'
      );
      await loadBatch();
    } catch (error) {
      setSettingsMessage(error.message || 'Ori could not change the folder.');
    }
  }

  // revoke is destructive to access, not to files, and the confirmation says
  // exactly that so the user is not left guessing what they are about to lose.
  async function revoke() {
    const id = wsId();
    if (!id) return;
    if (!revokeConfirmed) {
      revokeConfirmed = true;
      setSettingsMessage(
        'This disconnects the folder: Ori stops watching and scanning it. Your files stay exactly where they are, ' +
          'and your history is kept. Choose "Stop using this folder" again to confirm.'
      );
      return;
    }
    revokeConfirmed = false;
    setSettingsMessage('Disconnecting…');
    try {
      const response = await fetch(apiBase(id) + '/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = body.error || body;
        throw new Error((apiError && apiError.message) || 'Ori could not disconnect the folder.');
      }
      settingsOpen = false;
      render(body.status);
    } catch (error) {
      setSettingsMessage(error.message || 'Ori could not disconnect the folder.');
    }
  }

  // ------------------------------------------------------------------ history

  const HISTORY_FILTERS = [
    { id: '', label: 'All' },
    { id: 'move', label: 'Filed', query: 'operation=move' },
    { id: 'trash', label: 'Trashed', query: 'operation=trash' },
    { id: 'undoable', label: 'Can undo', query: 'undoable=true' }
  ];

  function historyLine(action) {
    const entry = el('li', 'fj-history-item fj-history-' + (action.result || 'failed'));

    const mark = el('span', 'fj-results-mark', RESULT_MARKS[action.result] || '!');
    mark.setAttribute('aria-hidden', 'true');
    entry.appendChild(mark);
    entry.appendChild(el('span', 'fj-history-name', displayName(action)));

    // A send has no destination inside this folder: it says which workspace.
    const receiver =
      action.operation === 'send'
        ? historyReceivers[action.send?.receiver_workspace_id] || 'another workspace'
        : '';
    const what =
      action.operation === 'trash'
        ? action.result === 'applied'
          ? ' — moved to Trash'
          : ' — not removed'
        : action.operation === 'send'
          ? action.result === 'applied'
            ? ' — sent to ' + receiver
            : ' — not sent'
          : action.result === 'applied'
            ? ' — filed to ' + (action.destination_relative || '')
            : ' — not moved';
    entry.appendChild(el('span', 'fj-history-what', what));

    if (action.undo === 'undone') {
      entry.appendChild(el('span', 'fj-history-undone', ' · put back'));
    }
    if (action.error_summary) {
      entry.appendChild(el('span', 'fj-history-message', ' ' + action.error_summary));
    }
    if (action.undo_error) {
      entry.appendChild(el('span', 'fj-history-message', ' ' + action.undo_error));
    }

    // Undo is offered only where the server says it is still possible, and the
    // label names the actual reversal rather than a generic "undo".
    if (action.operation === 'send' && action.result === 'applied' && action.undo !== 'undone') {
      // A send is put back with both folders held: from the receipt's Undo all,
      // or from the receiving workspace's "Undo this send".
      entry.appendChild(el('span', 'fj-muted', ' Put back from the receipt, or from ' + receiver));
    } else if (action.result === 'applied' && action.undo === 'available') {
      entry.appendChild(
        button(
          action.operation === 'trash' ? 'Restore from Trash' : 'Undo move',
          'fj-btn fj-btn-quiet',
          () => void undoAction(action.id)
        )
      );
    } else if (action.result === 'applied' && action.undo !== 'undone') {
      // Saying why it cannot be undone is more useful than hiding the control.
      entry.appendChild(el('span', 'fj-muted', ' Cannot be undone'));
    }
    return entry;
  }

  function renderHistory() {
    const host = document.getElementById('fileJanitorHistoryHost');
    if (!host) return;
    const saved = host.querySelector?.('[data-saved-document-reviews]');
    clear(host);
    if (!historyLoaded) return;

    const panel = el('section', 'fj-history');
    panel.setAttribute('aria-labelledby', 'fileJanitorHistoryTitle');
    const title = el('h3', 'fj-history-title', 'History');
    title.id = 'fileJanitorHistoryTitle';
    panel.appendChild(title);

    // One line for the most recent filing, with Undo all while it is on offer (R46).
    // The per-file list below is unchanged.
    const lastLine = window.FileJanitorReceipt?.renderLastFiling?.(document, lastFiling, {
      when: formatWhen(lastFiling?.completed_at || lastFiling?.admitted_at),
      busy: receiptBusy,
      onUndoAll: summary => void undoAll(summary.filing_id)
    });
    if (lastLine) panel.appendChild(lastLine);
    // Use the original review's File and Undo controls, not a second plan.
    // The component reads only saved reviews; an empty History is not a read offer.
    const id = wsId();
    if (id && window.FolderAgentCard?.savedReviews) {
      const reviews =
        saved?.dataset.savedDocumentReviews === id
          ? saved
          : window.FolderAgentCard.savedReviews(document, id);
      reviews.dataset.savedDocumentReviews = id;
      panel.appendChild(reviews);
    }

    const form = el('form', 'fj-filters');
    form.setAttribute('role', 'search');
    const search = el('input', 'fj-input');
    search.type = 'search';
    search.placeholder = 'Search by filename';
    search.setAttribute('aria-label', 'Search Filing history by filename');
    search.maxLength = 255;
    search.value = historyQueryInput;
    search.addEventListener('input', () => {
      historyQueryInput = search.value;
    });
    const submit = el('button', 'fj-btn fj-btn-secondary', 'Search history');
    submit.type = 'submit';
    form.appendChild(search);
    form.appendChild(submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      historyQuery = historyQueryInput = search.value.trim();
      historyLookup = null;
      void loadHistory({ refreshReceipt: false });
    });
    panel.appendChild(form);
    if (historyQuery) {
      form.appendChild(
        button('Clear search', 'fj-btn fj-btn-quiet', () => {
          historyQuery = historyQueryInput = '';
          void loadHistory({ refreshReceipt: false });
        })
      );
      const note =
        historyListLoadState === 'unavailable'
          ? 'Search unavailable. Try again.'
          : historyLookup?.note || 'Searching retained history…';
      const status = el('p', 'fj-muted', note);
      status.setAttribute('role', 'status');
      panel.appendChild(status);
      const results = el('ul', 'fj-history-list');
      for (const match of historyLookup?.matches || []) {
        results.appendChild(
          el(
            'li',
            'fj-history-item',
            `${match.name} · ${new Date(match.when).toLocaleString()} — ${match.outcome}`
          )
        );
      }
      panel.appendChild(results);
      host.appendChild(panel);
      return;
    }

    const bar = el('div', 'fj-filters');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Filter history');
    HISTORY_FILTERS.forEach(option => {
      const control = button(
        option.label,
        'fj-filter' + (historyFilter === option.id ? ' fj-filter-active' : ''),
        () => {
          historyFilter = option.id;
          void loadHistory({ refreshReceipt: false });
        }
      );
      control.setAttribute('aria-pressed', historyFilter === option.id ? 'true' : 'false');
      bar.appendChild(control);
    });
    panel.appendChild(bar);

    if (historyListLoadState === 'unavailable') {
      panel.appendChild(
        button('Retry history', 'fj-btn fj-btn-secondary', () => void loadHistory())
      );
    }
    const linkedReceipt =
      historyLoadState === 'ready' && consoleItem === latestReceiptRecord?.id
        ? latestReceiptRecord
        : null;
    if (historyActions.length === 0 && !linkedReceipt && historyListLoadState !== 'unavailable') {
      panel.appendChild(
        el(
          'p',
          'fj-empty-copy',
          'Nothing here yet. Applied moves and Trash actions are listed here.'
        )
      );
    } else {
      const list = el('ul', 'fj-history-list');
      if (linkedReceipt && !historyActions.some(action => action.id === consoleItem)) {
        // Completion order differs from journal order. Keep an explicitly linked
        // canonical result reachable even when it was beyond the first list page.
        list.appendChild(historyLine(linkedReceipt));
      }
      historyActions.forEach(action => list.appendChild(historyLine(action)));
      panel.appendChild(list);
    }

    const status = el('p', 'fj-history-status', historyStatusMessage);
    status.id = 'fileJanitorHistoryStatus';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    panel.appendChild(status);

    host.appendChild(panel);
  }

  // Filters own only the visible list. Read all canonical receipts: journal
  // order is not completion order, and the latest result may be on another page.
  async function loadLatestReceipt(scope, firstPage) {
    const sequence = ++receiptRequest;
    historyLoadState = 'loading';
    notifySubscribers();
    const current = () => scopeCurrent(scope) && sequence === receiptRequest;
    try {
      let page = await firstPage;
      if (!current()) return;
      let offset = 0;
      let latest = null;
      let latestRecord = null;
      let latestGroup = '';
      const outcomes = new Map();
      do {
        if (!page) {
          const response = await fetch(apiBase(scope.id) + '/history?limit=200&offset=' + offset);
          if (!response.ok) throw new Error('history failed');
          page = await response.json();
        }
        if (!current()) return;
        const actions = Array.isArray(page.actions) ? page.actions : [];
        for (const action of actions) {
          const at = completionTime(action.completed_at);
          if (at === null || !['applied', 'failed', 'stale'].includes(action.result)) continue;
          const group = String(action.idempotency_key || 'action:' + action.id);
          const counts = outcomes.get(group) || { applied: 0, failed: 0, stale: 0 };
          counts[action.result]++;
          outcomes.set(group, counts);
          if (
            !latest ||
            at > completionTime(latest.completedAt) ||
            (at === completionTime(latest.completedAt) && String(action.id) < latest.id)
          ) {
            latestRecord = action;
            latestGroup = group;
            latest = Object.freeze({
              id: String(action.id || ''),
              completedAt: action.completed_at,
              result: action.result,
              operation: ['move', 'trash'].includes(action.operation) ? action.operation : '',
              undoable: action.result === 'applied' && action.undo === 'available'
            });
          }
        }
        const total = Number(page.total) || 0;
        if (!actions.length && offset < total) throw new Error('incomplete history');
        offset += actions.length;
        if (!actions.length || offset >= (total || actions.length)) break;
        page = null;
      } while (current());
      if (!current()) return;
      latestReceipt = latest
        ? Object.freeze({ ...latest, counts: Object.freeze(outcomes.get(latestGroup)) })
        : null;
      latestReceiptRecord = latestRecord;
      receiptLoaded = true;
      historyLoadState = 'ready';
      renderHistory();
    } catch (_) {
      if (!current()) return;
      historyLoadState = 'unavailable';
    }
    notifySubscribers();
  }

  async function loadHistory({ refreshReceipt = true } = {}) {
    const scope = requestScope();
    if (!scope.id || disposed) return;
    const sequence = ++historyRequest;
    const current = () => scopeCurrent(scope) && sequence === historyRequest;
    const option = HISTORY_FILTERS.find(entry => entry.id === historyFilter);
    const query = historyQuery
      ? '?filename=' + encodeURIComponent(historyQuery)
      : option && option.query
        ? '?' + option.query
        : '';
    historyListLoadState = 'loading';
    if (historyQuery) renderHistory();
    const read = async () => {
      const response = await fetch(apiBase(scope.id) + '/history' + query);
      if (!response.ok) throw new Error('history failed');
      return response.json();
    };
    const listRead = read();
    // Separate ownership: changing a list filter must not cancel or qualify
    // the unfiltered canonical read. Share its first page when possible.
    const receiptRead = refreshReceipt ? loadLatestReceipt(scope, query ? null : listRead) : null;
    if (refreshReceipt) void loadLastFiling(scope);
    notifySubscribers();
    try {
      const body = await listRead;
      if (!current()) return;
      historyLookup = historyQuery ? body : null;
      historyActions = Array.isArray(body.actions) ? body.actions : [];
      historyReceivers =
        body.receivers && typeof body.receivers === 'object' ? { ...body.receivers } : {};
      historyLoaded = true;
      historyListLoadState = 'ready';
      if (historyStatusMessage.startsWith('History unavailable.')) historyStatusMessage = '';
      if (!lastBatch && historyActions.length > 0 && emptyReviewState === 'unscanned') {
        emptyReviewState = 'completed';
        renderBatch();
      }
      renderHistory();
      notifySubscribers();
    } catch (_) {
      if (!current()) return;
      historyListLoadState = 'unavailable';
      historyLookup = null;
      historyStatusMessage =
        'History unavailable. Showing last known records; retry to check current results.';
      historyLoaded = true;
      renderHistory();
      notifySubscribers();
    } finally {
      await receiptRead;
    }
  }

  // undoAction reverses one applied action and reports the outcome honestly: a
  // refusal is a normal answer, and the reason is what the user needs.
  async function undoAction(actionID) {
    const id = wsId();
    if (!id || busy) return;
    busy = true;
    historyStatusMessage = 'Putting it back…';
    const status = document.getElementById('fileJanitorHistoryStatus');
    if (status) status.textContent = historyStatusMessage;
    try {
      const response = await fetch(
        apiBase(id) + '/history/' + encodeURIComponent(actionID) + '/undo',
        { method: 'POST', headers: { 'Content-Type': 'application/json' } }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = body.error || body;
        throw new Error((apiError && apiError.message) || 'Ori could not undo that.');
      }
      const undo = body.undo || {};
      historyStatusMessage =
        undo.result === 'undone'
          ? (undo.message || 'Put back.') + ' ' + (undo.restored_to || '')
          : undo.message || 'Ori could not undo that.';
    } catch (error) {
      historyStatusMessage = error.message || 'Ori could not undo that.';
    } finally {
      busy = false;
      await loadHistory();
      await loadBatch();
    }
  }

  const RESULT_MARKS = { applied: '✓', failed: '!', stale: '•' };

  // renderResults reports what happened per file. Operation evidence comes
  // from each authoritative outcome: an applied Trash is never called "filed",
  // and an older response without operation data gets neutral wording.
  async function editFolderExample(example, choice, scope, filingId) {
    if (!scopeCurrent(scope) || receiptBusy) return;
    receiptBusy = true;
    try {
      const res = await fetch(
        apiBase(scope.id) + '/history/' + encodeURIComponent(example.action_id) + '/example',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ choice })
        }
      );
      if (!res.ok) throw new Error('The example changed or is unavailable. Review it again.');
      if (!scopeCurrent(scope)) return;
      await loadReviewPicture();
      if (filingId && scopeCurrent(scope) && lastResults?.filingId === filingId)
        await showReceipt(scope, { filing_id: filingId });
      if (scopeCurrent(scope))
        announce(
          choice === 'forget'
            ? 'Suggestion forgotten. No files moved.'
            : 'Example saved. Similar files will need your review.'
        );
    } catch (e) {
      if (scopeCurrent(scope)) showError(e.message);
    } finally {
      receiptBusy = false;
      if (scopeCurrent(scope) && lastResults) renderResults(lastResults, { focus: false });
    }
  }

  function renderResults(view, { focus = true } = {}) {
    // Kept so a redraw of the console (a status refresh that lands after the press)
    // shows the same account again instead of wiping it.
    lastResults = view;
    const host = document.getElementById('fileJanitorResultsHost');
    if (!host) return;
    clear(host);
    const drawing = window.FileJanitorReceipt;
    if (!drawing || !view) return;

    const receiptScope = requestScope();
    const offer = view.model?.placementOffer;
    if (offer && !view.chosen)
      view.chosen = new Set(offer.rows.filter(r => r.count >= 2).map(r => r.id));
    const ctx = {
      chosen: view.chosen,
      savingPlacements: view.savingPlacements,
      placementMessage: view.placementMessage,
      onChoosePlacements: (id, on) => (on ? view.chosen.add(id) : view.chosen.delete(id)),
      onRemember: example =>
        void editFolderExample(example, 'remember', receiptScope, view.filingId),
      folderName: compactFolderName(lastStatus?.settings?.root_path),
      filingRoot: lastStatus?.settings?.filing_root_name || 'Filed',
      busy: receiptBusy,
      onUndoAll: summary => void undoAll(summary.filingId || summary.filing_id),
      onScanAgain: () => void scanAgainAfterUndo(view.filingId),
      onDone: () => (offer && view.chosen.size ? void rememberAndClose(view) : closeResults())
    };
    // Focus moves to the panel below, so the user is taken to the outcome rather
    // than told about it from elsewhere. The panel is a labelled group, not a live
    // region: a live region as well would announce the same text twice.
    const panel =
      view.kind === 'undone'
        ? drawing.renderUndone(document, view.result, ctx)
        : drawing.renderReceipt(document, view.model, ctx);
    host.appendChild(panel);
    // Move focus to the outcome so a keyboard user lands on what happened instead
    // of at the top of the document (not when the same account is only redrawn).
    if (focus) panel.focus?.();
  }

  // The receipt of the press that just finished: the server's account of what
  // happened, read back from its journal. When it cannot be read the answer to the
  // press itself is drawn instead, with less to say (no count of files left loose).
  async function showReceipt(scope, result) {
    const drawing = window.FileJanitorReceipt;
    if (!drawing) return;
    const filingId = result.filing_id || '';
    const fromJournal = await readReceiptModel(scope, filingId, Boolean(result.replayed));
    if (!scopeCurrent(scope)) return;
    const model = fromJournal || drawing.receiptModelFromResult(result);
    // Identify the files on the depot receipt from actual applied outcomes,
    // never from the proposed names, the selection, or the current batch.
    if (fromMapDepot()) {
      model.filedNames = (result.outcomes || [])
        .filter(
          item =>
            item.result === 'applied' &&
            ['move', 'place', 'deliver', 'send'].includes(item.operation)
        )
        .map(item => safeName(item.name));
    }
    renderResults({ kind: 'receipt', filingId, model });
  }

  // The receipt as the server's journal tells it, or null when it cannot be read.
  async function readReceiptModel(scope, filingId, replayed) {
    const drawing = window.FileJanitorReceipt;
    if (!drawing || !filingId) return null;
    try {
      const response = await fetch(apiBase(scope.id) + '/filings/' + encodeURIComponent(filingId));
      if (!response.ok) return null;
      const body = await response.json();
      return body?.receipt
        ? { ...drawing.receiptModelFromReceipt(body.receipt), replayed: Boolean(replayed) }
        : null;
    } catch (_) {
      return null;
    }
  }

  // Done closes the account and puts focus back on the picture.
  async function rememberAndClose(view) {
    if (lastResults !== view || receiptBusy) return;
    const scope = requestScope();
    receiptBusy = true;
    view.savingPlacements = true;
    renderResults(view);
    try {
      const r = await fetch(
        apiBase(scope.id) + '/filings/' + encodeURIComponent(view.filingId) + '/placements',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            revision: view.model.placementOffer.revision,
            rows: [...view.chosen]
          })
        }
      );
      if (!r.ok) throw Error();
      if (scopeCurrent(scope) && lastResults === view) closeResults();
    } catch {
      if (scopeCurrent(scope) && lastResults === view)
        view.placementMessage =
          'Could not confirm the saved placements. Check Settings. Uncheck the patterns to leave without saving.';
    } finally {
      if (scopeCurrent(scope)) {
        receiptBusy = false;
        view.savingPlacements = false;
        if (lastResults === view) renderResults(view);
      }
    }
  }

  function closeResults() {
    lastResults = null;
    const host = document.getElementById('fileJanitorResultsHost');
    if (host) clear(host);
    if (filingMethod() === 'own_folders') renderBatch();
    // The button that was pressed is gone. Focus goes to the picture; when the
    // review has nothing left to draw, to the Scan now button, then to the tab, so a
    // keyboard user is never dropped at the top of the page.
    for (const id of ['fileJanitorPicture', 'fileJanitorScan', 'fileJanitorTab-review']) {
      const target = document.getElementById(id);
      if (target?.focus) {
        target.focus();
        break;
      }
    }
  }

  // Undo all (R47 to R50): one request that puts back every file one press of File
  // moved. It is asked from the receipt or from History, so the answer is shown on
  // the Review tab either way. A second press, from another window, reports the
  // first run's answer and moves nothing.
  async function undoAll(filingId) {
    const scope = requestScope();
    if (!scope.id || !filingId || receiptBusy || busy || disposed) return;
    receiptBusy = true;
    busy = true;
    let drawn = false;
    showError('');
    if (lastResults) renderResults(lastResults);
    else renderHistory();
    try {
      const response = await fetch(
        apiBase(scope.id) + '/filings/' + encodeURIComponent(filingId) + '/undo',
        { method: 'POST' }
      );
      const body = await response.json().catch(() => ({}));
      if (!scopeCurrent(scope)) return;
      if (!response.ok) {
        const apiError = body.error || body;
        if (apiError?.code === 'undo_unavailable') {
          // Nothing was put back and Undo all is not on offer any more: say so and
          // draw the receipt again so the button goes.
          showError(
            'Undo all is not available for this filing any more. The files stay where they are.'
          );
          await refreshFilingViews(scope, filingId);
          return;
        }
        throw new Error((apiError && apiError.message) || 'Ori could not put the files back.');
      }
      receiptBusy = false;
      busy = false;
      // The files are back: leave History for the Review tab, where the answer and
      // the one button for what comes next live.
      if (consoleTab !== 'review') selectTab('review');
      await loadBatch();
      if (!scopeCurrent(scope)) return;
      // Drawn once, with focus on it: drawing it again would drop focus to the page.
      renderResults({ kind: 'undone', filingId, result: body.undo || {} });
      drawn = true;
      await loadHistory();
    } catch (error) {
      if (!scopeCurrent(scope)) return;
      // The request was lost or failed before an answer: nothing is claimed here.
      // The button stays, and pressing it again reports the first run if one began.
      showError(error.message || 'Ori could not put the files back.');
    } finally {
      if (scopeCurrent(scope)) {
        receiptBusy = false;
        busy = false;
        // Where Undo all did not finish, the panel comes back from the busy state
        // with focus on it, so a keyboard user is not sent to the top of the page.
        if (!drawn) {
          if (lastResults) renderResults(lastResults);
          else if (consoleTab === 'history') renderHistory();
        }
        updateSelectionSummary();
      }
    }
  }

  // Draws the receipt again from the journal (after a refusal), and History's line.
  async function refreshFilingViews(scope, filingId) {
    receiptBusy = false;
    busy = false;
    if (lastResults?.kind === 'receipt') {
      const model = await readReceiptModel(scope, filingId, lastResults.model?.replayed);
      if (!scopeCurrent(scope)) return;
      if (model) renderResults({ ...lastResults, model }, { focus: false });
    }
    await loadHistory({ refreshReceipt: false });
  }

  // "Scan again to review them" (R52) is one press with two steps. Ori first
  // forgets that it put these files back, then runs the ordinary scan; it never
  // scans on its own. The scan only starts after the forgetting succeeded.
  async function scanAgainAfterUndo(filingId) {
    const scope = requestScope();
    if (!scope.id || !filingId || receiptBusy || busy || disposed) return;
    receiptBusy = true;
    showError('');
    if (lastResults) renderResults(lastResults);
    let forgotten = false;
    try {
      const response = await fetch(
        apiBase(scope.id) + '/filings/' + encodeURIComponent(filingId) + '/forget-restored',
        { method: 'POST' }
      );
      const body = await response.json().catch(() => ({}));
      if (!scopeCurrent(scope)) return;
      if (!response.ok) {
        const apiError = body.error || body;
        throw new Error((apiError && apiError.message) || 'Ori could not start the scan.');
      }
      forgotten = true;
    } catch (error) {
      if (scopeCurrent(scope)) showError(error.message || 'Ori could not start the scan.');
    } finally {
      if (scopeCurrent(scope)) {
        receiptBusy = false;
        if (lastResults) renderResults(lastResults);
      }
    }
    if (!forgotten || !scopeCurrent(scope)) return;
    // The ordinary scan, from this one press. What it finds is drawn as the review.
    closeResults();
    await scanNow({ adoptNew: true });
    // The review was redrawn under the person: focus goes back to its picture.
    if (scopeCurrent(scope)) document.getElementById('fileJanitorPicture')?.focus?.();
  }

  // History's one line for the most recent filing (R46), read beside the list.
  async function loadLastFiling(scope) {
    const sequence = ++lastFilingRequest;
    try {
      const response = await fetch(apiBase(scope.id) + '/filings?limit=1');
      if (!response.ok) throw new Error('filings failed');
      const body = await response.json();
      if (!scopeCurrent(scope) || sequence !== lastFilingRequest) return;
      lastFiling = Array.isArray(body.filings) && body.filings.length ? body.filings[0] : null;
    } catch (_) {
      if (!scopeCurrent(scope) || sequence !== lastFilingRequest) return;
      // The line is a convenience: when it cannot be read it is left out, and the
      // per-file list below says everything it did.
      lastFiling = null;
    }
    renderHistory();
  }

  // pauseControl is the real Pause/Resume, shared by every surface that offers
  // it so the wording and the setup guard can never drift apart.
  //
  // Pausing stops the unattended work only. Saying so on the control itself
  // saves the user wondering whether pausing loses their pending review.
  function pauseControl(settings) {
    const paused = Boolean(settings && settings.paused);
    if (manualScansOnly(settings) && !setupWizardOwnsSetup()) {
      return el('span', 'fj-sub fj-sub-muted', 'Manual scans only. Monitoring is off.');
    }
    const needsApproval =
      manualScansOnly(settings) || (paused && setupAwaitingAutomationApproval());
    const control = button(
      paused ? 'Resume watching' : 'Pause watching',
      'fj-btn fj-btn-secondary',
      () => (needsApproval ? window.SetupWizard?.open?.('automation') : void setPaused(!paused))
    );
    control.id = 'fileJanitorPause';
    control.setAttribute(
      'title',
      paused
        ? 'Start watching this folder again.'
        : 'Stop automatic scanning. Your settings, pending review, and history are kept, and you can still scan on demand.'
    );
    // Before setup finishes, resuming here would start the unattended work the
    // wizard has not yet disclosed — the one step the user is supposed to read
    // first. The control stays visible and says where the decision lives
    // (FR-56); scanning on demand is unaffected, because the user is the one
    // asking for each scan.
    if (needsApproval) {
      control.textContent = manualScansOnly(settings) ? 'Review monitoring' : 'Approve in setup';
      control.setAttribute(
        'title',
        'Setup explains what folder watching and the daily scan do before turning them on.'
      );
    }
    return control;
  }

  function compactFolderName(path) {
    // Extract the last component before truncating a long ancestor path.
    const parts = String(path || '')
      .split(/[\\/]/)
      .filter(Boolean);
    return safeName(parts.at(-1) || path, 'Not connected');
  }

  // The Details card uses the same small depot identity as the Map station,
  // without making its decorative pieces separate controls. The folder and
  // parcels are CSS-drawn so they remain crisp and theme-aware at any density.
  function compactDepotMark() {
    const mark = el('span', 'fj-card-depot-mark');
    mark.setAttribute('aria-hidden', 'true');
    mark.appendChild(el('span', 'fj-card-depot-folder'));
    mark.appendChild(el('span', 'fj-card-depot-rail'));
    mark.appendChild(el('span', 'fj-card-depot-parcel fj-card-depot-parcel-one'));
    mark.appendChild(el('span', 'fj-card-depot-parcel fj-card-depot-parcel-two'));
    return mark;
  }

  function compactFact(list, label, value, options = {}) {
    const fact = el('div', 'fj-card-fact' + (options.wide ? ' is-wide' : ''));
    fact.appendChild(el('dt', 'fj-card-fact-label', label));
    const detail = el('dd', 'fj-card-fact-value');
    detail.appendChild(el('span', 'fj-card-fact-main', value));
    if (options.id) detail.id = options.id;
    if (options.title) detail.setAttribute('title', options.title);
    if (options.status) {
      detail.setAttribute('role', 'status');
      detail.setAttribute('aria-live', 'polite');
    }
    if (options.note) detail.appendChild(el('span', 'fj-card-fact-note', options.note));
    fact.appendChild(detail);
    list.appendChild(fact);
    return detail;
  }

  // Privacy gets a short mode label for scanning and keeps the complete server
  // disclosure directly underneath. This preserves the explicit answer to
  // "what does Ori read?" without turning the card into another Settings form.
  function compactPrivacy(status) {
    const privacy = status?.privacy || {};
    const mode = String(privacy.mode || status?.settings?.content_mode || '');
    const provider = safeName(privacy.provider || status?.settings?.content_provider || '', '');
    if (mode === 'metadata_only') {
      return {
        value: 'Local only · file details',
        note: 'No file contents are read. Names, types, sizes and dates only.'
      };
    }
    if (mode === 'local_model') {
      return {
        value: 'Local only · on-device text',
        note: provider
          ? 'Short text extracts stay on this device with ' + provider + '.'
          : 'Short text extracts stay on this device.'
      };
    }
    if (mode === 'cloud_model') {
      return {
        value: 'Cloud with consent' + (provider ? ' · ' + provider : ''),
        note: privacy.consent_required
          ? 'Consent required before any extract is sent.'
          : 'Short text extracts may leave this device.'
      };
    }
    return {
      value: 'Privacy unavailable',
      note: 'Open Settings to confirm what Ori may inspect.'
    };
  }

  function compactPrimaryAction(status) {
    const configured = isConfigured(status);
    const activity = activityState(status);
    if (!configured) return { label: 'Set up Filing', tab: '' };
    if (activity.id === 'needs_attention') return { label: 'Repair setup', tab: 'review' };
    if (activity.id === 'consent_required') return { label: 'Review consent', tab: 'settings' };
    const waiting = pendingCount();
    return {
      label: waiting > 0 ? 'Review files · ' + waiting : 'Open review',
      tab: 'review'
    };
  }

  // renderCompactCard is all Workspace Details carries now: a depot-flavoured
  // operational readout and one dominant next step. The review table, settings
  // form, and history remain solely inside the console (FR-114, FR-115).
  function renderCompactCard(host, status) {
    const settings = status.settings || {};
    const configured = isConfigured(status);
    const activity = activityState(status);
    const privacy = compactPrivacy(status);
    const managedFolderPath = configured ? safeName(settings.root_path) : 'Not connected';
    const linkedFolder = reviewedFolderName();
    const managedFolder = configured
      ? compactFolderName(settings.root_path)
      : linkedFolder
        ? linkedFolder + ' · not allowed yet'
        : managedFolderPath;

    const card = el('section', 'fj-card is-' + activity.id.replace(/_/g, '-'));
    card.setAttribute('role', 'group');
    card.setAttribute('aria-labelledby', 'fileJanitorTitle');

    const head = el('div', 'fj-card-head');
    head.appendChild(compactDepotMark());
    const heading = el('div', 'fj-card-heading');
    const title = el('h2', 'fj-card-title', 'Filing');
    title.id = 'fileJanitorTitle';
    heading.appendChild(title);
    heading.appendChild(
      el(
        'p',
        'fj-card-sub',
        configured
          ? 'Sort proposed destinations, then decide what moves.'
          : status.downloads_review === 'access'
            ? 'Filing needs separate access to Downloads. Nothing is scanned or moved.'
            : settings.access_revoked_at && !settings.access_revoked_at.startsWith('0001-')
              ? 'Folder access was revoked. Choose a folder again to grant fresh permission; nothing is scanned or moved.'
              : linkedFolder
                ? `Filing is not allowed in ${linkedFolder} yet. Nothing is scanned or moved.`
                : 'No folder chosen yet. Nothing is scanned or moved until you choose one.'
      )
    );
    head.appendChild(heading);
    card.appendChild(head);

    const facts = el('dl', 'fj-card-facts');
    const badge = compactFact(facts, 'Current status', activity.label, {
      id: 'fileJanitorActivity',
      status: true
    });
    badge.className += ' fj-badge fj-badge-' + activity.id.replace(/_/g, '-');
    compactFact(facts, 'Managed folder', managedFolder, {
      title: managedFolderPath,
      wide: true
    });
    compactFact(facts, 'Review queue', configured ? statsLine() : 'Available after setup.', {
      id: 'fileJanitorStats',
      status: true,
      wide: true
    });
    compactFact(facts, 'Privacy mode', privacy.value, { note: privacy.note, wide: true });
    card.appendChild(facts);

    const actions = el('div', 'fj-card-actions');
    const primaryAction = compactPrimaryAction(status);
    // A control that promises Review always requests Review explicitly. It must
    // not inherit History or Settings merely because that was the last tab.
    const openButton = button(primaryAction.label, 'fj-btn fj-btn-secondary', event => {
      open({
        source: 'workspace-details',
        tab: primaryAction.tab || undefined,
        trigger: event && event.currentTarget
      });
    });
    openButton.id = 'fileJanitorCardOpen';
    actions.appendChild(openButton);

    // Scan now is a subordinate utility, never a second primary destination.
    // Before setup, the sole action is the one that grants folder access.
    if (configured) {
      const scan = button('Scan now', 'fj-btn fj-btn-secondary', () => void scanNow());
      scan.id = 'fileJanitorCardScan';
      scan.disabled = scanning;
      actions.appendChild(scan);
    }
    card.appendChild(actions);
    const notice = el('p', 'fj-card-read-status');
    notice.id = 'fileJanitorReadStatus';
    notice.setAttribute('role', 'status');
    card.appendChild(notice);
    card.appendChild(cardErrorRegion());
    host.appendChild(card);
  }

  // renderSetupPrompt re-opens the folder chooser for an already-configured
  // workspace (relink/repair), reusing the same confirm path.
  //
  // It renders into the console body, which is where the repair action that
  // calls it lives. The suggestion is the folder the user already approved and
  // nothing else: a relink prompted by a folder that vanished must not quietly
  // propose a different one to grant access to (FR-44, FR-50).
  function renderSetupPrompt(status) {
    const host = document.getElementById('fileJanitorConsoleBody') || mount();
    if (!host) return;
    clear(host);
    const settings = status.settings || {};
    renderSetupCard(host, {
      settings,
      suggestion: {
        label: 'Folder to file',
        suggested_path: settings.root_path || '',
        filing_root_name: settings.filing_root_name,
        daily_scan_local_time: settings.daily_scan_local_time
      }
    });
  }

  function errorRegion() {
    const region = el('p', 'fj-error');
    region.id = 'fileJanitorError';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    region.hidden = true;
    return region;
  }

  // The card gets its own error region under a different id. Two nodes sharing
  // one id would make getElementById pick whichever came first in the document,
  // so a failure inside the console could surface behind it on the card.
  function cardErrorRegion() {
    const region = errorRegion();
    region.id = 'fileJanitorCardError';
    return region;
  }

  // The message currently on screen, remembered so a repaint does not erase it.
  //
  // Status is re-read in the background — on open, after a scan, whenever setup
  // changes — and every repaint builds a fresh error region. Without this, an
  // error the user triggered a moment ago vanishes mid-read because an
  // unrelated refresh happened to land. It is cleared explicitly by the actions
  // that succeed, so nothing stale survives a working operation.
  let lastErrorMessage = '';

  // showError writes to whichever surface the user is actually looking at. The
  // console is modal, so while it is open it is the only place an error can be
  // read at all.
  function showError(message) {
    lastErrorMessage = message || '';
    paintError();
  }

  function paintError() {
    const region =
      (consoleOpen && document.getElementById('fileJanitorError')) ||
      document.getElementById('fileJanitorCardError') ||
      document.getElementById('fileJanitorError');
    if (!region) return;
    region.textContent = lastErrorMessage;
    region.hidden = !lastErrorMessage;
  }

  function render(status) {
    if (disposed) return;
    statusRequest++;
    statusLoadState = typeof status?.applies === 'boolean' ? 'ready' : 'unavailable';
    // Marks and selections belong to the folder that was on screen. Changing
    // the managed folder invalidates every one of them, so they are discarded
    // here — but ONLY then.
    //
    // This used to clear them on every status repaint. Status is re-read
    // constantly (on open, after a scan, whenever setup changes), and none of
    // those touch the candidate set, so a background refresh landing mid-review
    // silently emptied a selection the user had built up and disabled the
    // approve button under their cursor. The batch's own reload owns the
    // narrower rule — discard when the batch id actually changed (loadBatch).
    if (managedFolderChanged(lastStatus, status) || (lastStatus?.applies && !status?.applies)) {
      invalidateFolderState();
    }
    lastStatus = status;

    // Workspace Details now shows a compact card only. The review table, the
    // settings form, and history live in the console and nowhere else, so
    // there is exactly one of each on the page (FR-100, FR-114).
    const host = mount();
    const focusedOpener =
      !consoleOpen &&
      activeElement()?.id === 'fileJanitorCardOpen' &&
      isInDocument(activeElement());
    if (host) {
      if (!status || !status.applies) {
        clear(host);
      } else {
        clear(host);
        renderCompactCard(host, status);
      }
      syncSummaryVisibility(status);
      if (focusedOpener) {
        const replacement = document.getElementById('fileJanitorCardOpen');
        if (isVisibleFocusTarget(replacement)) replacement.focus();
      }
    }

    if (consoleOpen) renderConsole();
    paintError();
    notifySubscribers();
  }

  // managedFolderChanged reports whether the folder these decisions were made
  // about is still the folder in effect. A different root, or a re-issued
  // directory reference, means the pending selections describe files that are
  // no longer the ones on screen.
  function managedFolderChanged(before, after) {
    const previous = (before && before.settings) || {};
    const next = (after && after.settings) || {};
    if (!before) return false;
    return (
      previous.root_path !== next.root_path ||
      previous.root_id !== next.root_id ||
      previous.directory_reference_id !== next.directory_reference_id
    );
  }

  // isConfigured is the single question that decides which face every surface
  // shows: a folder the user approved, and the directory reference that grants
  // access to it. Either one missing means setup is unfinished.
  function isConfigured(status) {
    const settings = (status && status.settings) || {};
    return Boolean(
      settings.root_path &&
      settings.directory_reference_id &&
      (!settings.access_revoked_at || settings.access_revoked_at.startsWith('0001-'))
    );
  }

  // renderConsoleBody paints the console's active tab. It reuses the renderers
  // the inline panel already had: they address their hosts by id, so moving
  // those hosts into the console moves the surfaces with them.
  function renderConsoleBody(host, status) {
    if (downloadsReviewRequested() && status?.downloads_review !== 'ready') {
      const state = status?.downloads_review;
      const message =
        state === 'install'
          ? 'Install Filing to review loose files in Downloads. Installing does not grant folder access.'
          : state === 'access'
            ? 'Allow Filing to read file names, sizes, types and dates in Downloads and prepare its Filed folder. Nothing is scanned or moved by this step. Monitoring stays off.'
            : status?.downloads_review_error || 'Checking access to Downloads…';
      host.appendChild(el('p', 'fj-sub', message));
      if (state === 'install' || state === 'access') {
        const control = button(
          state === 'install' ? 'Install Filing' : 'Allow access to Downloads',
          'fj-btn fj-btn-primary',
          () => void prepareDownloadsReview(state, control)
        );
        control.disabled = busy;
        host.appendChild(control);
        host.appendChild(errorRegion());
      }
      return;
    }
    const build = buildProgress?.id === wsId() ? buildProgress : null;
    if ((preparation || build?.running) && consoleTab === 'review') {
      const progress = el(
        'p',
        'fj-sub',
        (!preparation || preparation.station) && build?.operation_id
          ? build.line
          : 'Preparing your preview…'
      );
      progress.id = 'fileJanitorBuildProgress';
      progress.setAttribute('role', 'status');
      host.appendChild(progress);
      if (build?.operation_id && build.running)
        host.appendChild(
          button('Stop preparation', 'fj-btn fj-btn-secondary', async e => {
            e.currentTarget.disabled = true;
            try {
              await requestStopBuild(build.operation_id);
              await refresh();
            } catch {
              showError('Could not confirm the stop. Check setup again.');
            }
          })
        );
      return;
    }
    if (!status && !stationBuildOpen()) {
      host.appendChild(el('p', 'fj-sub', 'Loading Filing…'));
      return;
    }
    if (
      ['preparation_incomplete', 'preparation_changed'].includes(setupReview?.state) ||
      !isConfigured(status)
    ) {
      if (stationBuildOpen() && !setupReview?.build_station && !setupReview?.operation_id) {
        host.appendChild(
          el(
            'p',
            'fj-sub',
            statusLoadState === 'loading'
              ? 'Checking the workspace folder and its manager…'
              : 'This station offer is no longer current. Return to the map and check the folder.'
          )
        );
        return;
      }
      if (renderLinkedSetupReview(host)) {
        host.appendChild(errorRegion());
        return;
      }
      // An unconfigured install opens straight into the real setup experience
      // — the wizard when the blueprint declares one, the folder card
      // otherwise. Never a placeholder, and never a second chooser beside the
      // wizard (FR-104).
      if (setupWizardOwnsSetup()) {
        renderSetupEntry(host);
      } else {
        renderSetupCard(host, status);
      }
      return;
    }
    host.setAttribute('role', 'tabpanel');
    host.setAttribute('aria-labelledby', 'fileJanitorTab-' + consoleTab);

    if (consoleTab === 'history') {
      const historyHost = el('div', 'fj-history-host');
      historyHost.id = 'fileJanitorHistoryHost';
      host.appendChild(historyHost);
      host.appendChild(errorRegion());
      renderHistory();
      if (!historyLoaded) void loadHistory();
      return;
    }
    if (consoleTab === 'settings') {
      const settingsHost = el('div', 'fj-settings-host');
      settingsHost.id = 'fileJanitorSettingsHost';
      host.appendChild(settingsHost);
      host.appendChild(privacyLine(status));
      host.appendChild(errorRegion());
      settingsOpen = true;
      renderSettings();
      return;
    }

    // Review: readiness rows, then the batch, then — deliberately outside the
    // batch — the report of what just happened.
    // Applying every file empties the batch; the account of the user's own
    // files must not be swept away with the table it came from.
    // In the picture, nothing but the lead line and the frame comes before the
    // first folder (R56), so the folder-access disclosure sits below it. A failed
    // check is a real problem with a way out, so it stays on top and open.
    let healthBelow = null;
    if (reviewView === 'groups') {
      const disclosure = el('details', 'fj-review-health');
      const failed = (status.readiness?.checks || []).some(check => check.status === 'failed');
      disclosure.open = failed;
      disclosure.appendChild(el('summary', 'fj-label', 'Folder access and scan status'));
      disclosure.appendChild(readinessRows(status));
      if (failed) host.appendChild(disclosure);
      else healthBelow = disclosure;
    } else {
      host.appendChild(readinessRows(status));
    }
    const repair = !downloadsReviewRequested() && repairAction(status);
    if (repair) host.appendChild(repair);
    // What other workspaces sent here, above the review (FR 36). Drawn only when
    // something that arrived is still loose at the top level.
    const arrivalsHost = el('div', 'fj-arrivals-host');
    arrivalsHost.id = 'fileJanitorArrivalsHost';
    host.appendChild(arrivalsHost);
    const batchHost = el('div', 'fj-batch');
    batchHost.id = 'fileJanitorBatch';
    host.appendChild(batchHost);
    const resultsHost = el('div', 'fj-confirm-host');
    resultsHost.id = 'fileJanitorResultsHost';
    host.appendChild(resultsHost);
    if (healthBelow) host.appendChild(healthBelow);
    host.appendChild(errorRegion());
    // What a change did, said to a screen reader and not drawn (R66). It lives here,
    // outside the part that is redrawn after every change, so the words it is given
    // are announced instead of being replaced with it.
    const announcer = el('p', 'fj-sr-only');
    announcer.id = 'fileJanitorAnnounce';
    announcer.setAttribute('role', 'status');
    announcer.setAttribute('aria-live', 'polite');
    announcer.setAttribute('aria-atomic', 'true');
    host.appendChild(announcer);
    renderBatch();
    renderArrivalsStrip();
    if (lastResults) renderResults(lastResults, { focus: false });
  }

  // ---------------------------------------------------------------- arrivals
  //
  // The receiving side (FR 36 to 39): what other workspaces sent here, with "Undo
  // this send" and Dismiss. The list is read once per visit to Review.
  let arrivals = [];
  let arrivalsLoadState = 'idle'; // idle | loading | ready | error
  let arrivalsWorkspace = '';
  let arrivalsShown = {}; // arrival id -> names shown
  let arrivalBusy = '';
  let arrivalMessage = '';

  function resetArrivals() {
    arrivals = [];
    arrivalsLoadState = 'idle';
    arrivalsWorkspace = '';
    arrivalsShown = {};
    arrivalBusy = '';
    arrivalMessage = '';
  }

  function renderArrivalsStrip() {
    const host = document.getElementById('fileJanitorArrivalsHost');
    const drawing = window.FileJanitorConnections;
    if (!host || !drawing || typeof drawing.renderArrivals !== 'function') return;
    const id = wsId();
    if (arrivalsWorkspace !== id) {
      resetArrivals();
      arrivalsWorkspace = id;
    }
    if (arrivalsLoadState === 'idle' && lastStatus?.settings?.root_path) void loadArrivals();
    clear(host);
    const section = drawing.renderArrivals(document, arrivals, {
      shown: arrivalsShown,
      busyId: arrivalBusy,
      message: arrivalMessage,
      reviewBusy: busy || scanning,
      onReview: async arrival => {
        if (
          id !== wsId() ||
          !consoleOpen ||
          consoleTab !== 'review' ||
          busy ||
          arrivalBusy ||
          !arrivals.includes(arrival)
        )
          return;
        const visit = consoleVisit;
        // A local manual scan, not another press on the sender's approval.
        await scanNow({ adoptNew: true });
        if (id === wsId() && consoleVisit === visit && consoleTab === 'review') focusReviewStart();
      },
      onUndo: arrival => void undoArrival(arrival),
      onDismiss: arrival => void dismissArrival(arrival),
      onShowMore: arrival => {
        arrivalsShown = {
          ...arrivalsShown,
          [arrival.id]: (arrivalsShown[arrival.id] || 5) + 5
        };
        renderArrivalsStrip();
      }
    });
    if (section) host.appendChild(section);
  }

  async function arrivalRequest(path, options) {
    const response = await fetch(apiBase(wsId()) + '/arrivals' + (path || ''), options);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const apiError = body.error || body;
      throw new Error((apiError && apiError.message) || 'Ori could not do that.');
    }
    return body;
  }

  async function loadArrivals() {
    const id = wsId();
    if (!id) return;
    arrivalsLoadState = 'loading';
    try {
      const body = await arrivalRequest('', { method: 'GET' });
      if (wsId() !== id) return;
      arrivals = Array.isArray(body.arrivals) ? body.arrivals.slice(0, 20) : [];
      arrivalsLoadState = 'ready';
    } catch {
      if (wsId() !== id) return;
      arrivals = [];
      arrivalsLoadState = 'error';
    }
    renderArrivalsStrip();
  }

  async function undoArrival(arrival) {
    if (arrivalBusy) return;
    arrivalBusy = arrival.id;
    renderArrivalsStrip();
    try {
      const body = await arrivalRequest('/' + encodeURIComponent(arrival.id) + '/undo', {
        method: 'POST'
      });
      const back = body.undo?.back || 0;
      const notBack = body.undo?.not_back || 0;
      arrivalMessage =
        (back === 1 ? '1 file is back in ' : back + ' files are back in ') +
        arrival.sender_name +
        '.' +
        (notBack > 0
          ? ' ' +
            (notBack === 1 ? '1 file was' : notBack + ' files were') +
            ' not put back: they are no longer loose here.'
          : '');
    } catch (error) {
      arrivalMessage = error.message;
    }
    arrivalBusy = '';
    announce(arrivalMessage);
    arrivalsLoadState = 'idle';
    renderArrivalsStrip();
    // The files left this folder: the review reads the folder again.
    void loadBatch();
  }

  async function dismissArrival(arrival) {
    if (arrivalBusy) return;
    arrivalBusy = arrival.id;
    try {
      await arrivalRequest('/' + encodeURIComponent(arrival.id) + '/dismiss', { method: 'POST' });
      arrivals = arrivals.filter(item => item.id !== arrival.id);
      arrivalMessage = '';
    } catch (error) {
      arrivalMessage = error.message;
    }
    arrivalBusy = '';
    renderArrivalsStrip();
    document.getElementById('fileJanitorBatch')?.focus?.();
  }

  function announce(message) {
    const node = document.getElementById('fileJanitorAnnounce');
    if (node) node.textContent = message || '';
  }

  // repairAction offers "Choose the folder again" when readiness says the
  // folder is the thing that broke — moved, renamed, or its permission
  // withdrawn. Without it a workspace whose folder disappeared has a console
  // that reports the problem and offers no way to fix it.
  function repairAction(status) {
    const checks = ((status && status.readiness) || {}).checks || [];
    const repairable = checks.some(
      check =>
        check.status === 'failed' &&
        (check.repair === 'relink_folder' ||
          check.repair === 'choose_folder' ||
          check.repair === 'grant_permission')
    );
    if (!repairable) return null;
    const actions = el('div', 'fj-actions');
    actions.appendChild(
      button('Choose the folder again', 'fj-btn fj-btn-secondary', () => renderSetupPrompt(status))
    );
    actions.appendChild(button('Check again', 'fj-btn fj-btn-secondary', () => void refresh()));
    return actions;
  }

  function readinessRows(status) {
    const readiness = (status && status.readiness) || {};
    const rows = el('ul', 'fj-rows');
    (readiness.checks || []).forEach(check => {
      const li = el('li', 'fj-row fj-row-' + (check.status || 'pending'));
      const mark = el('span', 'fj-row-mark', STATUS_MARKS[check.status] || '–');
      mark.setAttribute('aria-hidden', 'true');
      li.appendChild(mark);
      li.appendChild(
        el('span', 'fj-row-label', (COMPONENT_LABELS[check.component] || check.component) + ': ')
      );
      const value = el('span', 'fj-row-value');
      // Screen readers get the status word; sighted users get the mark + text.
      value.textContent =
        (manualScansOnly(status?.settings) && ['watcher', 'scheduler'].includes(check.component)
          ? 'Off'
          : check.status === 'ok'
            ? 'OK'
            : check.status === 'failed'
              ? 'Needs attention'
              : 'Not running yet') + (check.message ? ' — ' + check.message : '');
      li.appendChild(value);
      rows.appendChild(li);
    });
    return rows;
  }

  // ------------------------------------------------------------- the console
  //
  // One console, opened from every entry point (Map station, Details card,
  // post-install offer, capability catalog, Action Center, deep link). There is
  // deliberately no second copy and no hidden one: the surfaces below all call
  // open(), so what the user sees can never depend on which door they used
  // (FR-99, FR-100).

  const CONSOLE_HOST_ID = 'fileJanitorConsole';
  const CONSOLE_TITLE_ID = 'fileJanitorConsoleTitle';
  const CONSOLE_TABS = ['review', 'history', 'settings'];
  const CONSOLE_PANEL_PARAM = 'file-janitor';
  const DOWNLOADS_REVIEW_QUERY = '?review=downloads';

  function downloadsReviewRequested() {
    const params = new URLSearchParams(window.location?.search || '');
    return params.get('panel') === CONSOLE_PANEL_PARAM && params.get('review') === 'downloads';
  }

  async function prepareDownloadsReview(state, control) {
    const scope = requestScope();
    if (!scope.id || busy || !downloadsReviewRequested()) return;
    busy = true;
    control.disabled = true;
    showError('');
    try {
      if (state === 'install') {
        const result = await window.WorkspaceCapabilities?.install('file-janitor');
        if (!result?.ok) throw new Error(result?.error || 'Filing could not be installed.');
      } else {
        const response = await fetch(apiBase(scope.id) + '/setup' + DOWNLOADS_REVIEW_QUERY, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          throw new Error(result.error?.message || 'Ori could not get access to Downloads.');
        }
      }
      busy = false;
      if (scopeCurrent(scope) && downloadsReviewRequested()) await refresh();
    } catch (error) {
      if (scopeCurrent(scope) && downloadsReviewRequested()) showError(error.message);
    } finally {
      if (scopeCurrent(scope)) busy = false;
      control.disabled = false;
    }
  }

  let consoleOpen = false;
  let consoleSuspended = false;
  let consoleVisit = 0;
  let consoleTab = 'review';
  let consoleItem = '';
  // The element focus returns to on close. Held rather than re-derived: by
  // close time the Map may have repainted and the original button is the only
  // thing that knows where the user was (FR-120).
  let consoleTrigger = null;
  // Opened from a linked folder's door: the Map's plot that opened it is gone
  // once Filing is added, so closing falls back to the depot that replaced it.
  let returnToDepot = false;
  let previewExpanded = false;
  let compactScrollTop = 0;
  let consoleOverlayId = '';
  // The console's own close control, kept so focus can be placed on it without
  // searching the tree for something focusable.
  let consoleCloseButton = null;
  // The tab last chosen in THIS workspace. Kept per workspace so opening a
  // different one cannot restore a tab that belongs to another (FR-106).
  const rememberedTab = new Map();
  const subscribers = new Set();

  function overlayCoordinator() {
    if (typeof window === 'undefined') return null;
    return window.workspaceOverlayCoordinator || null;
  }

  const MAP_DEPOT =
    ':is(.ws-cmd-map-hq-station, .ws-cmd-flow-node)[data-cmd-hq-station="file-janitor"]';

  function fromMapDepot() {
    return Boolean(document.getElementById(CONSOLE_HOST_ID)?.getAttribute('data-fj-map-review'));
  }

  function consoleHost() {
    if (typeof document === 'undefined') return null;
    let host = document.getElementById(CONSOLE_HOST_ID);
    if (host) return host;
    if (!document.body) return null;
    host = el('div', 'fj-console-host');
    host.id = CONSOLE_HOST_ID;
    host.hidden = true;
    // Consume Escape inside this owner before the map's document-level handler
    // can collapse a tray or close a map window behind it.
    host.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.stopPropagation();
      event.preventDefault();
      if (canEscapeConsole()) close();
    });
    document.body.appendChild(host);
    return host;
  }

  // validTab rejects anything not in the allowlist. An unknown tab falls back
  // to Review rather than rendering nothing: a bad deep link must not be able
  // to leave the user staring at an empty console (FR-117, FR-145).
  function validTab(value) {
    const tab = String(value || '').toLowerCase();
    return CONSOLE_TABS.includes(tab) ? tab : '';
  }

  // chooseTab picks the tab a fresh open lands on. Work waiting for a decision
  // wins over whatever was last looked at: the console exists to get files
  // reviewed, and a restored Settings tab would hide the one thing that needs
  // the user (FR-106).
  function chooseTab(requested) {
    const explicit = validTab(requested);
    if (explicit) return explicit;
    if (pendingCount() > 0) return 'review';
    const remembered = validTab(rememberedTab.get(wsId()));
    return remembered || 'review';
  }

  function pendingCount() {
    return (lastBatch && lastBatch.summary && lastBatch.summary.proposed) || 0;
  }

  /**
   * open — the one way any surface opens File Janitor.
   *
   * @param {object} [options]
   * @param {string} [options.source] - which entry point asked (telemetry/debug)
   * @param {string} [options.tab] - requested tab; validated, never trusted
   * @param {string} [options.item] - candidate/action to focus; validated
   * @param {*} [options.trigger] - element focus returns to on close
   */
  function open(options = {}) {
    const id = wsId();
    if (!id || disposed) return false;
    // A workspace the capability is not installed in has no console to open.
    // The check is against a status we have actually read: on a cold load
    // lastStatus is still null, and refusing then would make the first press
    // of a station do nothing (FR-93).
    if (
      lastStatus &&
      !lastStatus.applies &&
      !downloadsReviewRequested() &&
      !stationBuildOpen() &&
      !(buildProgress?.id === id && buildProgress?.running)
    )
      return false;
    const host = consoleHost();
    if (!host) return false;

    previewExpanded = false;
    compactScrollTop = 0;
    consoleTrigger = options.trigger || consoleTrigger || activeElement();
    returnToDepot = options.source === 'linked-folder';
    if (options.source === 'map-depot') host.setAttribute('data-fj-map-review', 'true');
    else host.removeAttribute('data-fj-map-review');
    consoleTab = chooseTab(options.tab);
    consoleItem = String(options.item || '');
    if (consoleItem && consoleTab === 'review') {
      reviewView = 'all';
      locatedCandidateID = '';
      filter = '';
      pageOffset = 0;
    }
    if (consoleTab === 'history' && consoleItem) {
      historyQuery = historyQueryInput = '';
      historyLookup = null;
      // A result link names an actual receipt, not whichever filter was last used.
      historyFilter = '';
      historyLoaded = false;
    }
    consoleOpen = true;
    consoleVisit++;

    const coordinator = overlayCoordinator();
    if (coordinator && typeof coordinator.open === 'function') {
      consoleOverlayId = 'file-janitor-console';
      coordinator.open({
        id: consoleOverlayId,
        kind: 'modal',
        container: host,
        // Resolve after inertness is released; the original station may be gone.
        trigger: { focus: restoreConsoleFocus },
        canEscape: canEscapeConsole,
        onClose: info => {
          // The coordinator closes this for its own reasons too (Escape, a
          // modal that must replace it). Mirror that into local state so the
          // console never believes it is open while hidden.
          if (info?.reason === 'suspended') {
            consoleSuspended = true;
            host.hidden = true;
          } else if (consoleOpen) close({ viaCoordinator: true });
        },
        onResume: () => {
          consoleSuspended = false;
          if (consoleOpen) renderConsole();
        }
      });
    }

    renderConsole();
    syncUrl();
    // A console opened from the Map may be showing status read minutes ago.
    // Preparation already awaited a fresh canonical result; do not immediately
    // disable it behind a redundant loading state on that handoff.
    // A linked folder's own door has just read status and then asks for its
    // folder's review; a second read here would replace that review.
    if (!['folder-preparation', 'protection-return', 'linked-folder'].includes(options.source))
      void refresh();
    notifySubscribers();
    if (!downloadsReviewRequested()) openJanitorParcels(id);
    return true;
  }

  // Update links select the current review, never an old preparation's pinned
  // batch. A live selection in another batch stays with its existing owner until
  // the user finishes it.
  function openLatestReview(options = {}) {
    if (
      busy ||
      (consoleOpen && selected.size > 0 && (lastBatch?.id || '') !== (options.batchId || ''))
    )
      return false;
    linkedBatchID = '';
    setPreparationRoute('');
    return open({ ...options, tab: 'review' });
  }

  // The console shows every batch waiting for review, so opening it means the
  // map's File Janitor parcels have been seen (task-run-show FR40). parcel-open.js
  // is a module that can run after this deferred script, so a console opened by
  // a deep link while the page is still loading waits for the page to finish.
  function openJanitorParcels(id) {
    if (typeof window === 'undefined') return;
    const scope = requestScope();
    const run = () => {
      if (!scopeCurrent(scope)) return;
      const parcels = window.OriParcels;
      if (parcels && typeof parcels.openParcelByRef === 'function') {
        void parcels.openParcelByRef({ kind: 'file_janitor', workspaceId: id });
      }
    };
    if (
      window.OriParcels ||
      typeof document === 'undefined' ||
      document.readyState === 'complete'
    ) {
      run();
      return;
    }
    window.addEventListener('load', run, { once: true });
  }

  function filingInFlight() {
    return pressing || Boolean(shelfVisit?.surface?.filing?.());
  }

  function canEscapeConsole() {
    return !filingInFlight() && !revokeConfirmed && !removalConfirming;
  }

  function close(options = {}) {
    if (!consoleOpen || (!disposed && !options.viaCoordinator && filingInFlight())) return false;
    // Leaving a confirmation is cancellation, never a first press that can
    // unexpectedly arm a destructive second press on the next visit.
    if (revokeConfirmed) setSettingsMessage('');
    revokeConfirmed = false;
    removalConfirming = false;
    removalCompanionChecked = false;
    consoleSuspended = false;
    discardProtectionApproval();
    shelfVisit = null;
    methodVisit = null;
    lastResults = null;
    consoleOpen = false;
    if (stationBuildOpen()) {
      stationBuildWorkspace = '';
      setupReview = null;
      setupReviewRequest++;
    }
    consoleVisit++;
    settingsOpen = false;
    // Read connections again on the next visit: the other workspace may have
    // turned one off, or pointed at another folder, in the meantime. The same for
    // what arrived.
    resetConnections();
    resetArrivals();
    consoleCloseButton = null;
    const host = document.getElementById(CONSOLE_HOST_ID);
    if (host) {
      host.hidden = true;
      clear(host);
    }
    const coordinator = overlayCoordinator();
    if (!options.viaCoordinator && !coordinator?.close?.(consoleOverlayId)) restoreConsoleFocus();
    consoleOverlayId = '';
    const wasDownloads = Boolean(lastStatus?.downloads_review);
    if (!options.keepUrl) syncUrl();
    if (wasDownloads && !downloadsReviewRequested()) void refresh();
    notifySubscribers();
    return true;
  }

  function activeElement() {
    if (typeof document === 'undefined') return null;
    return document.activeElement || null;
  }

  // restoreConsoleFocus puts the keyboard back on the control that opened the
  // console.
  //
  // The held element is often GONE by now. Status is re-read while the console
  // is open, and each repaint rebuilds the compact card — so the button the user
  // pressed has been replaced by an identical one, and focusing the original
  // does nothing at all: .focus() on a detached node is a silent no-op. The
  // keyboard was left on <body>, behind a console that had just closed.
  //
  // So: use the held element only if it is still in the document, and otherwise
  // find its live replacement. Both entry points are addressable — the card's
  // button by id, the Map station by its registry key.
  function restoreConsoleFocus() {
    const trigger = consoleTrigger;
    consoleTrigger = null;

    if (isVisibleFocusTarget(trigger)) {
      trigger.focus({ preventScroll: true });
      return;
    }

    const replacement =
      ((fromMapDepot() || returnToDepot) && firstVisible(MAP_DEPOT)) || liveTrigger(trigger);
    if (isVisibleFocusTarget(replacement)) replacement.focus({ preventScroll: true });
  }

  function isInDocument(node) {
    if (typeof document === 'undefined' || !node) return false;
    if (typeof document.contains === 'function') return document.contains(node);
    return Boolean(node.isConnected);
  }

  // A connected node can still be unfocusable because its Details or Map
  // ancestor is hidden after a view switch. Treat visibility as part of
  // liveness so closing a console never tries to return the keyboard to a
  // now-hidden summary.
  function isVisibleFocusTarget(node) {
    if (!node || typeof node.focus !== 'function' || !isInDocument(node) || node.disabled) {
      return false;
    }
    let current = node;
    while (current) {
      if (current.hidden) return false;
      current = current.parentElement || current.parent || null;
    }
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  }

  function firstVisible(selector) {
    if (typeof document === 'undefined') return null;
    if (typeof document.querySelectorAll === 'function') {
      const matches = Array.from(document.querySelectorAll(selector));
      const visible = matches.find(isVisibleFocusTarget);
      if (visible) return visible;
    }
    if (typeof document.querySelector === 'function') {
      const match = document.querySelector(selector);
      if (isVisibleFocusTarget(match)) return match;
    }
    return null;
  }

  // liveTrigger finds the current visible instance of whatever opened the
  // console. Preference order matches how the user got here: the same id,
  // then a station, then the Details card. Tickets/Dashboard have neither, so
  // their active view control is the safe final landing point.
  function liveTrigger(trigger) {
    if (typeof document === 'undefined') return null;
    const id = trigger && trigger.id;
    if (id) {
      const byID = document.getElementById(id);
      if (isVisibleFocusTarget(byID)) return byID;
      // A read in flight can temporarily remove the recommendation's button.
      // Return to its stable region; Command restores the primary when it settles.
      if (id === 'workspaceNextAction') {
        const region = document.getElementById('workspaceNextActionRegion');
        if (isVisibleFocusTarget(region)) return region;
      }
    }
    const station = firstVisible('[data-cmd-hq-station="file-janitor"]');
    if (station) return station;
    const card = document.getElementById('fileJanitorCardOpen');
    if (isVisibleFocusTarget(card)) return card;
    return firstVisible('[data-cmd-view-mode="' + workspaceViewMode() + '"]');
  }

  function consoleScroller() {
    return (
      document.getElementById('fileJanitorDepotContent') ||
      document.getElementById('fileJanitorConsoleBody')
    );
  }

  function renderConsole() {
    if (consoleSuspended) return;
    const host = consoleHost();
    if (!host) return;
    const status =
      downloadsReviewRequested() && lastStatus?.downloads_review !== 'ready'
        ? {
            downloads_review: lastStatus?.downloads_review,
            downloads_review_error: lastStatus?.downloads_review_error
          }
        : lastStatus;
    const focused = activeElement();
    let ancestor = focused;
    while (ancestor && ancestor !== host) ancestor = ancestor.parentElement || ancestor.parent;
    const focusId = ancestor === host ? focused?.id : null;
    host.hidden = false;
    clear(host);

    const backdrop = el('div', 'fj-console-backdrop');
    // Clicking the backdrop is a close, the same as the close button. It is a
    // separate element rather than a handler on the host so the console body
    // itself never swallows a click meant for a control inside it.
    backdrop.addEventListener('click', () => close());
    host.appendChild(backdrop);

    const dialog = el('div', 'fj-console');
    dialog.id = 'fileJanitorConsoleDialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    // Programmatically focusable so focus can land on the dialog itself, which
    // is what puts a screen reader at its title rather than partway into its
    // controls. -1 keeps it out of the Tab order.
    dialog.setAttribute('tabindex', '-1');
    // Labelled by the visible title, so the name a sighted user reads and the
    // name a screen reader announces are the same string (FR-119).
    dialog.setAttribute('aria-labelledby', CONSOLE_TITLE_ID);
    // Only the title and return control need to stay pinned in the depot.
    // Keep the folder, tabs and choices in one scroll area, even at high zoom.
    let content = dialog;
    let depotBar = null;
    if (fromMapDepot()) {
      depotBar = el('div', 'fj-depot-bar');
      dialog.appendChild(depotBar);
      content = el('div', 'fj-depot-content');
      content.id = 'fileJanitorDepotContent';
      dialog.appendChild(content);
    }
    content.appendChild(renderConsoleHeader(status, depotBar));

    const body = el('div', 'fj-console-body');
    body.id = 'fileJanitorConsoleBody';
    content.appendChild(body);

    // Attach BEFORE filling the body.
    //
    // The tab renderers find their hosts with getElementById — renderSettings
    // looks up fileJanitorSettingsHost, renderBatch looks up
    // fileJanitorBatch. A node that has been appended to a detached
    // subtree is not in the document yet, so those lookups returned null and
    // each renderer bailed silently: Settings showed only its privacy line and
    // Review showed only its readiness rows, on first paint, with no error
    // anywhere. It corrected itself on the next repaint, which is why it looked
    // intermittent.
    host.appendChild(dialog);
    renderConsoleBody(body, status);

    paintError();
    const retained =
      ancestor === host &&
      (methodVisit?.surface?.host.contains?.(focused) ||
        shelfVisit?.surface?.host.contains?.(focused));
    const liveFocus =
      retained && host.contains?.(focused) ? focused : focusId && document.getElementById(focusId);
    if (isVisibleFocusTarget(liveFocus)) liveFocus.focus();
    else focusRequestedItem() || focusConsole();
  }

  // focusRequestedItem puts the user on the exact row a notification named.
  //
  // It reports whether it found one. A link naming a candidate that has since
  // been filed, skipped, or scanned away finds nothing — and that is a normal
  // outcome, not an error: the tab is still correct and still useful, so focus
  // falls back to the console itself rather than reporting a failure about a
  // file the user has already dealt with (FR-116).
  function focusRequestedItem() {
    if (!consoleItem) return false;
    const row = document.getElementById('fileJanitorLinkedRow');
    if (!row) return false;
    if (typeof row.focus === 'function') row.focus();
    if (typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'center' });
    }
    return true;
  }

  // focusConsole moves the keyboard into the dialog, onto the close control.
  //
  // Close is the one control present in every state — setup, all three tabs,
  // and an error — so focus lands somewhere real without having to guess at
  // the first focusable child. Landing there also means Escape is not the only
  // way out for someone who did not see the console open (FR-119).
  function focusConsole() {
    // The dialog itself, looked up from the document rather than held from
    // render time. A reference captured while the node was still detached
    // focuses nothing — .focus() on an element outside the document is a no-op,
    // silently — which left the keyboard back on the page behind an open modal.
    const dialog = document.getElementById('fileJanitorConsoleDialog');
    if (dialog && typeof dialog.focus === 'function') {
      dialog.focus();
      return;
    }
    if (consoleCloseButton && typeof consoleCloseButton.focus === 'function') {
      consoleCloseButton.focus();
    }
  }

  function renderConsoleHeader(status, depotBar) {
    const configured = isConfigured(status);
    const settings = (status && status.settings) || {};
    const header = el('header', 'fj-console-head');

    const heading = el('div', 'fj-console-heading');
    const title = el('h2', 'fj-console-title', 'Filing');
    title.id = CONSOLE_TITLE_ID;
    title.setAttribute('tabindex', '-1');
    (depotBar || heading).appendChild(title);
    if (!downloadsReviewRequested() || status?.downloads_review === 'ready') {
      // The managed folder is shown by its display name, cleaned the same way a
      // filename is: a folder can be named as adversarially as a file.
      const folder = settings.root_path ? safeName(settings.root_path) : '';
      if (folder) {
        const name = el(
          'p',
          'fj-console-folder',
          depotBar ? compactFolderName(settings.root_path) : folder
        );
        name.title = folder;
        heading.appendChild(name);
      }
      const privacy = compactPrivacy(status);
      heading.appendChild(
        el('p', 'fj-console-privacy', privacy.value + (privacy.note ? ' · ' + privacy.note : ''))
      );
      const statusLine = el('p', 'fj-console-status');
      statusLine.id = 'fileJanitorConsoleStatus';
      // The preview progress/result has its own status in the Review body.
      if (!preparation && !(consoleTab === 'review' && currentPreview())) {
        statusLine.setAttribute('role', 'status');
        statusLine.setAttribute('aria-live', 'polite');
      }
      statusLine.textContent = consoleActivityLabel(activityState(status));
      heading.appendChild(statusLine);
    }
    header.appendChild(heading);

    const actions = el('div', 'fj-console-actions');
    if (configured && !preparation) {
      const scan = button('Scan now', 'fj-btn fj-btn-secondary', () => void scanNow());
      scan.id = 'fileJanitorScan';
      scan.disabled = scanning;
      if (consoleTab === 'review' && reviewView === 'groups' && !downloadsReviewRequested()) {
        const allFiles = button('All files', 'fj-btn fj-btn-secondary', () => {
          reviewView = 'all';
          renderConsole();
          document.getElementById('fileJanitorView-all')?.focus?.();
        });
        // The same id the view switch gives All files, so every caller that reaches
        // All files by that control keeps working from the picture.
        allFiles.id = 'fileJanitorView-all';
        // With no saved review there is nothing to list, so the control is not
        // shown (not merely disabled). The header is built when the console
        // opens, before the review loads; renderBatch keeps this in step.
        allFiles.hidden = !lastBatch;
        actions.appendChild(allFiles);
      }
      actions.appendChild(scan);
      actions.appendChild(pauseControl(settings));
    }
    const backToMap = depotBar || workspaceViewMode() === 'map';
    const closeButton = button(backToMap ? 'Back to map' : 'Close', 'fj-btn fj-btn-secondary', () =>
      close()
    );
    closeButton.id = 'fileJanitorClose';
    closeButton.setAttribute('data-fj-console-close', '');
    closeButton.setAttribute('aria-label', backToMap ? 'Back to map' : 'Close Filing');
    consoleCloseButton = closeButton;
    if (depotBar && consoleTab === 'review') {
      const expand = button(
        previewExpanded ? 'Restore' : 'Expand',
        'fj-btn fj-btn-secondary',
        () => {
          const preview = document.getElementById('fileJanitorDestinationPreview');
          const scroller = consoleScroller();
          if (!preview || !scroller) return;
          if (!previewExpanded) compactScrollTop = scroller.scrollTop;
          previewExpanded = !previewExpanded;
          preview.hidden = !previewExpanded;
          expand.textContent = previewExpanded ? 'Restore' : 'Expand';
          expand.setAttribute('aria-expanded', String(previewExpanded));
          if (!previewExpanded) scroller.scrollTop = compactScrollTop;
          else if (window.getComputedStyle(preview.parentElement).display !== 'grid') {
            // Move only the review list. scrollIntoView can also scroll the
            // clipped dialog itself and carry its pinned Back button offscreen.
            scroller.scrollTop +=
              preview.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
          }
        }
      );
      expand.hidden = true;
      expand.id = 'fileJanitorExpand';
      expand.setAttribute('aria-expanded', String(previewExpanded));
      expand.setAttribute('aria-controls', 'fileJanitorDestinationPreview');
      depotBar.appendChild(expand);
    }
    (depotBar || actions).appendChild(closeButton);
    header.appendChild(actions);

    // Before setup finishes there are no tabs: there is nothing to review, no
    // history, and no settings to change. Showing three empty tabs would
    // suggest otherwise (FR-103, FR-104).
    if (configured && !preparation) header.appendChild(renderConsoleTabs());
    return header;
  }

  function showingDecisionReview() {
    return consoleTab === 'review' && reviewView === 'groups' && !currentPreview();
  }

  function consoleActivityLabel(activity) {
    const pending = pendingCount();
    return (
      activity.label +
      (pending > 0 && !showingDecisionReview() ? ' · ' + reviewCountLabel(pending) : '') +
      (pending > 0 && scanning ? ' · Scanning…' : '')
    );
  }

  function reviewCountLabel(count) {
    return count + (count === 1 ? ' file ready for review' : ' files ready for review');
  }

  function renderConsoleTabs() {
    const list = el('div', 'fj-console-tabs');
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', 'Filing sections');
    const labels = { review: 'Review', history: 'History', settings: 'Settings' };
    CONSOLE_TABS.forEach(tab => {
      const active = tab === consoleTab;
      const control = button(labels[tab], 'fj-console-tab' + (active ? ' is-active' : ''), () =>
        selectTab(tab)
      );
      control.id = 'fileJanitorTab-' + tab;
      control.setAttribute('role', 'tab');
      control.setAttribute('aria-controls', 'fileJanitorConsoleBody');
      control.setAttribute('aria-selected', active ? 'true' : 'false');
      control.setAttribute('tabindex', active ? '0' : '-1');
      control.setAttribute('data-fj-tab', tab);
      control.addEventListener('keydown', event => handleConsoleTabKey(event, tab));
      if (tab === 'review') {
        const pending = pendingCount();
        const count = el('span', 'fj-console-tab-count', pending > 0 ? String(pending) : '');
        count.id = 'fileJanitorReviewCount';
        count.hidden = pending <= 0 || showingDecisionReview();
        control.appendChild(count);
      }
      list.appendChild(control);
    });
    return list;
  }

  function handleConsoleTabKey(event, tab) {
    const index = CONSOLE_TABS.indexOf(tab);
    if (index < 0) return;
    let next = '';
    if (event.key === 'ArrowRight') next = CONSOLE_TABS[(index + 1) % CONSOLE_TABS.length];
    if (event.key === 'ArrowLeft') {
      next = CONSOLE_TABS[(index - 1 + CONSOLE_TABS.length) % CONSOLE_TABS.length];
    }
    if (event.key === 'Home') next = CONSOLE_TABS[0];
    if (event.key === 'End') next = CONSOLE_TABS[CONSOLE_TABS.length - 1];
    if (!next) return;
    event.preventDefault();
    selectTab(next);
  }

  function selectTab(tab) {
    const next = validTab(tab);
    if (!next) return;
    if (consoleTab !== next) {
      consoleVisit++;
      if (next !== 'review') methodVisit = null;
    }
    // Coming back to Review reads what arrived again: a send may have landed, or
    // been undone from the other workspace, meanwhile.
    if (next === 'review' && consoleTab !== next) arrivalsLoadState = 'idle';
    consoleTab = next;
    rememberedTab.set(wsId(), next);
    // Moving tabs drops the Trash tick: it is never restored after coming back
    // from another page (R37).
    discardProtectionApproval();
    lastResults = null;
    consoleItem = '';
    renderConsole();
    document.getElementById('fileJanitorTab-' + next)?.focus?.();
    syncUrl();
  }

  // ------------------------------------------------------------- URL state
  //
  // The console is addressable so a notification can point at it, and so Back
  // behaves the way a modal should. Only File Janitor's own parameters are ever
  // touched: unrelated workspace URL state is preserved on both open and close
  // (FR-117, FR-124).

  function syncUrl(options = {}) {
    if (typeof window === 'undefined' || !window.history || !window.location) return;
    const url = new URL(window.location.href);
    const before = url.search;
    if (stationBuildOpen() && consoleOpen) url.searchParams.set('station', 'build');
    else url.searchParams.delete('station');
    if (consoleOpen) {
      url.searchParams.set('panel', CONSOLE_PANEL_PARAM);
      if (
        draftEnabled &&
        consoleTab === 'review' &&
        lastBatch?.id &&
        linkedBatchID === lastBatch.id
      )
        url.searchParams.set('batch_id', lastBatch.id);
      if (consoleTab && consoleTab !== 'review') {
        url.searchParams.set('tab', consoleTab);
      } else {
        url.searchParams.delete('tab');
      }
      if (consoleItem) {
        url.searchParams.set('item', consoleItem);
      } else {
        url.searchParams.delete('item');
      }
    } else {
      url.searchParams.delete('panel');
      url.searchParams.delete('tab');
      url.searchParams.delete('item');
      if (url.searchParams.get('review') === 'downloads') url.searchParams.delete('review');
    }
    if (url.search === before) return;
    const method = options.replace ? 'replaceState' : 'pushState';
    if (typeof window.history[method] !== 'function') return;
    window.history[method](consoleHistoryState(), '', url.toString());
  }

  // History can return to a depot visit; a copied URL remains an ordinary
  // review link. Presentation never comes from an approval or query param.
  function consoleHistoryState() {
    return {
      ...window.history.state,
      fileJanitor: consoleOpen,
      fileJanitorDepot: consoleOpen && fromMapDepot()
    };
  }

  // applyUrlState opens or closes the console to match the URL. It runs on load
  // and on popstate, which is what makes Back close a deep-linked console
  // without leaving the workspace (FR-124).
  function applyUrlState(options = {}) {
    if (disposed) return;
    if (typeof window === 'undefined' || !window.location) return;
    const params = new URLSearchParams(window.location.search || '');
    const wants = params.get('panel') === CONSOLE_PANEL_PARAM;
    if (consoleOpen && filingInFlight()) {
      // Back cannot discard a pending receipt. Restore this visit in history;
      // Back works normally again once the request settles.
      syncUrl();
      return;
    }
    if (!wants) {
      if (consoleOpen) close({ keepUrl: true });
      return;
    }
    stationBuildWorkspace = params.get('station') === 'build' ? wsId() : '';
    const tab = validTab(params.get('tab'));
    const item = String(params.get('item') || '');
    const requestedBatch = params.get('batch_id') || '';
    const batch = /^[A-Za-z0-9_-]{1,128}$/.test(requestedBatch) ? requestedBatch : '';
    if (draftEnabled && batch !== linkedBatchID) {
      linkedBatchID = batch;
      resetPicture();
      resetReviewDraft();
      selected.clear();
      trashMarked.clear();
      if (consoleOpen) void loadBatch();
    }
    if (consoleOpen) {
      if (downloadsReviewRequested() !== Boolean(lastStatus?.downloads_review)) {
        invalidateFolderState();
        lastStatus = null;
        void refresh();
      }
      // The URL is authoritative here, and an absent `tab` means Review — that
      // is exactly how Review is encoded (it is the default, so it is omitted).
      // Keeping the current tab instead made Back from Settings appear to do
      // nothing: the entry it returned to said Review, and the console stayed
      // on Settings (FR-124).
      consoleTab = tab || 'review';
      consoleItem = item;
      if (item && consoleTab === 'review') {
        reviewView = 'all';
        locatedCandidateID = '';
        filter = '';
        pageOffset = 0;
        void loadBatch();
      }
      renderConsole();
      return;
    }
    const depot = window.history?.state?.fileJanitorDepot && firstVisible(MAP_DEPOT);
    open({ source: depot ? 'map-depot' : options.source || 'url', trigger: depot, tab, item });
    // The URL already says what it says; rewriting it here would push a
    // duplicate entry and make one Back press appear to do nothing.
    syncUrl({ replace: true });
  }

  // ------------------------------------------------------- subscriptions
  //
  // The Map station and the Details card show state this module owns. They
  // subscribe rather than poll, so a scan finishing updates every surface at
  // once instead of only whichever one happens to repaint next.

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  function notifySubscribers() {
    if (disposed) return;
    const actionState = getActionState();
    updateSelectionSummary();
    const statusLine = document.getElementById('fileJanitorConsoleStatus');
    const count = document.getElementById('fileJanitorReviewCount');
    const pending = pendingCount();
    if (statusLine) {
      const label = consoleActivityLabel(activityState(lastStatus));
      if (statusLine.textContent !== label) statusLine.textContent = label;
    }
    if (count) {
      const label = pending > 0 ? String(pending) : '';
      if (count.textContent !== label) count.textContent = label;
      count.hidden = pending <= 0 || showingDecisionReview();
    }
    const notice = document.getElementById('fileJanitorReadStatus');
    if (notice) {
      const sources = [actionState.status, actionState.batch];
      const failed = sources.some(source => source.state === 'unavailable');
      const loading = sources.some(source => source.state === 'loading');
      const text = failed
        ? 'Filing information is unavailable. Last known details may be out of date.'
        : loading
          ? 'Checking Filing. Last known details may be out of date.'
          : '';
      if (notice.getAttribute('data-read-status') !== text) {
        notice.setAttribute('data-read-status', text);
        notice.textContent = text;
        if (failed)
          notice.appendChild(
            button('Retry Filing', 'fj-btn fj-btn-secondary', () => void refresh())
          );
      }
      notice.hidden = !text;
    }
    const snapshot = { ...stationState(), workspaceId: wsId(), generation, actionState };
    subscribers.forEach(listener => {
      try {
        listener(snapshot);
      } catch (_) {
        // A broken listener must not stop the others, and must never take the
        // console down with it.
      }
    });
    if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
      document.dispatchEvent(
        new CustomEvent('ori:file-janitor-changed', { detail: { state: snapshot } })
      );
    }
  }

  // setupWizardOwnsSetup reports whether this workspace's blueprint declares a
  // Setup Wizard. A workspace created before the blueprint declared one keeps
  // the original card, so nobody loses their way to set up.
  function setupWizardOwnsSetup() {
    const status = window.SetupWizard?.getStatus?.();
    return Boolean(status && status.applicable);
  }

  // setupAwaitingAutomationApproval reports that this workspace's wizard exists
  // and has not finished — the window in which unattended work must not be
  // switched on from anywhere but the step that describes it.
  function setupAwaitingAutomationApproval() {
    const status = window.SetupWizard?.getStatus?.();
    return Boolean(status && status.applicable && status.state !== 'ready');
  }

  async function loadSetupReview(choice) {
    const id = wsId();
    if (!id) return null;
    // A background read must not overwrite the terms the person is reviewing.
    if (!choice && (setupDraft || setupSelection)) return setupReview;
    const sequence = ++setupReviewRequest;
    try {
      const response = await fetch(
        apiBase(id) + '/setup-review' + (stationBuildOpen() ? '?station=build' : ''),
        choice
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(choice)
            }
          : undefined
      );
      const body = await response.json();
      if (!response.ok)
        throw new Error(body.error?.message || body.message || 'Could not review folder setup.');
      if (!disposed && sequence === setupReviewRequest && id === wsId()) {
        setupReview = body.review || null;
        if (
          !choice &&
          [
            'review',
            'choose_folder',
            'preparation_incomplete',
            'preparation_changed',
            'folder_unavailable',
            'folder_conflict'
          ].includes(setupReview?.state)
        ) {
          // The console and wizard can request the initial projection at once.
          // Whichever read wins must repaint the current folder step too; an
          // earlier superseded read cannot leave it on the picker fallback.
          window.SetupWizard?.registerStepRenderer?.('directory', directoryStepRenderer);
          if (['preparation_incomplete', 'preparation_changed'].includes(setupReview?.state))
            window.SetupWizard?.registerStepRenderer?.('automation_review', automationStepRenderer);
        }
        notifySubscribers();
      }
    } catch (error) {
      if (!disposed && sequence === setupReviewRequest && id === wsId()) {
        setupReview = null;
        notifySubscribers();
      }
      if (choice) throw error;
    }
    return setupReview;
  }

  function isPreparedResult(result) {
    return Boolean(
      result &&
      result.privacy_mode === 'metadata_only' &&
      result.operation_id &&
      result.root_id &&
      typeof result.completed_at === 'string' &&
      !result.completed_at.startsWith('0001-') &&
      Number.isSafeInteger(result.eligible_count) &&
      result.eligible_count >= 0 &&
      Number.isSafeInteger(result.ineligible_count) &&
      result.ineligible_count >= 0 &&
      ((result.outcome === 'batch' && result.batch_id && result.eligible_count > 0) ||
        (result.outcome === 'no_eligible' && result.eligible_count === 0 && !result.batch_id))
    );
  }

  function preparationCurrent(intent) {
    return (
      !disposed &&
      preparation === intent &&
      wsId() === intent.id &&
      window.location?.pathname === intent.path
    );
  }

  function currentPreview() {
    if (
      !firstPreview ||
      setupReview?.state !== 'prepared' ||
      setupReview.result?.operation_id !== firstPreview.operation_id ||
      statusLoadState !== 'ready' ||
      batchLoadState !== 'loaded' ||
      firstPreview.root_id !== lastStatus?.settings?.root_id ||
      lastStatus?.readiness?.state === 'needs_attention' ||
      lastStatus?.privacy?.consent_required ||
      scanning ||
      scanFailed ||
      (lastBatch?.id || '') !== (firstPreview.batch_id || '') ||
      pendingCount() !== firstPreview.eligible_count
    )
      return null;
    return {
      id: firstPreview.operation_id,
      rootId: firstPreview.root_id,
      batchId: firstPreview.batch_id || '',
      count: pendingCount(),
      consoleOpen
    };
  }

  async function landOnPreparedReview(result, intent, ctx) {
    // Wizard readiness publishes a capability refresh. Let that start before
    // our own canonical Filing read, so it cannot supersede the handoff's read.
    if (ctx && intent.ownsOverlay()) await ctx.refresh?.();
    if (!preparationCurrent(intent)) return;
    // Refresh even after dismissal. Reading authority is not permission to
    // reopen the panel or navigate the person back to it.
    await refresh();
    if (!preparationCurrent(intent)) return;
    const observed = setupReview?.state === 'prepared' && setupReview.result;
    if (
      statusLoadState !== 'ready' ||
      result.root_id !== lastStatus?.settings?.root_id ||
      !isPreparedResult(observed) ||
      observed.operation_id !== result.operation_id ||
      observed.root_id !== result.root_id ||
      observed.batch_id !== result.batch_id
    )
      return;
    firstPreview = observed;
    if (currentPreview()?.count === 0) emptyReviewState = 'no_proposals';
    if (ctx) {
      if (
        !intent.ownsOverlay() ||
        !currentPreview() ||
        window.SetupWizard?.getStatus?.()?.state !== 'ready'
      )
        return;
      ctx.setBusy?.(false, '');
      // A ready wizard's close is synchronous; leave focus with Filing only for
      // this intentional handoff, not when a new overlay has since opened.
      const consoleAtClose = consoleVisit;
      const closed = await window.SetupWizard.close?.();
      if (
        !closed ||
        !preparationCurrent(intent) ||
        consoleAtClose !== consoleVisit ||
        !currentPreview()
      )
        return;
      setPreparationRoute(setupReview.operation_id);
      open({ tab: 'review', source: 'folder-preparation' });
    } else {
      if (!intent.ownsOverlay() || !currentPreview()) return;
      setPreparationRoute(setupReview.operation_id);
      // The finally block redraws this visit without changing its focus owner.
      syncUrl({ replace: true });
    }
    intent.focusReview = true;
  }

  // One host-rendered consent card serves the console and the existing wizard's
  // folder step. A read never grants; only the explicit final button prepares.
  function setPreparationRoute(operationID) {
    if (!window.history?.replaceState || !window.location?.href) return;
    const url = new URL(window.location.href);
    if (operationID) url.searchParams.set('preparation', operationID);
    else {
      url.searchParams.delete('preparation');
      url.searchParams.delete('batch_id');
    }
    window.history.replaceState(consoleHistoryState(), '', url.toString());
  }

  async function requestStopBuild(operation_id) {
    const r = await fetch(apiBase(wsId()) + '/stop-preparation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation_id })
    });
    if (!r.ok) throw Error();
  }
  function stationBuildPreview() {
    // The same inert depot as the map, not a live station or a build action.
    const svg = window.OriWorkspaceBuildingArt?.svgForVariant('depot', { context: 'station' });
    if (!svg) return null;
    const preview = el('div', 'fj-build-preview');
    preview.setAttribute('role', 'img');
    preview.setAttribute(
      'aria-label',
      'Filing station preview: a depot with a folder sign and sorting conveyor.'
    );
    preview.innerHTML = svg;
    preview.appendChild(el('span', 'fj-build-preview-label', 'Map preview'));
    return preview;
  }

  function renderLinkedSetupReview(host, ctx) {
    const review = setupReview;
    if (
      !review ||
      ![
        'review',
        'choose_folder',
        'preparation_incomplete',
        'preparation_changed',
        'folder_unavailable',
        'folder_conflict'
      ].includes(review.state)
    )
      return false;
    const selectedFolder = (review.candidates || []).find(
      item => item.reference_id === review.reference_id
    );
    const region = el('section', 'fj-setup-review');
    region.setAttribute('aria-label', 'Review Filing permissions');
    if (ctx && preparation) {
      region.appendChild(el('p', 'fj-sub', 'Preparing your preview…'));
      host.appendChild(region);
      return true;
    }
    let card = region;
    if (review.build_station && review.state === 'review' && !review.operation_id) {
      const preview = stationBuildPreview();
      if (preview) {
        region.classList.add('fj-build-review');
        region.appendChild(preview);
        card = el('div', 'fj-build-permissions');
        region.appendChild(card);
      }
    }
    card.appendChild(
      el(
        'h3',
        'fj-title',
        review.state === 'preparation_changed'
          ? 'Preparation changed'
          : review.operation_id
            ? 'Finish preparing your review'
            : review.build_station && selectedFolder
              ? 'Build a Filing station for ' + safeName(selectedFolder.name)
              : selectedFolder
                ? 'Allow filing in ' + safeName(selectedFolder.name)
                : 'Choose which folder to file'
      )
    );
    const candidate = selectedFolder || (review.candidates || [])[0];
    const message = el('p', 'fj-sub');
    if (!ctx) {
      message.setAttribute('role', 'status');
      message.setAttribute('aria-live', 'polite');
    }
    // The wizard already announces ctx.setBusy; a second live region here
    // would repeat every stage. Errors still become their own alert below.
    card.appendChild(message);
    const repaint = async (choice, control) => {
      if (busy || preparation || setupDraft || review !== setupReview) return;
      const draft = {};
      setupDraft = draft;
      card.querySelectorAll?.('input, select, button').forEach(node => (node.disabled = true));
      message.textContent = 'Updating the permission review…';
      let problem = '';
      try {
        await loadSetupReview(choice);
      } catch (error) {
        problem = error.message;
      }
      if (setupDraft !== draft) return;
      setupDraft = null;
      if (!card.isConnected) {
        // A status repaint may have replaced the disabled copy while we read.
        if (ctx) window.SetupWizard?.registerStepRenderer?.('directory', directoryStepRenderer);
        else if (consoleOpen) renderConsole();
        return;
      }
      clear(host);
      if (problem || !setupReview) {
        message.setAttribute('role', 'alert');
        message.textContent =
          problem || 'Setup changed. Close this review and open current settings.';
        host.appendChild(message);
      }
      if (!renderLinkedSetupReview(host, ctx)) {
        host.appendChild(
          button('Refresh folder review', 'fj-btn fj-btn-secondary', () => void refresh())
        );
      }
      const target = document.getElementById(control.id);
      if (isVisibleFocusTarget(target)) target.focus();
      else host.querySelector('button')?.focus();
    };
    if (!review.build_station && !setupSelection && (review.candidates || []).length > 1) {
      const label = el('label', 'fj-label', 'Attached folder');
      const select = el('select', 'fj-input');
      select.id = 'fileJanitorReviewFolder';
      select.setAttribute('aria-label', 'Attached folder');
      const placeholder = el('option', '', 'Choose which folder to file');
      placeholder.value = '';
      select.appendChild(placeholder);
      review.candidates.forEach(item => {
        const option = el('option', '', safeName(item.name) + ' — ' + item.path);
        option.value = item.reference_id;
        select.appendChild(option);
      });
      select.value = review.reference_id || '';
      select.disabled = Boolean(review.operation_id) || busy || Boolean(setupDraft);
      select.addEventListener('change', () => {
        if (select.value)
          void repaint(
            { reference_id: select.value, monitoring: Boolean(review.monitoring) },
            select
          );
      });
      label.appendChild(select);
      card.appendChild(label);
    }
    if (selectedFolder) {
      card.appendChild(el('p', 'fj-setup-folder', safeName(selectedFolder.name)));
      const details = el('details', 'fj-setup-details');
      if (setupSelection) details.open = true;
      details.appendChild(el('summary', '', 'Folder details'));
      details.appendChild(el('p', 'fj-setup-path', selectedFolder.path));
      card.appendChild(details);
    }
    const terms = review.terms || {};
    const disclosure = el('ul', 'fj-disclosure');
    [
      review.build_station
        ? 'Filing is added to this workspace. Your manager explains suggestions. No folder is created.'
        : terms.defer_destination
          ? 'No folder is created now. Filed/ is used only when you choose By kind and press File.'
          : 'Create or reuse Filed/ inside this folder. This changes the folder on disk.',
      'Scan top-level file names, types, sizes, and dates once. No file contents are opened.',
      review.build_station
        ? 'Nothing moves until you press File. You can undo a filing. Reading inside a file always needs separate approval.'
        : 'Nothing is moved or sent to Trash in this preview. Both require separate approval.',
      // Filing ends the write access agents had there (linked-folder-becomes-
      // place PRD 42).
      selectedFolder?.agents_change
        ? 'After this, agents can no longer change files in ' + safeName(selectedFolder.name) + '.'
        : ''
    ]
      .filter(Boolean)
      .forEach(line => disclosure.appendChild(el('li', 'fj-disclosure-item', line)));
    card.appendChild(disclosure);
    const monitorLabel = el('label', 'fj-setup-monitor');
    const monitor = el('input');
    monitor.type = 'checkbox';
    monitor.id = 'fileJanitorReviewMonitoring';
    monitor.checked = Boolean(review.monitoring);
    monitor.disabled =
      busy || Boolean(setupDraft) || Boolean(review.operation_id) || !review.reference_id;
    monitor.addEventListener('change', () => {
      const choice = setupSelection
        ? { selection_token: setupSelection, monitoring: monitor.checked }
        : { reference_id: review.reference_id, monitoring: monitor.checked };
      void repaint(choice, monitor);
    });
    monitorLabel.appendChild(monitor);
    monitorLabel.appendChild(
      el(
        'span',
        '',
        review.build_station
          ? 'Also watch for new files and look once a day'
          : 'Also watch new arrivals and run a daily scan'
      )
    );
    card.appendChild(monitorLabel);
    card.appendChild(
      el(
        'p',
        'fj-sub fj-sub-muted',
        review.monitoring
          ? 'Watch top-level ' +
              (terms.watch_events || []).join(' / ') +
              ' events after a ' +
              terms.debounce_seconds +
              '-second delay; skip Filed/. Daily scan at ' +
              terms.daily_scan_local_time +
              ' (' +
              terms.timezone +
              '). Files still settling are excluded. Nothing moves automatically.'
          : 'Manual scans only. No watcher or daily scan will run.'
      )
    );
    if (review.state === 'preparation_changed')
      message.textContent =
        'The folder or permissions changed. This old confirmation cannot continue. Stop here to keep any saved setup, then review current settings.';
    if (review.state === 'folder_unavailable')
      message.textContent =
        'This attached folder is unavailable. Restore access or choose another folder.';
    if (review.state === 'folder_conflict')
      message.textContent =
        'Another workspace already manages an overlapping folder. Choose another folder.';
    const actions = el('div', 'fj-actions');
    const confirm = button(
      review.operation_id
        ? 'Retry preparation'
        : review.build_station
          ? 'Build the station'
          : 'Allow filing in ' + safeName(candidate?.name, 'folder'),
      'fj-btn fj-btn-primary',
      async () => {
        if (
          busy ||
          preparation ||
          setupDraft ||
          review !== setupReview ||
          !['review', 'preparation_incomplete'].includes(review.state)
        )
          return;
        const visit = consoleVisit;
        const mode = workspaceViewMode();
        const intent = {
          id: wsId(),
          station: review.build_station === true,
          path: window.location?.pathname,
          ownsOverlay: () =>
            workspaceViewMode() === mode &&
            (ctx
              ? ctx.isCurrentOverlay?.()
              : consoleOpen && consoleTab === 'review' && visit === consoleVisit)
        };
        const token = !review.operation_id ? setupSelection : '';
        setupSelection = null;
        preparation = intent;
        const stationChanged = () => {
          if (intent.station)
            document.dispatchEvent(
              new CustomEvent('ori:station-action-changed', { detail: { workspaceId: intent.id } })
            );
        };
        stationChanged();
        if (review.build_station && mode === 'map' && !ctx) close();
        void buildObserver?.watch(intent.id, !review.operation_id, () =>
          preparationCurrent(intent)
        );
        confirm.disabled = true;
        monitor.disabled = true;
        showError('');
        if (ctx) ctx.setBusy?.(true, 'Preparing your preview…');
        else if (consoleOpen) renderConsole();
        notifySubscribers();
        try {
          const response = await fetch(
            apiBase(intent.id) + '/prepare-review' + (review.build_station ? '?station=build' : ''),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                reference_id: review.reference_id,
                ...(token ? { selection_token: token } : {}),
                monitoring: Boolean(review.monitoring),
                review_revision: review.review_revision
              })
            }
          );
          const body = await response.json().catch(() => ({}));
          if (!response.ok)
            throw new Error(
              body.error?.message ||
                body.message ||
                'Setup was saved but preparation stopped. Retry this workspace, not creation.'
            );
          if (
            !isPreparedResult(body.preparation?.result) ||
            body.preparation?.workspace_id !== review.workspace_id
          ) {
            throw new Error(
              'The initial result could not be confirmed. Reload this workspace to observe the accepted preparation; do not create again.'
            );
          }
          if (review.build_station && preparationCurrent(intent)) {
            stationBuildWorkspace = '';
            await window.WorkspaceCapabilities?.reloadAfterStationBuild?.();
          }
          if (preparationCurrent(intent))
            await landOnPreparedReview(body.preparation.result, intent, ctx);
        } catch (error) {
          if (!preparationCurrent(intent)) return;
          // A lost response can still have a saved result. Re-read authority;
          // the retry control must never retain its old reviewed revision.
          await refresh();
          if (!preparationCurrent(intent)) return;
          if (setupReview?.state === 'prepared' && isPreparedResult(setupReview.result)) {
            await landOnPreparedReview(setupReview.result, intent, ctx);
          } else {
            intent.error = error.message;
          }
        } finally {
          if (preparationCurrent(intent)) {
            preparation = null;
            if (ctx && intent.ownsOverlay()) {
              ctx.setBusy?.(false, '');
              window.SetupWizard?.registerStepRenderer?.('directory', directoryStepRenderer);
              window.SetupWizard?.registerStepRenderer?.(
                'automation_review',
                automationStepRenderer
              );
              if (intent.error) ctx.setError?.(intent.error);
            }
            if (consoleOpen) {
              if (intent.error && intent.ownsOverlay()) lastErrorMessage = intent.error;
              renderConsole();
              if (intent.focusReview) document.getElementById(CONSOLE_TITLE_ID)?.focus();
            }
            notifySubscribers();
          } else if (preparation === intent) {
            preparation = null;
          }
          stationChanged();
        }
      }
    );
    confirm.setAttribute('data-filing-permission', 'confirm');
    confirm.disabled =
      busy || Boolean(setupDraft) || !['review', 'preparation_incomplete'].includes(review.state);
    actions.appendChild(confirm);
    const change = button('Choose another folder', 'fj-btn fj-btn-secondary', () => {
      if (busy || setupDraft) return;
      const suggestion = lastStatus?.suggestion;
      if (suggestion?.review_selected_folder) {
        setupSelection = null;
        setupReview = null;
        clear(host);
        renderExpansionFolderChoice(host, ctx, suggestion);
        host.querySelector('button')?.focus();
      } else if (ctx) void chooseFolder(ctx);
      else {
        clear(host);
        renderSetupCard(host, lastStatus || {});
      }
    });
    change.disabled = busy || Boolean(setupDraft) || Boolean(review.operation_id);
    if (!review.build_station) actions.appendChild(change);
    if (setupSelection) actions.appendChild(deferExpansionFolder(ctx));
    if (review.operation_id) {
      const stop = button('Stop here — keep saved setup', 'fj-btn fj-btn-secondary', async () => {
        if (busy) return;
        busy = true;
        stop.disabled = true;
        ctx?.setBusy?.(true, 'Stopping unstarted preparation…');
        try {
          const response = await fetch(apiBase(wsId()) + '/stop-preparation', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operation_id: review.operation_id })
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok)
            throw new Error(
              body.message ||
                body.error?.message ||
                'Preparation could not be stopped. Reload its current state.'
            );
          busy = false;
          ctx?.setBusy?.(false, '');
          await window.SetupWizard?.close?.();
          await window.SetupWizard?.refresh?.();
          await refresh();
        } catch (error) {
          message.setAttribute('role', 'alert');
          message.textContent = error.message;
        } finally {
          busy = false;
          stop.disabled = false;
          ctx?.setBusy?.(false, '');
        }
      });
      stop.disabled = busy;
      actions.appendChild(stop);
      card.appendChild(
        el(
          'p',
          'fj-sub',
          'Stopping pauses monitoring and prevents unstarted preparation. This workspace, saved access, Filed/ and any existing result are kept; nothing already done is undone.'
        )
      );
    }
    card.appendChild(actions);
    host.appendChild(region);
    return true;
  }

  // renderSetupEntry is the compact stand-in for the retired setup card: it
  // says what state setup is in and opens the wizard.
  function renderSetupEntry(host) {
    const setup = window.SetupWizard?.getStatus?.() || {};
    const card = el('section', 'fj-card');
    const head = el('div', 'fj-head');
    const heading = el('div', 'fj-heading');
    const title = el('h2', 'fj-title', 'Filing');
    title.id = 'fileJanitorTitle';
    heading.appendChild(title);
    heading.appendChild(
      el(
        'p',
        'fj-sub',
        setup.state === 'needs_attention'
          ? 'Something this workspace depends on stopped working.'
          : 'Setup is not finished. Nothing is scanned or moved until it is.'
      )
    );
    head.appendChild(heading);
    head.appendChild(
      stateBadge(setup.state === 'needs_attention' ? 'needs_attention' : 'setup_required')
    );
    card.appendChild(head);

    const actions = el('div', 'fj-actions');
    const open = button(
      setup.state === 'needs_attention' ? 'Repair setup' : 'Continue setup',
      'fj-btn fj-btn-primary',
      () => window.SetupWizard?.open?.()
    );
    open.id = 'fileJanitorOpenSetup';
    actions.appendChild(open);
    card.appendChild(actions);
    card.appendChild(errorRegion());
    host.appendChild(card);
  }

  // statsLine states what is waiting and when Ori last looked — the two facts
  // that tell the user whether this workspace is doing anything.
  function statsLine() {
    const settings = (lastStatus && lastStatus.settings) || {};
    const parts = [];

    const pending = (lastBatch && lastBatch.summary && lastBatch.summary.proposed) || 0;
    parts.push(
      pending === 0
        ? 'No files waiting for review'
        : pending + (pending === 1 ? ' file waiting for review' : ' files waiting for review')
    );

    const when = lastBatch && formatWhen(lastBatch.completed_at || lastBatch.started_at);
    if (when) parts.push('last scan ' + when);

    // What happens next, in the user's own words: a daily time they set, or a
    // plain statement that nothing is scheduled while paused.
    if (manualScansOnly(settings)) {
      parts.push('manual scans only');
    } else if (settings.paused) {
      parts.push('automatic scanning paused');
    } else if (settings.daily_scan_local_time) {
      parts.push('next catch-up at ' + settings.daily_scan_local_time);
    }
    return parts.join(' · ') + '.';
  }

  function refreshStats() {
    const node = document.getElementById('fileJanitorStats');
    if (node) node.textContent = statsLine();
  }

  function refreshCompactAction() {
    const node = document.getElementById('fileJanitorCardOpen');
    if (!node || !lastStatus) return;
    node.textContent = compactPrimaryAction(lastStatus).label;
  }

  // ------------------------------------------------------------------ actions

  async function browse() {
    if (busy) return;
    showError('');
    try {
      const response = await fetch('/api/folder-picker/select-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Choose the folder to file' })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success)
        throw new Error(result.error || 'Folder picker unavailable');
      if (result.selected && result.path) {
        const input = document.getElementById('fileJanitorPath');
        if (input) input.value = result.path;
        if (typeof syncSetupConfirmEnabled === 'function') syncSetupConfirmEnabled();
      }
    } catch (error) {
      showError(error.message || 'Could not open the folder picker.');
    }
  }

  async function confirmSetup(path) {
    const id = wsId();
    if (!id || busy) return;
    const trimmed = String(path || '').trim();
    if (!trimmed) {
      showError('Choose a folder to file.');
      return;
    }
    busy = true;
    showError('');
    const confirm = document.getElementById('fileJanitorConfirm');
    if (confirm) confirm.disabled = true;
    try {
      const response = await fetch(apiBase(id) + '/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: trimmed })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = result.error || result;
        throw new Error((apiError && apiError.message) || 'Ori could not set up this folder.');
      }
      render(result.status);
    } catch (error) {
      if (confirm) confirm.disabled = false;
      showError(error.message || 'Ori could not set up this folder.');
    } finally {
      busy = false;
    }
  }

  // scanNow runs a real scan. It reports honestly when a scan finds nothing:
  // silence would be indistinguishable from a broken button.
  async function scanNow({ adoptNew = false } = {}) {
    const scope = requestScope();
    const id = scope.id;
    if (!id || busy || disposed) return;
    // An open review is kept when a scan finds something newer, so the picture the
    // person is looking at never swaps by itself. After Undo all the person pressed
    // "Scan again to review them" to leave that finished review behind: the newest
    // scan is the one they asked for.
    const pinnedReview =
      !adoptNew &&
      draftEnabled &&
      lastBatch?.id &&
      (consoleOpen || selected.size + trashMarked.size > 0)
        ? lastBatch.id
        : '';
    busy = true;
    scanning = true;
    scanFailed = false;
    notifySubscribers();
    reviewStatusMessage = '';
    showError('');
    refreshActivity();
    const control = document.getElementById('fileJanitorScan');
    if (control) {
      control.disabled = true;
      control.textContent = 'Scanning…';
    }
    try {
      const response = await fetch(apiBase(id) + '/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = result.error || result;
        throw new Error((apiError && apiError.message) || 'The scan could not run.');
      }
      if (!scopeCurrent(scope)) return;
      returnVisit = null;
      linkedBatchID = pinnedReview;
      setPreparationRoute('');
      await loadBatch();
      if (!scopeCurrent(scope)) return;
      if (result.created && pinnedReview && result.batch?.id !== pinnedReview) {
        newerScanID = result.batch?.id || '';
        renderBatch();
      }
      if (!result.created) {
        if (!lastBatch) {
          emptyReviewState = 'scan_empty';
        } else {
          reviewStatusMessage =
            'Scan complete — nothing new to file. The current review is unchanged.';
        }
        renderBatch();
      }
    } catch (error) {
      if (scopeCurrent(scope)) {
        scanFailed = true;
        showError(error.message || 'The scan could not run.');
      }
    } finally {
      if (scopeCurrent(scope)) {
        busy = false;
        scanning = false;
        renderBatch();
        updateSelectionSummary();
        notifySubscribers();
        refreshActivity();
        const done = document.getElementById('fileJanitorScan');
        if (done) {
          done.disabled = false;
          done.textContent = 'Scan now';
        }
      }
    }
  }

  function refreshActivity() {
    const node = document.getElementById('fileJanitorActivity');
    if (!node) return;
    const activity = activityState(lastStatus);
    node.textContent = '';
    node.appendChild(el('span', 'fj-card-fact-main', activity.label));
    const stateClass = activity.id.replace(/_/g, '-');
    node.className = 'fj-card-fact-value fj-badge fj-badge-' + stateClass;
    let card = node.parentElement || node.parent || null;
    while (
      card &&
      !String(card.className || '')
        .split(/\s+/)
        .includes('fj-card')
    ) {
      card = card.parentElement || card.parent || null;
    }
    if (card) card.className = 'fj-card is-' + stateClass;
  }

  // setPaused stops or resumes the unattended work. The panel repaints from the
  // server's answer, so the badge and controls reflect what was actually saved.
  async function setPaused(paused) {
    const id = wsId();
    if (!id || busy) return;
    busy = true;
    showError('');
    const control = document.getElementById('fileJanitorPause');
    if (control) control.disabled = true;
    try {
      const response = await fetch(apiBase(id) + '/pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = body.error || body;
        throw new Error((apiError && apiError.message) || 'Ori could not change that setting.');
      }
      busy = false;
      render(body.status);
      await loadBatch();
      await loadHistory();
      return;
    } catch (error) {
      showError(error.message || 'Ori could not change that setting.');
    } finally {
      busy = false;
      const done = document.getElementById('fileJanitorPause');
      if (done) done.disabled = false;
    }
  }

  // submitDecisions records review decisions server-side and repaints from the
  // response, so what the page shows is what was actually stored.
  function submitDecisions(decisions) {
    const scope = requestScope();
    const write = decisionWriteChain.then(() => saveDecisions(decisions, scope));
    decisionWriteChain = write.catch(() => false);
    pendingDecisionWrites.add(write);
    void write.finally(() => pendingDecisionWrites.delete(write));
    return write;
  }

  async function saveDecisions(decisions, scope) {
    const id = scope.id;
    if (!id || !decisions || decisions.length === 0 || !scopeCurrent(scope)) return false;
    showError('');
    try {
      const response = await fetch(apiBase(id) + '/decisions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decisions })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = result.error || result;
        throw new Error((apiError && apiError.message) || 'That change could not be saved.');
      }
      if (scopeCurrent(scope))
        decisions.forEach(decision => failedDecisionIDs.delete(decision.candidate_id));
    } catch (error) {
      if (scopeCurrent(scope)) {
        decisions.forEach(decision => failedDecisionIDs.add(decision.candidate_id));
        showError(error.message || 'That change could not be saved.');
      }
    }
    if (!scopeCurrent(scope)) return false;
    // Repaint from the server either way, so a rejected change never lingers
    // on screen as though it had been saved.
    await loadBatch();
  }

  async function loadCategories() {
    const scope = requestScope();
    const id = scope.id;
    if (!id || disposed || categories.length) return;
    try {
      const response = await fetch(apiBase(id) + '/categories');
      if (!response.ok) return;
      const body = await response.json();
      if (scopeCurrent(scope)) categories = Array.isArray(body.categories) ? body.categories : [];
    } catch (_) {
      if (scopeCurrent(scope)) categories = [];
    }
  }

  // loadBatch fetches the newest batch still awaiting the user. Selection and
  // disclosure state survive a same-batch reload; a new batch clears both, and
  // candidates that became ineligible are dropped individually below.
  async function loadBatch({ syncRoute = true } = {}) {
    if (downloadsReviewRequested() && lastStatus?.downloads_review !== 'ready') return;
    const scope = requestScope();
    const id = scope.id;
    if (!id || disposed) return;
    const sequence = ++batchRequest;
    const current = () => scopeCurrent(scope) && sequence === batchRequest;
    const previousBatchID = lastBatch && lastBatch.id;
    candidateInspection = null;
    batchLoadState = 'loading';
    notifySubscribers();
    renderBatch();
    // Qualify stale data before even the category read can suspend this request.
    await loadCategories();
    if (!current()) return;

    try {
      const query =
        '?limit=' +
        PAGE_SIZE +
        '&offset=' +
        pageOffset +
        (filter ? '&filter=' + encodeURIComponent(filter) : '') +
        (consoleItem && consoleItem !== locatedCandidateID
          ? '&candidate_id=' + encodeURIComponent(consoleItem)
          : '');
      const batchPath = linkedBatchID
        ? '/batches/' + encodeURIComponent(linkedBatchID)
        : '/batches/latest';
      const response = await fetch(apiBase(id) + batchPath + query);
      if (!response.ok) throw new Error('batch failed');
      const body = await response.json();
      if (!current()) return;
      // An ordinary batch read can race a relink in another window. A saved
      // batch without the verified Downloads generation is not this inbox.
      if (
        downloadsReviewRequested() &&
        body.batch &&
        (!body.batch.root_id || body.batch.root_id !== lastStatus?.settings?.root_id)
      ) {
        throw new Error('batch belongs to another folder generation');
      }
      lastBatch = body.batch || null;
      if (lastBatch && emptyReviewState === 'no_proposals') reviewStatusMessage = '';
      emptyReviewState = lastBatch ? 'active' : previousBatchID ? 'completed' : emptyReviewState;
      lastCandidates = Array.isArray(body.candidates) ? body.candidates : [];
      if (lastBatch?.id && /^[0-9a-f]{64}$/.test(body.inspection_revision))
        candidateInspection = {
          batch_id: lastBatch.id,
          revision: body.inspection_revision,
          canReveal: true
        };
      batchTotal = Number(body.total) || 0;
      filteredTotal = Number(body.filtered_total) || 0;
      filterCounts = body.counts || {};
      if (consoleItem && consoleItem !== locatedCandidateID) {
        if (Number.isSafeInteger(body.offset) && body.offset >= 0) pageOffset = body.offset;
        locatedCandidateID = consoleItem;
        if (body.linked_candidate_found === false)
          reviewStatusMessage =
            'That linked file is no longer in this saved review. Other files remain available.';
      }
      batchLoadState = 'loaded';
      batchLoaded = true;

      // A last page can shrink after decisions. Fetch the corrected final page
      // immediately instead of rendering an empty out-of-range page.
      if (lastCandidates.length === 0 && filteredTotal > 0 && pageOffset >= filteredTotal) {
        const currentBatchID = lastBatch && lastBatch.id;
        if (currentBatchID !== previousBatchID) {
          selected = new Set();
          trashMarked = new Set();
          expandedCandidates = new Set();
        }
        pageOffset = Math.max(0, (Math.ceil(filteredTotal / PAGE_SIZE) - 1) * PAGE_SIZE);
        return loadBatch({ syncRoute });
      }
    } catch (_) {
      if (!current()) return;
      batchLoadState = 'error';
      notifySubscribers();
      // What was on screen can no longer be trusted: the tick and any retry key go.
      discardProtectionApproval();
      renderBatch();
      return;
    }

    // A different batch invalidates every decision made against the old one.
    if ((lastBatch && lastBatch.id) !== previousBatchID) {
      // What was said about the old review is not about this one.
      announce('');
      resetPicture();
      resetReviewDraft();
      selected = new Set();
      trashMarked = new Set();
      expandedCandidates = new Set();
    }
    dropIneligibleSelections();

    // A plan, a Trash tick or a retry key belongs to one review: when the review in
    // view is a different one, none of them carries over.
    if (!lastBatch || (plan && plan.batch_id !== lastBatch.id)) resetPlan();

    if (lastBatch) {
      // Resolve latest only once. A later scan is discoverable in the saved
      // batch picker, never an implicit replacement of the review in progress.
      if (!linkedBatchID) linkedBatchID = lastBatch.id;
      await Promise.all([loadReviewPicture(), loadSavedBatches(), loadReviewDraft()]);
      if (!current()) return;
      // The picture and the saved choices are two reads. If a change made in
      // another window landed between them they disagree; read both again once
      // rather than drawing a picture the next edit would be refused against.
      if (pictureLoadState === 'loaded' && reviewDraft && !pictureMatchesDraft()) {
        await Promise.all([loadReviewDraft(), loadReviewPicture()]);
        if (!current()) return;
        // The two reads straddled a change from somewhere else (R63).
        saySomethingChanged('Updated from another window.');
      }
      // A list the person had open stays open across a save: read the same page
      // again against the new revisions. One that has emptied (its own folder was
      // just unticked) closes rather than saying "0 of 0".
      if (pictureReopen) {
        const reopen = pictureReopen;
        pictureReopen = null;
        if (pictureMatchesDraft()) {
          await loadPictureFiles(reopen.section, reopen.key, reopen.offset, false);
          if (!current()) return;
          if (pictureMore?.state === 'loaded' && pictureMore.files.length === 0) {
            if (pictureMore.total > 0 && reopen.offset > 0)
              await loadPictureFiles(reopen.section, reopen.key, 0, false);
            else {
              pictureMore = null;
              pictureMoreRequest++;
            }
            if (!current()) return;
          }
        }
      }
    } else {
      resetPicture();
      await loadSavedBatches();
      if (!current()) return;
    }
    renderBatch();
    if (consoleOpen && consoleItem) focusRequestedItem();
    if (syncRoute && draftEnabled && consoleOpen) syncUrl({ replace: true });
    refreshStats();
    // Status arrives before the paged batch on a cold workspace load. Once the
    // queue count is known, promote Watching to Review ready on the compact
    // card instead of leaving two readouts that contradict each other.
    refreshActivity();
    refreshCompactAction();
    notifySubscribers();
  }

  async function refresh() {
    const scope = requestScope();
    const id = scope.id;
    if (!id || disposed) return;
    const sequence = ++statusRequest;
    const downloads = downloadsReviewRequested();
    const current = () =>
      scopeCurrent(scope) && sequence === statusRequest && downloads === downloadsReviewRequested();
    statusLoadState = 'loading';
    notifySubscribers();
    try {
      const response = await fetch(apiBase(id) + (downloads ? DOWNLOADS_REVIEW_QUERY : ''));
      const body = await response.json();
      if (!response.ok) {
        if (!downloads) throw new Error('status failed');
        if (current())
          render({
            applies: false,
            downloads_review: 'blocked',
            downloads_review_error: body.error?.message
          });
        return;
      }
      const status = body.status;
      if (!current()) return;
      if (typeof status?.applies !== 'boolean') throw new Error('invalid status');
      if (!preparation && !buildProgress?.revealing && !buildProgress?.running) {
        if (
          status.settings?.setup_preparation &&
          !status.settings.setup_preparation.scan_receipt_digest
        )
          void buildObserver?.watch(id, false, () => false);
        else if (buildProgress?.repair) {
          buildObserver?.reset();
          buildProgress = null;
        }
      }
      if (downloads && !['install', 'access', 'ready'].includes(status.downloads_review))
        throw new Error('invalid review status');
      if (
        !downloads &&
        (stationBuildOpen() || status?.applies) &&
        (!isConfigured(status) || status.settings?.setup_preparation)
      ) {
        await loadSetupReview();
      } else {
        setupReview = null;
      }
      if (!current()) return;
      // Install the status (and its managed-root reset) before adopting a
      // canonical receipt; otherwise the reset erases an empty initial result.
      const expansionJustLoaded =
        status?.suggestion?.review_selected_folder &&
        !lastStatus?.suggestion?.review_selected_folder;
      render(status);
      if (expansionJustLoaded)
        window.SetupWizard?.registerStepRenderer?.('directory', directoryStepRenderer);
      // Creation links only an operation identity, never counts or success
      // flags. The first-result message comes from its canonical receipt.
      const preparationID = new URLSearchParams(window.location?.search || '').get('preparation');
      if (setupReview?.state === 'result_unavailable') {
        reviewStatusMessage =
          'The accepted initial result cannot be confirmed from retained receipts. Nothing was rescanned. Choose Scan now if you want another scan.';
      }
      if (
        preparationID &&
        setupReview?.state === 'prepared' &&
        setupReview.operation_id === preparationID &&
        isPreparedResult(setupReview.result) &&
        setupReview.result.root_id === status.settings?.root_id
      ) {
        if (setupReview.result.outcome === 'no_eligible' && !lastBatch) {
          emptyReviewState = 'no_proposals';
          reviewStatusMessage =
            'Initial scan finished. No eligible files are ready for review. Files may still be settling; scan again when you choose.';
        }
      }
      const renderedScope = requestScope();
      const renderedSequence = statusRequest;
      if (status && status.applies && status.settings && status.settings.root_path) {
        await loadBatch({ syncRoute: !preparation });
        if (!scopeCurrent(renderedScope) || renderedSequence !== statusRequest) return;
        await loadHistory();
        await loadProtection();
        if (!restoringProtection) await resumeProtectionTrip();
      }
      return;
    } catch (_) {
      if (!current()) return;
      if (downloads) {
        render({
          applies: false,
          downloads_review: 'blocked',
          downloads_review_error:
            'Filing could not verify Downloads. Close and reopen the review to try again.'
        });
        return;
      }
      statusLoadState = 'unavailable';
      const host = mount();
      if (host && !lastStatus) host.hidden = true;
      notifySubscribers();
    }
  }

  function init(id) {
    const next = id || wsId();
    if (workspaceId && workspaceId !== next) dispose();
    disposed = false;
    workspaceId = next;
    if (!workspaceId) return;
    const epoch = generation;
    void refresh().then(() => {
      if (disposed || epoch !== generation || workspaceId !== next) return;
      // A deep link is honoured only after the first status is in: opening
      // beforehand would show a console that does not yet know whether the
      // workspace even has a folder (FR-117).
      applyUrlState({ source: 'deep-link' });
    });
  }

  if (typeof document !== 'undefined') {
    window.addEventListener?.('pageshow', () => void resumeProtectionTrip());
    document.addEventListener(WORKSPACE_VIEW_MODE_EVENT, () => syncSummaryVisibility());
    document.addEventListener('ori:workspace-next-action-rendered', () => syncSummaryVisibility());
    document.addEventListener('ori:filing-protection-ready', () => {
      void loadProtection().then(() => resumeProtectionTrip());
    });
    document.addEventListener('ori:capabilities-changed', () => {
      if (!disposed) void refresh();
    });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => init(), { once: true });
    } else {
      init();
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    // Back over a deep-linked console closes it and stays in the workspace,
    // rather than navigating away from a page the user never left (FR-124).
    window.addEventListener('popstate', () => applyUrlState({ source: 'popstate' }));
    window.addEventListener('keydown', event => {
      if (
        !consoleOpen ||
        consoleSuspended ||
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector?.('dialog:modal')
      )
        return;
      // A destructive confirmation owns Escape while it is on screen (FR-120), and
      // a File request that is in flight is not closed under.
      if (!canEscapeConsole()) return;
      event.preventDefault();
      close();
    });
  }

  // stationState answers, for the Map view, "does this workspace need me?".
  // The Janitor's setup card lives in the page body; a user working on the map
  // surface has no way to know a folder is still needed, and a workspace
  // awaiting setup looks exactly like a finished one. This lets the map show a
  // station without knowing anything about the Janitor's internals.
  // stationState answers, for the Map and the compact card, "does this
  // workspace need me?".
  //
  // The order is fixed and is the order of urgency (FR-95):
  //
  //   Needs attention → Setup needed → Consent required → <N> ready for review → Paused → Watching
  //
  // It is a priority rather than a lookup because these overlap constantly: a
  // paused janitor can still have twelve files waiting, and a broken one can be
  // both. Reporting the lower state in either case would hide the reason the
  // user needs to come back.
  /**
   * @typedef {'loading'|'ready'|'unavailable'|'not_applicable'} ActionSourceState
   * @typedef {'setup'|'repair'|'consent'|'review'|'history'|'retry'} ConsoleActionKind
   * @typedef {{state: ActionSourceState, stale: boolean}} ActionSource
   * @typedef {{id:string, completedAt:string, result:string, operation:string, undoable:boolean, counts:{applied:number,failed:number,stale:number}}} ActionReceipt
   * @typedef {object} ConsoleActionState
   * @property {string} workspaceId
   * @property {number} generation
   * @property {boolean|null} applies - null is unknown, never absent capability
   * @property {ActionSource} status
   * @property {ActionSource} batch
   * @property {ActionSource} history - unfiltered canonical receipt source
   * @property {ActionSource} historyList - visible filtered list only
   * @property {string} rootId
   * @property {string} batchId
   * @property {number|null} pendingCount
   * @property {number|null} needsReviewCount
   * @property {'manual'|'paused'|'watching'|null} mode
   * @property {boolean} scanning
   * @property {'idle'|'running'|'failed'} scanState
   * @property {string} readiness
   * @property {boolean} configured
   * @property {boolean} consentRequired
   * @property {string} emptyState
   * @property {ActionReceipt|null} latestReceipt
   * @property {readonly ConsoleActionKind[]} actionKinds
   */

  /** Public, immutable summary. No candidate content, folder paths, or approvals.
   * @returns {ConsoleActionState}
   */
  function reviewedFolderName() {
    if (setupReview?.state !== 'review' || !setupReview.reference_id) return '';
    const selected = (setupReview.candidates || []).filter(
      item => item.reference_id === setupReview.reference_id
    );
    return selected.length === 1 && String(selected[0].name || '').trim()
      ? safeName(selected[0].name)
      : '';
  }

  function getActionState() {
    const applies = typeof lastStatus?.applies === 'boolean' ? lastStatus.applies : null;
    const absent = statusLoadState === 'ready' && applies === false;
    const configured = applies === true && isConfigured(lastStatus);
    const source = (state, stale) => Object.freeze({ state, stale: Boolean(stale) });
    const status = source(
      absent ? 'not_applicable' : statusLoadState,
      statusLoadState !== 'ready' && lastStatus !== null
    );
    const batchState =
      absent || (statusLoadState === 'ready' && applies === true && !configured)
        ? 'not_applicable'
        : batchLoadState === 'loaded'
          ? 'ready'
          : batchLoadState === 'error'
            ? 'unavailable'
            : 'loading';
    const historyState =
      absent || (statusLoadState === 'ready' && applies === true && !configured)
        ? 'not_applicable'
        : historyLoadState;
    const settings = lastStatus?.settings || {};
    const actionKinds = [];
    if (
      statusLoadState !== 'ready' ||
      batchState === 'unavailable' ||
      historyState === 'unavailable'
    ) {
      actionKinds.push('retry');
    }
    if (statusLoadState === 'ready' && applies) {
      if (lastStatus?.readiness?.state === 'needs_attention') actionKinds.push('repair');
      else if (!configured || lastStatus?.readiness?.state === 'setup_required')
        actionKinds.push('setup');
      else if (lastStatus?.privacy?.consent_required) actionKinds.push('consent');
      else if (batchState === 'ready') actionKinds.push('review');
      if (historyState === 'ready' && latestReceipt) actionKinds.push('history');
    }
    return Object.freeze({
      workspaceId: wsId(),
      generation,
      applies,
      status,
      batch: source(batchState, batchState !== 'ready' && batchLoaded),
      history: source(historyState, historyState !== 'ready' && receiptLoaded),
      historyList: source(historyListLoadState, historyListLoadState !== 'ready' && historyLoaded),
      rootId: String(settings.root_id || ''),
      linkedFolderName: reviewedFolderName(),
      preparingPreview: preparation !== null,
      firstPreview: currentPreview(),
      preparationState: [
        'preparation_incomplete',
        'preparation_changed',
        'result_unavailable'
      ].includes(setupReview?.state)
        ? setupReview.state
        : '',
      batchId: String(lastBatch?.id || ''),
      pendingCount: batchLoaded ? pendingCount() : null,
      needsReviewCount: batchLoaded ? Number(lastBatch?.summary?.needs_review) || 0 : null,
      mode: !configured
        ? null
        : manualScansOnly(settings)
          ? 'manual'
          : settings.paused
            ? 'paused'
            : 'watching',
      scanning,
      scanState: scanning ? 'running' : scanFailed ? 'failed' : 'idle',
      readiness: String(lastStatus?.readiness?.state || ''),
      configured,
      consentRequired: Boolean(lastStatus?.privacy?.consent_required),
      emptyState: emptyReviewState,
      latestReceipt,
      actionKinds: Object.freeze(actionKinds)
    });
  }

  function stationState() {
    const b = buildProgress?.id === wsId() ? buildProgress : null;
    if (
      b &&
      b.operation_id &&
      b.part !== 'open' &&
      b.part !== 'plot' &&
      (preparation || b.running || b.repair || b.revealing)
    )
      return {
        applies: true,
        buildPart: b.part,
        value: b.line,
        description: b.repair ? 'Open Filing to repair this step.' : 'Nothing moves.',
        tone: b.repair ? 'attention' : 'idle'
      };
    if (!lastStatus || !lastStatus.applies) return { applies: false };
    const readiness = lastStatus.readiness || {};
    const settings = lastStatus.settings || {};
    const privacy = lastStatus.privacy || {};

    if (settings.stopped_station_part)
      return {
        applies: true,
        value: 'Preparation stopped',
        buildPart: settings.stopped_station_part,
        description: isConfigured(lastStatus)
          ? 'Open Filing to scan again.'
          : 'Open Filing to continue setup.',
        tone: 'attention'
      };
    if (readiness.state === 'needs_attention') {
      return {
        applies: true,
        value: 'Needs attention',
        description: firstProblem(readiness) || 'Filing needs attention',
        tone: 'degraded'
      };
    }
    if (preparation) {
      return {
        applies: true,
        value: 'Preparing preview…',
        description: 'Nothing is moving.',
        tone: 'idle'
      };
    }
    const preview = currentPreview();
    if (preview) {
      return {
        applies: true,
        value: preview.count
          ? reviewCountLabel(preview.count)
          : settings.deferred_destination
            ? 'Nothing to file yet'
            : 'No eligible files',
        reviewCount: preview.count,
        reviewBatchId: preview.batchId,
        actionTab: 'review',
        description: 'Nothing moved.',
        tone: preview.count ? 'attention' : 'idle'
      };
    }
    if (
      setupReview?.state === 'preparation_incomplete' ||
      setupReview?.state === 'preparation_changed'
    ) {
      return {
        applies: true,
        value: 'Preparation needs attention',
        description: 'Open Filing to review current settings.',
        tone: 'attention'
      };
    }
    if (statusLoadState === 'unavailable' || batchLoadState === 'error') {
      return {
        applies: true,
        value: 'Filing status unavailable',
        description: 'Open Filing to refresh.',
        tone: 'degraded'
      };
    }
    if (readiness.state === 'setup_required' || !isConfigured(lastStatus)) {
      return {
        applies: true,
        value: 'Setup needed',
        buildPart: 'foundation',
        description: reviewedFolderName()
          ? 'Waiting for folder access'
          : 'waiting for you to choose a folder to file',
        tone: 'attention'
      };
    }
    if (privacy.consent_required) {
      const provider = safeName(privacy.provider, 'the configured provider');
      return {
        applies: true,
        value: 'Consent required',
        description: 'confirm before document extracts may be sent to ' + provider,
        tone: 'attention',
        actionTab: 'settings'
      };
    }
    const pending = pendingCount();
    if (pending > 0) {
      return {
        applies: true,
        value: reviewCountLabel(pending),
        reviewCount: pending,
        reviewBatchId: lastBatch?.id,
        actionTab: 'review',
        pile: settings.filing_method === 'own_folders',
        rememberedPile:
          lastBatch?.station_pile?.batch === lastBatch?.id &&
          lastBatch?.station_pile?.waiting === pending
            ? lastBatch.station_pile
            : null,
        description: 'Nothing moves until you file.',
        tone: 'attention'
      };
    }
    const folder = settings.root_path ? safeName(settings.root_path) : '';
    if (settings.deferred_destination && batchLoadState === 'loaded' && !pending)
      return {
        applies: true,
        value: 'Nothing to file yet',
        description: 'Open Filing to look again.',
        tone: 'idle'
      };
    if (manualScansOnly(settings)) {
      return { applies: true, value: 'Ready', description: 'Manual scans only', tone: 'idle' };
    }
    if (settings.paused) {
      return {
        applies: true,
        value: 'Paused',
        description: folder ? 'not watching ' + folder : 'automatic scanning paused',
        tone: 'idle'
      };
    }
    return {
      applies: true,
      value: 'Watching',
      description: folder ? 'tidying ' + folder : 'ready',
      tone: 'clear'
    };
  }

  function firstProblem(readiness) {
    const checks = readiness.checks || [];
    const bad = checks.find(check => check.status === 'failed' || check.status === 'degraded');
    return bad ? bad.message : '';
  }

  // focusSetup opens the console on its setup face.
  //
  // It used to scroll the page to an inline card and focus the folder field.
  // That worked only in Details mode: pressing the station from the Map
  // scrolled a surface the user could not see, so the press appeared to do
  // nothing at all. Opening in place over the Map is the whole point of the
  // console (FR-97, FR-98).
  function focusSetup(trigger, { source = 'setup' } = {}) {
    return open({ source, tab: 'review', trigger });
  }

  // ---------------------------------------------------- setup wizard steps
  //
  // The blueprint's setup runs in the shared wizard; these renderers supply the
  // content of its File Janitor-specific steps. They own no navigation, no
  // progress, and no readiness — the shell asks the server for all three.

  // ownsStep keeps these renderers scoped to this blueprint's steps: the
  // registry is keyed by step kind, and another blueprint's directory step is
  // not ours to draw.
  // Both adapter ids, because both are live.
  //
  // The Downloads preset's manifest names `downloads_janitor` and every
  // workspace already mid-setup persisted that in its wizard snapshot, so it
  // can never be renamed. The generic blueprint names the canonical
  // `file_janitor`. The server resolves either through the adapter alias, but
  // the STEP carries whichever id its manifest declared — so a renderer that
  // recognized only one silently drew nothing for the other.
  //
  // That is not a cosmetic failure. This step's renderer IS the folder picker:
  // without it the wizard falls back to its own generic "Approve and continue",
  // and a user creating a workspace from the generic blueprint has no way to
  // choose a folder at all.
  const SETUP_ADAPTER_IDS = ['file_janitor', 'downloads_janitor'];

  function ownsStep(step) {
    return SETUP_ADAPTER_IDS.includes(String(step?.adapter || ''));
  }

  function deferExpansionFolder(ctx) {
    return button('Not now', 'fj-btn fj-btn-secondary', () => {
      if (setupDraft || preparation) return;
      setupSelection = null;
      setupReview = null;
      if (ctx) void window.SetupWizard?.close?.();
      else close();
    });
  }

  function renderExpansionFolderChoice(host, ctx, suggestion) {
    const card = el('section', 'fj-setup-review');
    card.setAttribute('aria-label', 'Choose a folder to review');
    if (setupDraft?.selectingExpansionFolder) {
      card.appendChild(el('p', 'fj-sub', 'Loading the permission review…'));
      host.appendChild(card);
      return;
    }
    card.appendChild(el('h3', 'fj-title', 'Choose a folder for Filing'));
    card.appendChild(
      el(
        'p',
        'fj-sub',
        'Craft built this workspace. It did not give Ori access to Downloads or any other folder. Choose one to review its permissions, or come back later.'
      )
    );
    const message = el('p', 'fj-sub');
    message.setAttribute('role', 'alert');
    card.appendChild(message);
    const visit = consoleVisit;
    const active = () =>
      ctx
        ? ctx.isCurrentOverlay?.()
        : consoleOpen && consoleTab === 'review' && visit === consoleVisit;
    const preview = async path => {
      if (setupDraft || preparation) return;
      const draft = { selectingExpansionFolder: true };
      setupDraft = draft;
      const id = wsId();
      let readyForReview = false;
      let problem = '';
      message.textContent = '';
      ctx?.setBusy?.(true, 'Preparing your permission review…');
      const controls = card.querySelectorAll('button, input');
      controls.forEach(node => (node.disabled = true));
      try {
        const picked = await fetch('/api/folder-picker/select-path', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspace_id: id,
            title: 'Choose the folder to file',
            ...(path ? { path } : {})
          })
        });
        const selection = await picked.json();
        if (!picked.ok || !selection.success)
          throw new Error(selection.error || 'Choose an available folder.');
        if (!active() || wsId() !== id || setupDraft !== draft) return;
        if (!selection.selected) {
          if (selection.reason === 'dialog_off') {
            problem = 'The folder dialog is off. Paste the folder path instead.';
          }
          return;
        }
        if (!selection.selection_token)
          throw new Error('The folder choice could not be verified. Choose it again.');
        setupSelection = selection.selection_token;
        const review = await loadSetupReview({
          selection_token: setupSelection,
          monitoring: false
        });
        if (!active() || setupDraft !== draft) return;
        if (
          !review ||
          !['review', 'folder_unavailable', 'folder_conflict'].includes(review.state)
        ) {
          throw new Error(
            'This workspace already has setup to review. Reopen its current settings.'
          );
        }
        setupDraft = null;
        readyForReview = review.state === 'review';
        if (ctx) window.SetupWizard?.registerStepRenderer?.('directory', directoryStepRenderer);
        else renderConsole();
      } catch (error) {
        setupSelection = null;
        problem = error.message || 'Could not review that folder. Choose it again.';
      } finally {
        if (setupDraft === draft) setupDraft = null;
        controls.forEach(node => (node.disabled = false));
        if (active()) {
          ctx?.setBusy?.(false, '');
          if (!readyForReview && !card.isConnected && ctx) {
            window.SetupWizard?.registerStepRenderer?.('directory', directoryStepRenderer);
            if (problem) ctx.setError?.(problem);
          } else if (problem) message.textContent = problem;
          const overlay = document.getElementById(ctx ? 'setupWizardDialog' : CONSOLE_HOST_ID);
          if (readyForReview) overlay?.querySelector('[data-filing-permission="confirm"]')?.focus();
        }
      }
    };
    const actions = el('div', 'fj-actions');
    if (suggestion.suggested_path === '~/Downloads') {
      actions.appendChild(
        button('Review Downloads', 'fj-btn fj-btn-primary', () => void preview('~/Downloads'))
      );
    }
    actions.appendChild(
      button('Choose another folder…', 'fj-btn fj-btn-secondary', () => void preview(''))
    );
    actions.appendChild(deferExpansionFolder(ctx));
    card.appendChild(actions);
    const label = el('label', 'fj-label', 'Or paste a folder path');
    const input = el('input', 'fj-input');
    input.type = 'text';
    input.placeholder = '~/Scans';
    input.autocomplete = 'off';
    input.spellcheck = false;
    label.appendChild(input);
    card.appendChild(label);
    const typed = () => {
      const value = input.value.trim();
      if (value) void preview(value);
      else {
        message.textContent = 'Type or paste a folder path first.';
        input.focus();
      }
    };
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        typed();
      }
    });
    card.appendChild(button('Review this path', 'fj-btn fj-btn-secondary', typed));
    host.appendChild(card);
  }

  // chooseFolder runs the native picker and confirms the result.
  //
  // The picker is the only way to choose a folder here: there is no editable
  // path field, so there is no value a typo — or a paste — can turn into a
  // grant the user did not mean to give. The confirmation is sent paused, so
  // approving a folder grants access and starts nothing.
  async function chooseFolder(ctx) {
    const id = wsId();
    if (!id) return;
    ctx.setError('');
    ctx.setBusy(true, 'Waiting for your folder choice…');
    try {
      const picker = await fetch('/api/folder-picker/select-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Choose the folder to file' })
      });
      const chosen = await picker.json().catch(() => ({}));
      if (!picker.ok || !chosen.success) {
        throw new Error(chosen.error || 'Could not open the folder picker.');
      }
      if (!chosen.selected || !chosen.path) {
        ctx.setBusy(false, '');
        return;
      }
      const response = await fetch(apiBase(id) + '/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: chosen.path, paused: true })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const apiError = result.error || result;
        throw new Error((apiError && apiError.message) || 'Ori could not set up this folder.');
      }
      await refresh();
      ctx.setBusy(false, '');
      // The server decides whether that satisfied the step.
      await ctx.confirm();
    } catch (error) {
      ctx.setBusy(false, '');
      ctx.setError(error.message || 'Could not set up that folder.');
    }
  }

  function chosenRoot() {
    return (lastStatus && lastStatus.settings && lastStatus.settings.root_path) || '';
  }

  const directoryStepRenderer = {
    render(container, ctx) {
      if (!ownsStep(ctx.step)) return;
      if (renderLinkedSetupReview(container, ctx)) return;
      const root = chosenRoot();
      const suggestion = (lastStatus && lastStatus.suggestion) || {};
      if (!root && suggestion.review_selected_folder) {
        renderExpansionFolderChoice(container, ctx, suggestion);
        return;
      }

      const field = el('div', 'fj-field');
      field.appendChild(el('span', 'fj-label', root ? 'Folder Ori will tidy' : 'Suggested folder'));
      const value = el('p', 'fj-sub', root || suggestion.suggested_path || '~/Downloads');
      value.id = 'fileJanitorWizardPath';
      field.appendChild(value);
      container.appendChild(field);

      const actions = el('div', 'fj-actions');
      const pick = button(
        root ? 'Choose a different folder…' : 'Choose folder…',
        'fj-btn fj-btn-primary',
        () => void chooseFolder(ctx)
      );
      pick.id = 'fileJanitorWizardPick';
      actions.appendChild(pick);
      container.appendChild(actions);
      if (!root) {
        void loadSetupReview().then(() => {
          if (!container.isConnected || busy) return;
          const offer = el('div');
          if (renderLinkedSetupReview(offer, ctx)) {
            clear(container);
            container.appendChild(offer);
          }
        });
      }
    },
    primaryLabel(ctx) {
      if (!ownsStep(ctx.step)) return '';
      // Until a folder exists there is nothing to approve; the step's own
      // button is the action.
      if (setupReview?.state === 'preparation_changed') return 'Stop the changed preparation above';
      if (['review', 'preparation_incomplete'].includes(setupReview?.state)) {
        return 'Confirm the folder review above';
      }
      return chosenRoot() ? 'Continue' : 'Choose a folder to continue';
    },
    disablePrimary(ctx) {
      return ownsStep(ctx.step) && (!chosenRoot() || setupReview?.state === 'preparation_changed');
    }
  };

  const automationStepRenderer = {
    render(container, ctx) {
      if (!ownsStep(ctx.step)) return;
      if (
        ['preparation_incomplete', 'preparation_changed'].includes(setupReview?.state) &&
        renderLinkedSetupReview(container, ctx)
      )
        return;
      const settings = (lastStatus && lastStatus.settings) || {};
      const list = el('ul', 'fj-disclosure-list');
      [
        'Watches this folder for files you download or rename, and waits five minutes so a download can finish.',
        'Skips the ' + (settings.filing_root_name || 'Filed') + ' folder it files into.',
        'Runs one catch-up scan a day at ' +
          (settings.daily_scan_local_time || '09:00') +
          ' your local time.',
        'Every scan only proposes a batch. Nothing moves until you approve it.'
      ].forEach(text => list.appendChild(el('li', 'fj-disclosure-item', text)));
      container.appendChild(list);
    },
    primaryLabel(ctx) {
      return ownsStep(ctx.step)
        ? ['preparation_incomplete', 'preparation_changed'].includes(setupReview?.state)
          ? 'Retry or stop the accepted preparation above'
          : 'Turn this on'
        : '';
    },
    disablePrimary(ctx) {
      return (
        ownsStep(ctx.step) &&
        ['preparation_incomplete', 'preparation_changed'].includes(setupReview?.state)
      );
    }
  };

  function registerSetupSteps() {
    const wizard = window.SetupWizard;
    if (!wizard || typeof wizard.registerStepRenderer !== 'function') return;
    wizard.registerStepRenderer('directory', directoryStepRenderer);
    wizard.registerStepRenderer('automation_review', automationStepRenderer);
  }

  registerSetupSteps();

  // The panel and the wizard show the same workspace: when setup changes, the
  // panel re-reads rather than showing what was true before.
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('ori:setup-status', () => {
      if (wsId()) void refresh();
    });
  }

  // The capability catalog's post-install "Set up File Janitor" action opens
  // this console. Registering the handler here rather than in the catalog keeps
  // the catalog capability-agnostic, and means the button is never a dead end.
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const registerOpen = () => {
      const catalog = typeof window === 'undefined' ? null : window.WorkspaceCapabilities;
      if (!catalog || typeof catalog.registerOpenHandler !== 'function') return;
      catalog.registerOpenHandler('file-janitor', trigger =>
        open({ source: 'capability-catalog', trigger })
      );
    };
    document.addEventListener('DOMContentLoaded', registerOpen);
    registerOpen();
  }

  // Action Center findings reach this console the same way Backlog items reach
  // theirs: the Action Center is a separate page, and it navigates to
  // /workspaces/{id}?panel=… . So the deep-link contract above IS the routing,
  // and applyUrlState validates the tab and the item on arrival — a
  // notification is data, and a stale one naming a candidate that has since
  // been filed must land the user on a working Review tab rather than on an
  // empty focus target (FR-90, FR-116, FR-117).
  //
  // In-page surfaces call open() directly; there is no event indirection,
  // because there is no in-page Action Center to dispatch one.

  const controller = {
    init,
    dispose,
    getActionState,
    refresh,
    render,
    renderBatch,
    stationState,
    subscribe,
    open,
    openLatestReview,
    buildProgress: () => (buildProgress?.id === wsId() ? buildProgress : null),
    preparingStation: id => Boolean(id && preparation?.station && preparation.id === id),
    // The link Filing manages in this workspace, or '' (none, or not read yet).
    managedReferenceId() {
      return lastStatus?.applies && isConfigured(lastStatus)
        ? String(lastStatus.settings?.directory_reference_id || '')
        : '';
    },
    // A linked folder's "Build a Filing station" in a workspace with no
    // anchored folder: Filing is already added (the caller's press did that),
    // so read where it stands, open the review and ask for that folder's
    // terms. Nothing is granted, scanned or moved until the person confirms
    // in the review.
    async openLinkedSetup(id, referenceId, trigger) {
      if (!id || id !== wsId() || disposed || !referenceId) return false;
      await refresh();
      if (id !== wsId() || disposed) return false;
      if (!open({ source: 'linked-folder', tab: 'review', trigger })) return false;
      if (!lastStatus?.applies || isConfigured(lastStatus)) return true;
      try {
        await loadSetupReview({ reference_id: referenceId, monitoring: false });
      } catch (error) {
        showError(error.message || 'Could not review folder setup.');
      }
      if (consoleOpen) renderConsole();
      return true;
    },
    openStationBuild(id, trigger) {
      if (!id || id !== wsId() || disposed) return false;
      // Take report and welcome entries to the same plot as the manager's
      // Map offer. Navigation opens the review only; it never replays Build.
      if (workspaceViewMode() !== 'map' || trigger?.closest?.('.folder-agent-card--report')) {
        window.location.assign(
          window.location.pathname + '?mode=map&panel=file-janitor&station=build'
        );
        return true;
      }
      setupReview = null;
      stationBuildWorkspace = id;
      return open({ source: 'station-build', tab: 'review', trigger });
    },
    close,
    focusSetup,
    isOpen: () => consoleOpen,
    activeTab: () => (consoleOpen ? consoleTab : ''),
    restoreProtectionTrip,
    protectionFailure: message => {
      open({ source: 'protection-return', tab: 'review' });
      showError(message);
    },
    _loadProtection: loadProtection,
    _checkProtection: checkProtection,
    _trashMarked: () => Array.from(trashMarked),
    focusedItem: () => (consoleOpen ? consoleItem : ''),
    _applyUrlState: applyUrlState,
    _selectTab: selectTab,
    _confirmSetup: confirmSetup,
    _setBatch: (batch, candidates, cats) => {
      const changed = (lastBatch && lastBatch.id) !== (batch && batch.id);
      lastBatch = batch;
      // Existing fixture callers exercise the detailed All files path. New
      // group tests explicitly select Groups, matching the production default.
      reviewView = 'all';
      resetReviewDraft();
      draftEnabled = false; // detailed legacy fixture; production always uses drafts
      lastCandidates = candidates || [];
      batchLoadState = 'loaded';
      batchLoaded = true;
      emptyReviewState = batch ? 'active' : 'unscanned';
      batchTotal = Number(batch?.summary?.total) || lastCandidates.length;
      filteredTotal = lastCandidates.length;
      filterCounts = {};
      if (cats) categories = cats;
      selected = new Set();
      trashMarked = new Set();
      if (changed) expandedCandidates = new Set();
      filter = '';
    },
    _selected: () => Array.from(selected),
    _reviewView: view => {
      reviewView = view === 'all' ? 'all' : 'groups';
      renderBatch();
    },
    _loadReviewPicture: loadReviewPicture,
    // Asks for the plan now instead of after the debounce, so a test does not wait.
    _planNow: async () => {
      clearTimeout(planTimer);
      planTimer = 0;
      await loadReviewPlan();
    },
    _setFilter: next => selectFilter(next),
    _reloadBatch: () => loadBatch(),
    _reloadHistory: () => loadHistory(),
    _setLinkedBatchForTest: batchID => {
      linkedBatchID = /^[A-Za-z0-9_-]{1,128}$/.test(String(batchID || '')) ? String(batchID) : '';
    },
    // Clears the remembered workspace so a test can exercise a cold load, the
    // state a real page visit starts from.
    _forgetWorkspace: () => {
      workspaceId = '';
      lastStatus = null;
    },
    _setStatus: status => {
      lastStatus = status;
      statusLoadState = status ? 'ready' : 'loading';
    },
    _syncSummaryVisibility: syncSummaryVisibility,
    _openSettings: () => {
      settingsOpen = true;
      renderSettings();
    },
    _setHistory: (actions, receivers) => {
      historyActions = actions || [];
      historyReceivers = receivers || {};
      historyLoaded = true;
      renderHistory();
    },
    // Returns the module to the state a freshly-loaded page starts in. The
    // console is a singleton with memory — the tab it last showed per
    // workspace — so a test that did not reset it would inherit the previous
    // test's tab and assert against a surface it never opened.
    _resetForTest: () => {
      stationBuildWorkspace = '';
      buildObserver?.reset();
      buildProgress = null;
      consoleOpen = false;
      consoleSuspended = false;
      revokeConfirmed = false;
      consoleTab = 'review';
      consoleItem = '';
      consoleTrigger = null;
      consoleOverlayId = '';
      consoleCloseButton = null;
      rememberedTab.clear();
      subscribers.clear();
      // The remembered workspace id too: a test that set one explicitly would
      // otherwise leak it into every later test, which reads as a mysterious
      // request to a workspace that test never mentioned.
      workspaceId = '';
      removalSummary = null;
      removalConfirming = false;
      removalCompanionChecked = false;
      resetConnections();
      resetArrivals();
      pageOffset = 0;
      filter = '';
      batchTotal = 0;
      filteredTotal = 0;
      filterCounts = {};
      batchLoadState = 'idle';
      batchLoaded = false;
      emptyReviewState = 'unscanned';
      reviewStatusMessage = '';
      selected = new Set();
      trashMarked = new Set();
      resetPlan();
      pressing = false;
      lastResults = null;
      selectedFile = null;
      keptRows.clear();
      approvalGeneration++;
      protectionFact = null;
      protectionCandidates.clear();
      protectionReturnRetry = null;
      protectionRequest++;
      departingForProtection = false;
      restoringProtection = false;
      failedDecisionIDs.clear();
      pendingDecisionWrites.clear();
      decisionWriteChain = Promise.resolve();
      historyActions = [];
      historyLoaded = false;
      settingsOpen = false;
      scanning = false;
      scanFailed = false;
      lastStatus = null;
      lastBatch = null;
      lastCandidates = [];
      resetPicture();
      resetReviewDraft();
      draftEnabled = true;
      reviewView = 'groups';
      locatedCandidateID = '';
      savedBatches = [];
      savedBatchOffset = 0;
      savedBatchTotal = 0;
      savedBatchLoadState = 'idle';
      savedBatchRequest++;
      linkedBatchID = '';
      expandedCandidates = new Set();
      setupReview = null;
      setupDraft = null;
      preparation = null;
      firstPreview = null;
      setupReviewRequest++;
      statusRequest++;
      batchRequest++;
      historyRequest++;
      receiptRequest++;
      generation++;
      disposed = false;
      statusLoadState = 'loading';
      historyLoadState = 'loading';
      historyListLoadState = 'loading';
      latestReceipt = null;
      latestReceiptRecord = null;
      receiptLoaded = false;
      historyFilter = '';
      categories = [];
      busy = false;
    },
    _select: id => {
      selected.add(id);
      updateSelectionSummary();
    },
    // The wizard step renderers, exposed so their content can be asserted
    // without standing up the whole dialog.
    _setupSteps: { directory: directoryStepRenderer, automation: automationStepRenderer },
    _setSetupReview: review => {
      setupReview = review;
    },
    _renderSetupReview: renderLinkedSetupReview
  };

  window.FileJanitorConsole = controller;

  // DownloadsJanitorPanel is a compatibility alias for the same controller, not
  // a second one. It exists because setup callers still reach for the old name;
  // pointing it at the identical object means there is no way for the two to
  // diverge, and retiring it is a deletion rather than a migration.
  window.DownloadsJanitorPanel = controller;

  // Built-in adapter: Workspace Command consumes this through the same
  // descriptor registry as every other compiled station. The command renderer
  // no longer knows File Janitor's capability id or controller global.
  window.WorkspaceBuiltinStationAdapters = window.WorkspaceBuiltinStationAdapters || [];
  if (!window.WorkspaceBuiltinStationAdapters.some(adapter => adapter?.key === 'file-janitor')) {
    window.WorkspaceBuiltinStationAdapters.push({
      key: 'file-janitor',
      station() {
        const catalog = window.WorkspaceCapabilities;
        const item =
          catalog && typeof catalog.find === 'function' ? catalog.find('file-janitor') : null;
        const underway =
          buildProgress?.id === wsId() &&
          buildProgress.operation_id &&
          buildProgress.part !== 'plot' &&
          (buildProgress.running || buildProgress.revealing);
        if ((!item?.installed && !underway) || item?.available === false) return null;
        const status = item?.status || {};
        const folder =
          lastStatus?.applies && isConfigured(lastStatus)
            ? compactFolderName(lastStatus.settings.root_path)
            : status.folder_display_name || '';
        return {
          key: 'file-janitor',
          label: 'Filing',
          location: folder || 'No folder approved',
          icon: 'bi-folder-symlink',
          visualVariant: 'depot',
          defaultX: 0.87,
          state: () => {
            const derived = controller.stationState();
            if (derived && derived.applies) return derived;
            return {
              applies: true,
              ...(status.state === 'setup_required' ? { buildPart: 'foundation' } : {}),
              value: status.detail || '',
              description: status.detail || '',
              tone: status.state === 'needs_attention' ? 'degraded' : ''
            };
          },
          mapAction: trigger =>
            controller.open({
              source: 'map-depot',
              tab: controller.stationState()?.actionTab || 'review',
              trigger
            }),
          action: trigger => {
            if (typeof controller.open === 'function') {
              const state = controller.stationState();
              controller.open({
                source: 'map-station',
                tab: state?.actionTab || undefined,
                trigger
              });
              return;
            }
            catalog.onOpen?.('file-janitor', trigger);
          }
        };
      }
    });
  }
})();
