import { button, node, onAwayChange, post } from './away-file.js';
import { coverage } from './away-report.js';
import { scanChoices } from './file-scan-choices.js';

export function scanRequest(revision, folders) {
  return {
    action: 'scan',
    revision,
    selected: folders.map(({ key, proof, contents }) => ({
      key,
      proof,
      contents: contents === true
    }))
  };
}

const active = state => ['waiting', 'running', 'paused'].includes(state);
const titles = { waiting: 'Waiting to scan', running: 'Scanning files', paused: 'Scan paused' };

export function openScanner() {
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
  const unsubscribe = onAwayChange(() => {
    if (dialog.open && watching) request(undefined, true);
  });
  dialog.onclose = () => {
    clearTimeout(timer);
    unsubscribe();
    dialog.remove();
  };
  dialog.showModal();
  request();

  function progress(view) {
    const paused = view.state === 'paused';
    const command = action => request({ action, review: view.review, revision: view.revision });
    // Leave the actual controls in place while polling: a mouse-down or
    // keyboard focus on Stop must survive a new count or resource sample.
    if (watching?.revision !== view.revision || watching?.paused !== paused) {
      const status = node('p');
      status.setAttribute('role', 'status');
      const title = node('h2');
      const counts = node('div');
      body.replaceChildren(
        title,
        status,
        counts,
        button(
          paused ? 'Resume' : 'Pause',
          () => command(paused ? 'scan-resume' : 'scan-pause'),
          true
        ),
        button('Stop', () => command('scan-stop')),
        node(
          'p',
          'Close to keep this scan. Stopping saves partial coverage in history and can’t be resumed.'
        )
      );
      watching = { revision: view.revision, paused, title, status, counts, review: view.review };
    }
    watching.title.textContent = titles[view.state];
    if (watching.status.textContent !== view.reason) watching.status.textContent = view.reason;
    watching.counts.replaceChildren(coverage(view.folders, true));
    if (!paused) timer = setTimeout(() => request(undefined, true), 900);
  }

  async function request(data = { action: 'scan-options' }, poll = false) {
    clearTimeout(timer);
    const current = ++sequence;
    const previous = watching?.review;
    if (!poll) {
      watching = null;
      body.replaceChildren(node('p', 'Checking scan…'));
      body.focus();
    }
    try {
      const view = await post(data);
      if (data.action !== 'scan-options') document.dispatchEvent(new Event('file-scan-changed'));
      if (!dialog.open || current !== sequence) return;
      if (active(view.state) && view.scan) return progress(view);
      watching = null;
      if (active(view.state)) {
        body.replaceChildren(
          node('h2', view.state === 'paused' ? 'Away review paused' : 'Away review in progress'),
          node(
            'p',
            `${view.reason} Finish or end that review in Heading out before starting a scan.`
          ),
          button('Check again', () => request())
        );
        return;
      }
      if (previous || data.action === 'scan-stop') {
        body.replaceChildren(
          node('h2', 'Scan ended'),
          button('New scan', () => request())
        );
        return;
      }
      scanChoices(body, view, folders => request(scanRequest(view.revision, folders)), close);
    } catch (error) {
      if (!dialog.open || current !== sequence) return;
      watching = null;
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
