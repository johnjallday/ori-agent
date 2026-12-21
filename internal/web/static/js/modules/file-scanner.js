import { button, node, post } from './away-file.js';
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
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  request();

  async function request(data = { action: 'scan-options' }) {
    body.replaceChildren(node('p', 'Checking folders…'));
    body.focus();
    try {
      const view = await post(data);
      if (data.action === 'scan') document.dispatchEvent(new Event('file-scan-changed'));
      if (!dialog.open) return;
      if (view.state && view.state !== 'complete') {
        body.replaceChildren(
          node('h2', view.scan ? 'Scan in progress' : 'Away review in progress'),
          node('p', view.reason),
          button('Refresh', () => request())
        );
        return;
      }
      scanChoices(body, view, folders => request(scanRequest(view.revision, folders)), close);
    } catch (error) {
      if (!dialog.open) return;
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
