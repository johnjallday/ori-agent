// Getting Downloads for Ori into Chrome: the press that puts the extension's
// folder on this Mac, where that folder is, and the steps for loading it. One
// piece any surface can show; what comes after (pairing) is not part of it.

// A page can neither link to this address nor open it: Chrome blocks both.
const EXTENSIONS_PAGE = 'chrome://extensions';

/** What is said after the press: Finder is named as showing it only if it did. */
export function folderWords({ shown }) {
  return shown
    ? 'Finder shows the folder, selected.'
    : 'The folder is ready, but Finder didn’t show it. Copy its path, then in Finder press ⌘⇧G and paste it. That opens the folder; ⌘↑ goes back to where you can drag it.';
}

/**
 * The piece. `box` is its element and `request` is downloads-browser.js's.
 * `set(folder, turn)` takes the folder a status named, '' for none; `turn()`,
 * read before asking for that status, keeps an answer from before a press from
 * undoing what the press said.
 */
export function chromeFolder({ node, button }, request) {
  const box = node('div', '', 'dm-chrome-folder');
  const status = node('p', '', 'dm-chrome-said');
  status.setAttribute('role', 'status');
  const press = button('', () => void put());
  press.classList.add('dm-chrome-get');
  press.dataset.focus = 'folder';
  const path = node('code', '', 'dm-chrome-path');
  const copy = button('Copy', async () => {
    try {
      await navigator.clipboard.writeText(path.textContent);
      say('Copied the folder’s path.');
    } catch {
      getSelection().selectAllChildren(path);
      say('Select the path and copy it.');
    }
  });
  copy.dataset.focus = 'folder-copy';
  copy.setAttribute('aria-label', 'Copy the folder’s path');
  const where = node('div', '', 'dm-chrome-where');
  where.append(path, copy);

  const steps = node('ol', '', 'dm-chrome-steps');
  const open = node('li', 'In Chrome, go to ');
  open.append(node('code', EXTENSIONS_PAGE), ' in the address bar.');
  steps.append(
    open,
    node('li', 'Turn on Developer mode, at the top right.'),
    node(
      'li',
      'Drag the folder from Finder onto that page. Chrome keeps using it from where it is.'
    )
  );
  box.append(press, status, where, steps);

  let turn = 0;
  let busy = false;
  // Why the last press failed stays until the next one, whatever a status says.
  let failed = false;

  function say(words) {
    status.textContent = words;
    status.hidden = !words;
  }

  function show(folder) {
    if (path.textContent !== folder) path.textContent = folder;
    where.hidden = !folder;
    press.textContent = folder ? 'Show the folder in Finder' : 'Get Downloads for Ori';
  }

  async function put() {
    if (busy) return;
    busy = true;
    turn++;
    // Not `disabled`, which would drop the keyboard's place.
    press.setAttribute('aria-disabled', 'true');
    failed = false;
    say('');
    try {
      const answer = await request('/folder');
      show(answer.folder);
      say(folderWords(answer));
    } catch (error) {
      failed = true;
      // Ori refused: the next status shows the path again if the folder is whole.
      if (error.status) show('');
      say(error.status ? error.message : 'Couldn’t reach Ori. Check that it is running.');
    } finally {
      busy = false;
      turn++;
      press.removeAttribute('aria-disabled');
    }
  }

  say('');
  show('');
  return {
    box,
    turn: () => turn,
    set(folder, asked = turn) {
      if (asked !== turn || busy) return;
      // What was said is about a folder that is no longer the one there.
      if (!failed && (folder || '') !== path.textContent) say('');
      show(folder || '');
    }
  };
}
