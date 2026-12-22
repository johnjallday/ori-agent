import { button, node, post } from './away-file.js';

// Only the nonce and explicit depth travel back. The location and exclusions
// are owner-facing labels, never a path argument or a manager proof.
export function folderRequest(action, revision, { token, contents }, criteria) {
  return {
    action,
    revision,
    choice: { token, contents: contents === true },
    ...(criteria && { criteria })
  };
}

export function folderPicker(dialog, host, view, confirmQuestion, request, cancel) {
  let pending;
  const { revision } = view;
  const discard = () => {
    if (pending) post(folderRequest('scan-discard', revision, pending)).catch(() => {});
    pending = null;
  };
  async function choose(choice) {
    dialog.addEventListener('close', discard, { once: true });
    const reviewing = Boolean(choice);
    const message = node('p', reviewing ? 'Checking access…' : 'Choose a folder on this Mac…');
    message.setAttribute('role', 'status');
    host.replaceChildren(message);
    try {
      const result = await post(
        reviewing
          ? folderRequest('scan-review', revision, choice)
          : { action: 'scan-pick', revision }
      );
      pending = result.choice;
      if (!dialog.open || !host.isConnected) return discard();
      if (pending) return display(pending, reviewing);
      message.textContent = result.reason || 'No folder chosen. Nothing scanned.';
    } catch (error) {
      if (error.message === '409') {
        message.textContent = 'The folder or review changed. Check your choices again.';
        const refresh = button('Check again', () => request());
        host.append(refresh, button('Cancel', cancel));
        refresh.focus();
        return;
      }
      message.textContent = 'The folder picker is unavailable. Check desktop access on this Mac.';
    }
    const retry = button('Choose again', () => choose());
    host.append(retry, button('Cancel', cancel));
    retry.focus();
  }
  function display(choice, reviewed) {
    const path = node('bdi', choice.location);
    const card = node('div');
    card.className = 'scan-location';
    card.append(node('small', 'One-time scan · This folder and its subfolders'), path);
    if (choice.excluded?.length) {
      const list = node('ul');
      for (const name of choice.excluded) {
        const item = node('li');
        item.append(node('bdi', name));
        list.append(item);
      }
      card.append(node('strong', 'Excluded here'), list);
    }
    const read = node('input');
    read.type = 'checkbox';
    const label = node('label');
    label.className = 'scan-folder';
    label.append(read, node('span', 'Read contents locally'));
    const next = reviewed
      ? button(
          'Start scan',
          () =>
            confirmQuestion(criteria => {
              dialog.removeEventListener('close', discard);
              request(folderRequest('scan', revision, choice, criteria));
            }),
          true
        )
      : button('Review scan', () => choose({ ...choice, contents: read.checked }), true);
    host.replaceChildren(
      node('h2', reviewed ? 'Confirm this scan' : 'Review folder'),
      card,
      node('p', 'Ori skips protected items, workspaces, links and other volumes.'),
      reviewed
        ? node('strong', choice.contents ? 'Metadata + local reading' : 'Metadata only')
        : label,
      node(
        'p',
        'Metadata checks names and dates. Local reading also checks supported text. No indexing, file changes, AI or agent sharing.'
      ),
      node(
        'p',
        'Private evidence expires if access changes, you scan an overlapping folder or Ori restarts. Only counts remain in history. Choose again for each new scan.'
      )
    );
    if (view.state === 'complete' && !view.scan)
      host.append(
        node('p', 'Starting ends the completed Away review and its session-only AI suggestions.')
      );
    host.append(next, button('Cancel', cancel));
    (reviewed ? next : read).focus();
  }
  return () => choose();
}
