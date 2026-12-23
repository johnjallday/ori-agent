import { button, node, onAwayChange, post } from './away-file.js';
import { coverage, historyPicker } from './away-report.js';
import { referenceEntry } from './away-references.js';
import { scanChoices } from './file-scan-choices.js';
import { folderPicker } from './scan-folder.js';
import { questionEditor } from './scan-question.js';
import { editScan, savedShelf, scanRef } from './saved-scans.js';
import { matchDetail, matchList } from './scan-matches.js';

export function scanRequest(revision, folders, criteria) {
  return {
    action: 'scan',
    revision,
    ...(criteria && { criteria }),
    selected: folders.map(({ key, proof, contents }) => ({
      key,
      proof,
      contents: contents === true
    }))
  };
}

const active = state => ['waiting', 'running', 'paused'].includes(state);
const titles = { waiting: 'Waiting to scan', running: 'Scanning files', paused: 'Scan paused' };

// Opens on a report when given its ID, or on the choices. `question` and
// `workspace` only prefill the form until a scan starts: neither starts or
// approves one. `opener` finds the control to return to if it was redrawn.
export function openScanner(initial) {
  let prefill = typeof initial === 'string' ? undefined : initial;
  const opener = prefill?.opener;
  const dialog = node('dialog');
  dialog.className = 'away-explorer file-scanner';
  dialog.setAttribute('aria-label', 'Scan files');
  const close = () => dialog.close();
  const head = node('header');
  head.append(node('small', 'Scan files · On this Mac'), button('Close', close));
  const body = node('div');
  body.tabIndex = -1;
  dialog.append(head, body);
  document.body.append(dialog);
  let sequence = 0;
  let timer;
  let watching;
  let reportID;
  let sending = false;
  let redisplay;
  function invalidate() {
    // During dispatch the only visible state is the waiting message. Let
    // the server finish its post-call verification; never replay the send.
    if (!dialog.open || sending) return;
    if (redisplay) {
      if (document.hidden) {
        sequence++;
        body.replaceChildren();
      } else redisplay();
      return;
    }
    if (watching) request(undefined, true);
    else if (reportID) report(reportID);
  }
  const unsubscribe = onAwayChange(invalidate);
  window.addEventListener('focus', invalidate);
  document.addEventListener('visibilitychange', invalidate);
  dialog.onclose = () => {
    clearTimeout(timer);
    unsubscribe();
    window.removeEventListener('focus', invalidate);
    document.removeEventListener('visibilitychange', invalidate);
    dialog.remove();
    // The browser returns focus itself, unless the control is gone.
    const focused = document.activeElement;
    if (!focused || focused === document.body) opener?.()?.focus();
  };
  dialog.showModal();
  if (typeof initial === 'string') report(initial);
  else request();

  const manage = () => button('Manage saved scans', () => request({ action: 'scan-library' }));

  function progress(view) {
    const paused = view.state === 'paused';
    const lost = view.folders?.some(f => f.key === 'chosen' && f.problem);
    const command = action => request({ action, review: view.review, revision: view.revision });
    // Leave the actual controls in place while polling: a mouse-down or
    // keyboard focus on Stop must survive a new count or resource sample.
    if (
      watching?.revision !== view.revision ||
      watching?.paused !== paused ||
      watching?.lost !== lost
    ) {
      const status = node('p');
      status.setAttribute('role', 'status');
      const title = node('h2');
      const counts = node('div');
      body.replaceChildren(
        title,
        status,
        counts,
        ...(lost
          ? []
          : [
              button(
                paused ? 'Resume' : 'Pause',
                () => command(paused ? 'scan-resume' : 'scan-pause'),
                true
              )
            ]),
        button('Stop', () => command('scan-stop')),
        manage(),
        node(
          'p',
          'Close to keep this scan. Stopping saves partial coverage in history and can’t be resumed.'
        )
      );
      watching = {
        revision: view.revision,
        paused,
        lost,
        title,
        status,
        counts,
        review: view.review
      };
    }
    watching.title.textContent = lost ? 'Folder unavailable' : titles[view.state];
    if (watching.status.textContent !== view.reason) watching.status.textContent = view.reason;
    watching.counts.replaceChildren(coverage(view.folders, true));
    if (!paused) timer = setTimeout(() => request(undefined, true), 900);
  }

  function report(review, offset = 0) {
    return request({ action: 'scan-report', review, match_offset: offset });
  }

  function showReport(view) {
    prefill = undefined; // "Scan again" is a new question.
    const page = offset => report(view.review, offset);
    const refresh = () => page(view.matches?.offset);
    const inspect = citation =>
      request({ action: 'scan-inspect', review: view.review, citation }, false, refresh);
    const choose = () => request();
    const status = view.references.incomplete
      ? 'Incomplete coverage · Findings reflect only the files checked.'
      : view.matches?.comparison
        ? 'Coverage complete · Only current matches are shown.'
        : 'Coverage complete · Only current references are shown.';
    body.replaceChildren(
      node('h2', 'Discovery Report'),
      node('p', status),
      ...(view.matches ? [matchList(view, inspect, page, choose)] : []),
      ...(view.matches?.comparison ? [] : [referenceEntry(view, body, refresh, choose, true)]),
      historyPicker(view, view.review, report, true),
      coverage(view.folders, true),
      button('Scan again', choose, true),
      button('Refresh report', refresh)
    );
  }

  async function request(data = { action: 'scan-options' }, poll = false, back, reply) {
    clearTimeout(timer);
    sending = data.action === 'scan-send';
    if (!reply) redisplay = null;
    const current = ++sequence;
    const previous = watching?.review;
    const reading = data.action === 'scan-report' || Boolean(back);
    reportID = reading ? data.review : undefined;
    if (!poll) {
      watching = null;
      body.replaceChildren(
        node('p', data.action === 'scan-send' ? 'Asking for one search term…' : 'Checking scan…')
      );
      body.focus(); // Inert while an Explorer is open above us.
    }
    try {
      if (data.action === 'scan-delete') {
        await post(data);
        if (dialog.open && current === sequence) return request();
        return;
      }
      const view = await post(data);
      if (!reading && data.action !== 'scan-options' && data.action !== 'scan-library')
        document.dispatchEvent(new Event('file-scan-changed'));
      if (!dialog.open || current !== sequence) return;
      sending = false;
      if (back) {
        // Keep only the transient suggestion while this inspection is open.
        // Refocusing rechecks the exact citation and revision without AI.
        if (reply && view.revision !== reply.revision) throw new Error('409');
        if (reply) view.help = reply.help;
        if (view.help?.suggestion) {
          const local = { action: 'scan-inspect', citation: data.citation, review: data.review };
          const saved = { revision: view.revision, help: view.help };
          redisplay = () => request(local, false, back, saved);
          if (document.hidden) return;
        }
        const help = (action, approval) =>
          request(
            {
              action,
              approval,
              citation: data.citation,
              review: data.review,
              revision: view.revision
            },
            false,
            back
          );
        return matchDetail(body, view, back, help);
      }
      if (reading) return showReport(view);
      if (data.action === 'scan-library') {
        body.replaceChildren(
          node(
            'p',
            view.saved_scans?.length
              ? 'Manage definitions without changing the current review.'
              : 'No saved scans yet.'
          )
        );
        savedShelf(body, view, request);
        body.append(button('Back to review', () => request()));
        return;
      }
      // Another tab may already own a newer session. Follow the visit we
      // were watching, never the most recent report or pending decisions.
      if (previous && (view.review !== previous || !active(view.state))) return report(previous);
      if (data.action === 'scan-stop') return report(data.review);
      if (active(view.state) && view.scan) {
        prefill = undefined; // Following a scan that already has its question.
        return progress(view);
      }
      watching = null;
      if (active(view.state)) {
        body.replaceChildren(
          node('h2', view.state === 'paused' ? 'Away review paused' : 'Away review in progress'),
          node(
            'p',
            `${view.reason} Finish or end that review in Heading out before starting a scan.`
          ),
          manage(),
          button('Check again', () => request())
        );
        return;
      }
      body.replaceChildren();
      savedShelf(body, view, request, scan => {
        const choices = node('div');
        body.append(choices);
        const scope = {
          ...view,
          savedScan: scan,
          folders: view.folders.filter(f => scan.folders.includes(f.key))
        };
        const start = data => request(data ? { ...data, saved_scan: scanRef(scan) } : undefined);
        const pick = scan.folders.includes('chosen')
          ? folderPicker(dialog, choices, view, confirm => confirm(), start, close)
          : undefined;
        scanChoices(
          choices,
          scope,
          folders => start(scanRequest(view.revision, folders)),
          close,
          pick
        );
      });
      // Kept for Back and for a refused start, which both return to this form.
      if (data.action === 'scan-save') prefill = undefined;
      const { question: draft, workspace } = prefill || {};
      const confirmQuestion = questionEditor(body, '', undefined, draft);
      const choices = node('div');
      body.append(choices);
      scanChoices(
        choices,
        view,
        folders =>
          confirmQuestion(criteria => request(scanRequest(view.revision, folders, criteria))),
        close,
        folderPicker(dialog, choices, view, confirmQuestion, request, close),
        folders =>
          confirmQuestion((criteria, question = '') =>
            editScan(body, view, request, { folders, question, criteria })
          ),
        workspace
      );
      if (view.last_scan) choices.append(button('Discovery Report', () => report(view.last_scan)));
    } catch (error) {
      if (!dialog.open || current !== sequence) return;
      sending = false;
      redisplay = null;
      watching = null;
      if (back) {
        body.replaceChildren(
          node(
            'p',
            data.action === 'scan-inspect'
              ? 'No current evidence. Check the file and folder access.'
              : 'AI help unavailable or the preview changed. Recheck the match and preview again.'
          ),
          button('Back to matches', back)
        );
        return;
      }
      body.replaceChildren(
        node(
          'p',
          error.message === '409'
            ? 'The review or folder access changed. Check your choices again.'
            : 'Couldn’t check the scan. Check local access on this Mac.'
        ),
        button('Check again', () => request())
      );
    }
  }
}
