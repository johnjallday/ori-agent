import { ticketDetails, awayLimits, categoryResults } from './category-away.js';
import { node, button, post, depth, openAwayFiles, onAwayChange } from './away-file.js';
import { historyPicker, reportLead, coverage, decisionSection, roomLink } from './away-report.js';
import { discoveryView, interestPreferences, workspaceIdeas } from './workspace-discovery.js';
import { rooms } from './away-links.js';
import { referenceEntry } from './away-references.js';
import { openScanner } from './file-scanner.js';
import { openCollections } from './smart-collections.js';
import { savedChoice, savedSummary, scanRef } from './saved-scans.js';
import { connectionCards, sharingOptions } from './away-discoveries.js';

const folders = {
  documents: ['Documents', 'Categories, related documents and explicit dates from approved text'],
  downloads: ['Downloads', 'Arrivals, possible copies and versions'],
  desktop: ['Desktop', 'Working files, exports and screenshot groups']
};

function choice(parent, text) {
  const label = node('label');
  const input = node('input');
  input.type = 'checkbox';
  label.append(input, text);
  parent.append(label);
  return input;
}

const sharing = {
  '': 'Nothing',
  name: 'Filename only',
  metadata: 'Type and modified date only',
  excerpt: 'Opening excerpt only (120 characters)'
};

function describe(f) {
  const ai = f.share ? ` · AI: ${sharing[f.share]}` : '';
  return `${folders[f.key][0]} · ${f.manager} · ${f.contents ? 'Local text + metadata' : 'Metadata only'}${ai}`;
}

function analysisOptions(offer, selected, start) {
  const row = node('fieldset');
  if (!offer) {
    row.append(
      node(
        'small',
        'AI off · No supported direct Claude API with verified pricing. Local review is available.'
      )
    );
    return { row, consent: () => undefined };
  }
  const on = choice(row, 'AI category suggestions for this review');
  const options = node('div');
  options.className = 'away-analysis';
  options.hidden = true;
  row.append(options);
  options.append(
    node('strong', `${offer.provider} · ${offer.model}`),
    node(
      'p',
      'Send just the evidence selected below, one file per request. Never whole files or preferences. AI results expire when you end this review.'
    )
  );
  const limit = node('input');
  limit.type = 'number';
  limit.min = limit.value = String(offer.max_cents);
  limit.max = '10000';
  limit.required = true;
  const valid = () => {
    start.disabled = on.checked && (!limit.validity.valid || !selected.some(f => f.share));
  };
  const selects = selected.map(folder => {
    const label = node('label', `Share from ${folders[folder.key][0]}`);
    const select = node('select');
    for (const [value, text] of Object.entries(sharing)) {
      if (value !== 'excerpt' || folder.contents) select.add(new Option(text, value));
    }
    select.onchange = () => {
      folder.share = select.value;
      valid();
    };
    label.append(select);
    options.append(label);
    return select;
  });
  const budget = node('label', 'Session limit · US cents across all folders');
  budget.append(limit);
  limit.oninput = valid;
  options.append(
    budget,
    node(
      'p',
      `Reserves ${offer.max_cents}¢ per request, even if interrupted. Requests are not retried. Short excerpts are skipped.`
    )
  );
  on.onchange = () => {
    options.hidden = !on.checked;
    selects.forEach((select, i) => {
      select.value = selected[i].share = '';
    });
    valid();
  };
  return {
    row,
    consent: () =>
      on.checked ? { proof: offer.proof, limit_cents: limit.valueAsNumber } : undefined
  };
}

function evidence(folder, d, refresh) {
  const { key, workspace } = folder;
  const item = node('li');
  if (!d.path) {
    item.textContent = 'Skipped · file changed or unavailable.';
    return item;
  }
  const change = { new: 'New', changed: 'Changed', unchanged: 'Unchanged' }[d.change];
  if (change) item.append(node('span', change));
  item.append(
    node('bdi', d.path),
    node('span', `${depth[d.status]}${d.reused ? ' · reused' : ''}`)
  );
  const date = new Date(d.arrival || d.modified).toLocaleString();
  item.append(node('span', `${d.arrival ? 'Downloaded' : 'Modified'} ${date}`));
  const edits = d.corrections || {};
  if (d.category)
    item.append(
      node(
        'span',
        edits.category
          ? `Your category: ${edits.category}`
          : `Possible category: ${d.category}${d.category_source === 'filename' ? ' · filename clue' : ''}`
      )
    );
  if (d.edition)
    item.append(node('span', edits.edition ? `Your correction: ${edits.edition}` : d.edition));
  for (const [i, date] of (d.dates || []).entries()) {
    const corrected = edits[`date:${i}`];
    item.append(node('strong', corrected ? `Your correction: ${corrected}` : date));
  }
  if (d.related) item.append(node('span', `${d.related_kind}: ${d.related}`));
  if (d.analyzed) item.append(node('strong', 'AI suggestion available'));
  const link = roomLink(folder, d);
  if (link) item.append(link);
  if (d.ref)
    item.append(button('File details', () => openAwayFiles(key, workspace, d.ref, refresh)));
  return item;
}

const states = { waiting: 'Waiting', running: 'Active', paused: 'Paused', complete: 'Done' };
const enabled = state => state === 'waiting' || state === 'running';

function inputPolicy(checked) {
  const label = node('label');
  const input = node('input');
  input.type = 'checkbox';
  input.checked = checked;
  label.append(input, 'Keep running while I use this Mac');
  return { label, input };
}

function activeHQ() {
  const pa = window.PersonalAssistantPanel?._state?.personalAssistant;
  return pa?.state === 'active' ? pa.hq_workspace_id : '';
}

// Keep recognition in the owner's private report. Only an explicitly
// selected interest can open the same empty workspace review as a Mac scan.
function ideaSection(view, refresh, stop) {
  const section = node('section');
  section.className = 'away-section pa-everyday away-ideas';
  section.setAttribute('aria-label', 'Workspace ideas');
  const title = node('h3');
  title.tabIndex = -1;
  const status = node('p');
  status.setAttribute('role', 'status');
  const choices = node('div');
  const actions = node('div');
  actions.className = 'discovery-controls';
  section.append(title, status, choices, actions);
  const card = discoveryView({
    title,
    status,
    choices,
    actions,
    element(tag, text, cls = '') {
      const el = node(tag, text);
      el.className = cls;
      return el;
    },
    control: button,
    button(...args) {
      const el = button(...args);
      actions.append(el);
      return el;
    },
    present: () => title.focus(),
    owner: activeHQ,
    async verify(idea) {
      // A report can stay open while the file changes, or while another tab
      // ends the review. Recheck the selected evidence before acting on it.
      const original = view.workspace_ideas?.find(hint => hint.interest === idea.id);
      try {
        const now = await post({ action: 'history' });
        if (
          section.isConnected &&
          now.review === view.review &&
          now.suggesting &&
          now.workspace_ideas?.some(
            hint =>
              hint.interest === idea.id &&
              hint.folder === original?.folder &&
              hint.evidence === original.evidence
          )
        )
          return true;
      } catch {
        // The ordinary refresh will offer recovery if access is unavailable.
      }
      if (section.isConnected) await refresh();
      return false;
    },
    finish: () => document.querySelector('#homeHeadingOut [data-close]')?.click()
  });
  const hints = (view.workspace_ideas || []).map(hint => ({
    interest: hint.interest,
    evidence: folders[hint.folder][0] + ' · ' + hint.evidence
  }));
  card.results({ ideas: workspaceIdeas(hints), away: { refresh, stop } });
  return section;
}

export function awayPanel(host, control) {
  let generation = 0;
  let timer;
  let today;
  let current;
  let message;
  let savedRecords = false;
  let reportOpen = false;
  let review;
  let pages;
  let pending = false;
  let invalidations = 0;
  const scanButton = document.getElementById('cockpitScanFiles');
  if (scanButton) scanButton.onclick = () => openScanner();
  const collectionsButton = document.getElementById('cockpitSmartCollections');
  if (collectionsButton) collectionsButton.onclick = () => openCollections();
  function invalidate() {
    invalidations++;
    if (reportOpen) refresh();
    else summary(null, true);
  }
  document.addEventListener('file-scan-changed', invalidate);
  document.addEventListener('home-categories:changed', () => {
    if (reportOpen) refresh();
  });
  onAwayChange(invalidate);
  // A status poll never requests folder details. It outlives the open panel,
  // but must not overwrite a newer command or a different tab's revision.
  let sequence = 0;
  const label = control.querySelector('[data-switch-state]');
  const detail = control.querySelector('[data-switch-reason]');
  function setStatus(state, text, reason = '') {
    control.dataset.state = state;
    const wait = state === 'waiting' ? reason : '';
    // Don't re-announce the same status on every poll.
    if (label.textContent !== text) label.textContent = text;
    if (detail.textContent !== wait) detail.textContent = wait;
    detail.hidden = !wait;
  }
  function display({ state, revision, reason, saved, scan, unattended }, delay = 3000) {
    if (scanButton) scanButton.hidden = false;
    if (collectionsButton) collectionsButton.hidden = false;
    const scanning = Boolean(scan && state !== 'complete');
    const poll = enabled(state);
    current = { state, revision, scan, unattended };
    if (scan) state = undefined;
    const on = enabled(state);
    control.disabled = scanning;
    control.setAttribute('aria-checked', String(on));
    setStatus(state || 'off', states[state] || 'Off', reason);
    control.title = on
      ? `${reason} Switch off to pause and save progress.`
      : state === 'complete'
        ? 'Open your report before starting another review.'
        : 'Switch on to keep reviewing while you use this Mac.';
    if (today) today.hidden = !state && !saved;
    clearTimeout(timer);
    if (scanning) control.title = 'A file scan is in progress. Manage it from Files.';
    if (poll) timer = setTimeout(summary, delay);
  }
  async function summary(trigger, recheck = false) {
    if (trigger) today = trigger;
    if (pending) return;
    const seq = ++sequence;
    try {
      const view = await post({ action: 'summary' });
      if (seq !== sequence) return;
      const changed = current?.revision !== view.revision || current?.state !== view.state;
      display(view);
      if (savedRecords && (changed || recheck)) {
        const idle = !view.state || (view.scan && view.state === 'complete');
        return request(idle ? 'records' : 'view', view.revision, { offsets: pages });
      }
      if (reportOpen && (changed || recheck)) {
        if (changed) host.dispatchEvent(new Event('away-state-changed'));
        return refresh();
      }
      if (message && message.textContent !== view.reason) message.textContent = view.reason;
    } catch {
      if (seq !== sequence) return;
      if (today) today.hidden = true;
      control.disabled = true;
      setStatus('unavailable', 'Unavailable');
      control.title = 'Couldn’t refresh Away Mode.';
      if (savedRecords || reportOpen) {
        close();
        host.append(
          node('p', 'Couldn’t refresh.'),
          button('Check again', () => request())
        );
      }
      if (enabled(current?.state)) timer = setTimeout(summary, 3000);
    }
  }
  function close() {
    generation++;
    reportOpen = false;
    savedRecords = false;
    message = null;
    host.replaceChildren();
  }
  function toggle() {
    if (!current?.scan && enabled(current?.state)) return request('pause', current.revision);
    if (current?.unattended && current.state === 'paused') return request('report');
    if (!current?.scan && current?.state === 'paused')
      return request('resume', current.revision, { keepRunning: true });
    // A switch isn't permission to read folders. A new review still needs
    // folder choices and confirmation, and a completed report stays intact.
    return request('view', undefined, { keepRunning: true });
  }
  function refresh() {
    if (!host.isConnected || !host.childElementCount) return;
    return request('history', undefined, { review, offsets: pages });
  }
  async function request(
    action = 'report',
    revision,
    {
      categoryOffer,
      selected,
      offsets,
      keepRunning,
      ai,
      savedScan,
      review: target,
      update,
      workspaceIdeas: ideas
    } = {}
  ) {
    clearTimeout(timer);
    const run = ++generation;
    const seq = ++sequence;
    const started = invalidations;
    pending = true;
    control.disabled = true;
    savedRecords = false;
    reportOpen = false;
    review = target;
    pages = offsets;
    message = null;
    host.replaceChildren(node('p', 'Checking Away Mode…'));
    try {
      // Disarm the default before sending. The server may forget the
      // records even if its response is lost on the way back.
      if (
        action === 'forget' &&
        activeHQ() &&
        !interestPreferences(activeHQ()).setDuringAway(false)
      )
        window.Toast?.error?.(
          'Suggestions are off for this visit. Clear the saved Away default in this browser before your next visit.'
        );
      if (update) {
        await post({ ...update, revision });
        if (seq !== sequence) return;
      }
      let view = await post({
        action,
        review,
        revision,
        selected,
        ai,
        category_offer: categoryOffer,
        saved_scan: savedScan,
        workspace_ideas: ideas?.length ? ideas : undefined,
        offsets,
        keep_running: action === 'activate' || action === 'resume' ? keepRunning : undefined
      });
      if (seq !== sequence) return;
      if (view.state && !view.history && run === generation)
        view = await post({ action: 'history' });
      if (seq !== sequence) return;
      pending = false;
      // Another tab may have withdrawn while this response was in flight.
      // Retry just the read, never replay the command that preceded it.
      if (run === generation && view.history && started !== invalidations) return refresh();
      // Activation acknowledges consent before the first Mac check returns.
      display(view, action === 'activate' || action === 'resume' ? 250 : 3000);
      if (run !== generation) return;
      if (view.history || view.records || action === 'records')
        report(view, !!view.records || action === 'records');
      else configure(view, keepRunning);
      if (update) {
        const target =
          host.querySelector('.away-connection h3') || host.querySelector('.away-sharing summary');
        if (target) {
          if (target.tagName === 'H3') target.tabIndex = -1;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: 'center' });
        }
      }
      if (view.unattended && view.state === 'complete' && !target) {
        const hq = activeHQ();
        if (hq)
          document.dispatchEvent(new CustomEvent('category-ideas:changed', { detail: { hq } }));
      }
      if (view.saved)
        host.append(
          button('Forget Away records', () => {
            close();
            const forget = button(
              'Forget all records',
              () => request('forget', view.revision),
              true
            );
            host.replaceChildren(
              node(
                'p',
                'End this review and remove saved scans, smart collections, Away reports, managed findings, settings and progress? Category findings are kept separately in Categories. Your files stay where they are.'
              ),
              forget,
              button('Cancel', () => request())
            );
            forget.focus();
          })
        );
    } catch (error) {
      if (seq !== sequence) return;
      pending = false;
      summary();
      if (run !== generation) return;
      host.replaceChildren(
        node('strong', 'Away Mode'),
        node(
          'p',
          error.message === '409'
            ? 'The review changed. Check your choices again.'
            : 'Away Mode is unavailable. Check local access on this Mac.'
        ),
        button('Check again', () => request())
      );
    }
  }
  function configure(view, keepRunning = false) {
    host.replaceChildren(
      node('strong', 'Away Mode'),
      node(
        'p',
        'One read-only review when this Mac has capacity. Choose folders and their subfolders. No file changes. AI is off unless you explicitly choose it at confirmation.'
      )
    );
    const selected = new Map();
    let tickets;
    if (view.category_offer && view.tickets?.length) {
      const row = node('fieldset');
      tickets = choice(row, 'Include pending category tickets');
      row.append(
        node('small', 'Local only · Pauses when you return. Change tickets in Categories.')
      );
      row.append(...view.tickets.map(ticketDetails));
      host.append(row);
    }
    const activate = button(
      'Activate Away Mode',
      () =>
        confirmScope(view, [...selected.values()], keepRunning, saved.current(), tickets?.checked),
      true
    );
    const saved = savedChoice(view.saved_scans, selected, activate, tickets);
    if (tickets) tickets.onchange = saved.update;
    activate.disabled = true;
    for (const folder of view.folders) {
      const { key, manager, problem, exclusions } = folder;
      const [name, purpose] = folders[key];
      const row = node('fieldset');
      host.append(row);
      if (problem) {
        row.append(node('strong', name), node('small', problem));
        continue;
      }
      const select = choice(row, `${name} · ${manager}`);
      row.append(node('small', purpose + (exclusions ? ` · ${exclusions} excluded` : '')));
      const read = choice(row, 'Read contents locally');
      read.setAttribute('aria-label', `Read contents locally for ${name}`);
      read.disabled = true;
      select.onchange = read.onchange = () => {
        read.disabled = !select.checked;
        if (select.checked) selected.set(key, { ...folder, contents: read.checked });
        else {
          read.checked = false;
          selected.delete(key);
        }
        saved.update();
      };
    }
    if (saved.row) host.append(saved.row);
    host.append(
      node('p', 'Connected discoveries starts off. Choose what to share in the finished report.'),
      activate
    );
    if (view.saved)
      host.append(
        button('While you were away', () => request()),
        button('Inspect saved records', () => request('records', view.revision))
      );
  }
  function confirmScope(view, selected, keepRunning, savedScan, tickets) {
    const policy = inputPolicy(keepRunning);
    const ideas = node('fieldset');
    const options = new Map();
    if (activeHQ() && !savedScan) {
      ideas.append(
        node('strong', 'Workspace ideas'),
        node(
          'small',
          'Use project types and file categories in this private report. No extra reads or sharing. Ends with this review.'
        )
      );
      const enabled = interestPreferences(activeHQ()).duringAway();
      for (const f of selected) {
        const input = choice(ideas, 'Suggest workspaces from ' + folders[f.key][0]);
        input.checked = enabled;
        options.set(f.key, input);
      }
    }
    const start = button(
      'Confirm this review',
      () =>
        request('activate', view.revision, {
          categoryOffer: tickets ? view.category_offer : undefined,
          selected: selected.map(({ key, proof, contents, share }) => ({
            key,
            proof,
            contents,
            share
          })),
          workspaceIdeas: [...options].filter(([, input]) => input.checked).map(([key]) => key),
          ai: analysis.consent(),
          savedScan: savedScan && scanRef(savedScan),
          keepRunning: !tickets && policy.input.checked
        }),
      true
    );
    const analysis = analysisOptions(view.ai, selected, start);
    const comparison = savedScan && savedSummary(savedScan, selected);
    host.replaceChildren(
      node('strong', 'Just this time'),
      ...(tickets
        ? [
            node('strong', 'Category tickets'),
            ...view.tickets.map(ticketDetails),
            node(
              'p',
              awayLimits +
                ' Findings are saved in Categories. Ori waits for a quiet, plugged-in Mac and pauses when you return.'
            )
          ]
        : []),
      ...(selected.length
        ? [
            node('strong', 'Managed folders'),
            ...selected.map(f => node('p', describe(f))),
            ...(comparison ? [comparison] : []),
            node(
              'p',
              'Includes subfolders, except protected and excluded items. Ori saves local findings, short excerpts from approved text and progress until you forget them.'
            ),
            ...(options.size ? [ideas] : []),
            analysis.row
          ]
        : []),
      ...(tickets
        ? []
        : [
            policy.label,
            node(
              'small',
              'Start at low priority, even on battery. Ori waits if resources are low or other Ori work is running. Leave unchecked to wait for a quiet, plugged-in Mac and pause on input.'
            )
          ]),
      start,
      button('Cancel', () => configure(view, keepRunning))
    );
    if (tickets) {
      const heading = host.firstElementChild;
      heading.tabIndex = -1;
      heading.focus();
      heading.scrollIntoView({ block: 'start' });
    } else if (comparison) {
      comparison.tabIndex = -1;
      comparison.focus();
      comparison.scrollIntoView({ block: 'center' });
    } else start.focus();
  }
  async function openTicket(view, row, ideas) {
    const hq = activeHQ();
    const opened = generation;
    try {
      const current = await post({ action: 'history', review: view.review });
      if (opened !== generation) return;
      if (
        !hq ||
        hq !== activeHQ() ||
        !current.category_results?.some(
          item => item.category === row.category && item.revision === row.revision
        )
      )
        return refresh();
      if (ideas) {
        if (!window.OriAssistantIdeas?.home(hq)) return refresh();
        window.OriAssistantIdeas.open(
          hq,
          document.getElementById('personalAssistantLauncher'),
          row.category
        );
      } else {
        const { openCategories } = await import('./home-categories.js');
        if (opened !== generation || hq !== activeHQ()) return;
        openCategories(hq, { ticket: row });
      }
    } catch {
      if (opened === generation) await refresh();
    }
  }
  function report(view, records) {
    const reason = node(
      'p',
      records
        ? 'Current files only. No text is read again.'
        : review
          ? 'Coverage as reviewed. Only current evidence is shown.'
          : view.reason
    );
    reason.setAttribute('aria-live', 'polite');
    savedRecords = records;
    reportOpen = !records;
    if (!records && !review) message = reason;
    const actions = [];
    if (!review && view.state && view.ai) {
      const ai = view.ai;
      actions.push(
        node('strong', `AI · ${ai.provider} · ${ai.model}`),
        node(
          'p',
          `${ai.reserved_cents}¢ reserved of ${ai.limit_cents}¢. Check File details for sources. Failed or interrupted calls still count.`
        )
      );
      if (ai.unavailable)
        actions.push(node('p', 'AI unavailable or changed. Local findings remain available.'));
      else if (ai.limit_cents - ai.reserved_cents < ai.max_cents)
        actions.push(node('p', 'Not enough budget for another request.'));
      actions.push(button('Turn off AI', () => request('disable-ai', view.revision)));
    }
    const visit = view.history?.find(h => h.id === view.review);
    if (visit?.saved_scan && ['complete', 'interrupted'].includes(visit.outcome))
      actions.push(button('Open private scan comparison', () => openScanner(visit.id)));
    if (!review && view.scan) {
      actions.push(button('Scan files', () => openScanner()));
    } else if (!review && view.state === 'paused') {
      const policy = inputPolicy(view.keep_running);
      if (view.unattended) policy.input.checked = false;
      actions.push(
        view.unattended
          ? node('small', 'Resume when you leave. Category tickets pause when you return.')
          : policy.label,
        button(
          'Resume',
          () => request('resume', view.revision, { keepRunning: policy.input.checked }),
          true
        )
      );
    } else if (!review && enabled(view.state)) {
      actions.push(
        node(
          'small',
          view.keep_running
            ? 'Runs at low priority while you use this Mac. Switch Away off to pause.'
            : 'Keyboard or mouse activity pauses this review.'
        )
      );
    }
    const observations = node('section');
    observations.className = 'away-section';
    if (!records) {
      observations.setAttribute('aria-label', 'Discovered');
      observations.append(node('h3', 'Discovered'));
    }
    for (const f of view.folders) {
      if (f.key === 'chosen' || f.earlier || (!records && f.problem)) continue;
      const row = node('fieldset');
      const title = `${folders[f.key][0]} · ${f.manager}`;
      row.append(
        node(
          'strong',
          f.problem ? `${folders[f.key][0]} · ${f.problem}` : records ? title : describe(f)
        )
      );
      if (f.findings?.length) {
        const list = node('ul');
        const unchanged = node('ul');
        const reload = records
          ? revision => request(revision ? 'records' : 'report', revision, { offsets: pages })
          : refresh;
        for (const d of f.findings) {
          const target = d.change === 'unchanged' && !d.analyzed ? unchanged : list;
          target.append(evidence(f, d, reload));
        }
        row.append(list);
        if (unchanged.childElementCount) {
          const more = node('details');
          more.append(
            node('summary', `Unchanged files · ${unchanged.childElementCount}`),
            unchanged
          );
          row.append(more);
        }
      } else if (!f.problem) row.append(node('p', 'No current findings on this page.'));
      const page = offset =>
        request(records ? 'records' : 'history', view.revision, {
          review,
          offsets: { ...pages, [f.key]: offset }
        });
      if (f.offset) row.append(button('Previous files', () => page(f.offset - 8)));
      if (f.next) row.append(button('More files', () => page(f.next)));
      if (!f.problem && /^[a-z0-9][a-z0-9-]{0,79}$/.test(f.slug || '')) {
        const link = node('a', `Investigate in ${rooms[f.key]} →`);
        link.href = `/workspaces/${encodeURIComponent(f.slug)}?mode=details`;
        row.append(link);
      }
      observations.append(row);
    }
    if (records) {
      host.replaceChildren(
        node('strong', 'Saved Away records'),
        reason,
        observations,
        button('Back', () => request('view'))
      );
      return;
    }
    const select = value => request('history', undefined, { review: value || undefined });
    const submit = update => request('history', view.revision, { review, update });
    const stop = () => submit({ action: 'stop-discovery', review: view.review });
    const suggesting = !review && view.suggesting;
    const showIdeas = suggesting && view.state === 'complete' && activeHQ();
    if (suggesting && !showIdeas) {
      if (enabled(view.state))
        actions.push(
          node(
            'small',
            'Stopping workspace suggestions pauses this review. You can resume without suggestions.'
          )
        );
      actions.push(button('Stop suggestions for this review', stop));
    }
    host.replaceChildren(
      reportLead(view),
      reason,
      ...actions,
      ...(view.category_results?.length
        ? [categoryResults(view.category_results, (row, ideas) => openTicket(view, row, ideas))]
        : []),
      ...(showIdeas ? [ideaSection(view, refresh, stop)] : []),
      historyPicker(view, review, select),
      referenceEntry(view, host, refresh, openScanner),
      ...(view.references.chosen
        ? []
        : [sharingOptions(view, submit), ...connectionCards(view, submit)]),
      coverage(view.folders),
      decisionSection(view.folders, true, refresh),
      observations,
      decisionSection(view.folders, false, refresh),
      button('Refresh', refresh)
    );
    if (review) host.append(button('Latest report', () => request()));
    else if (view.state && !view.scan)
      host.append(
        button(
          view.unattended
            ? view.state === 'complete'
              ? 'Dismiss report'
              : 'Cancel review'
            : 'End review',
          () => request('dismiss', view.revision)
        )
      );
    else if (!view.scan || view.state === 'complete')
      host.append(button('New review', () => request('view')));
  }
  return { open: () => request(), close, summary, toggle };
}
