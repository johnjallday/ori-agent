import { createLibraryClient } from './library-setup.js';
import { node, button, api } from './personal-vault.js';
import { workspaceNotePath } from './note-routes.js';

const plural = n => n + ' folder' + (n === 1 ? '' : 's');
const rootURL = id => '/roots/' + encodeURIComponent(id);
const commit = (review, extra = {}) => ({
  review_token: review.token,
  confirm: true,
  idempotency_key: crypto.randomUUID(),
  ...extra
});
const changed = 'The list changed. Check your linked folders and review again.';

export async function loadLinkedRoots(client) {
  const state = await client.request('/roots');
  if (state.provider_read_only !== false)
    throw Error('This Base is read-only. Check its plugin in Team and settings.');
  const roots = [...(state.roots || [])];
  let offset = state.next_offset;
  while (offset) {
    const page = await client.request('/roots?offset=' + offset);
    if (page.revision !== state.revision || (page.next_offset && page.next_offset <= offset))
      throw Error(changed);
    roots.push(...page.roots);
    offset = page.next_offset;
  }
  return { ...state, roots: roots.filter(row => !row.revoked_at) };
}

// A link is its own durable grant. Even in a multi-folder review every
// mutation uses its own fresh token, and each scan checks the actual scope
// shown before the press. Never silently split rows or interrupt a scan.
export async function listMusicRoot(client, root, shown, current) {
  const path = rootURL(root.id) + '/scans';
  const state = await client.request('/roots');
  if (
    !current() ||
    state.provider_read_only !== false ||
    state.tree_scan_scope !== shown.tree_scan_scope ||
    state.tree_scan_limit !== shown.tree_scan_limit
  )
    throw Error(changed);
  const review = await client.post(path + '/review', {
    if_revision: state.revision,
    include_subfolders: true
  });
  if (
    !current() ||
    !review.token ||
    review.root_id !== root.id ||
    review.root_path !== root.path ||
    review.scope_id ||
    review.includes_scan !== true ||
    review.interrupts_prior_scan !== false ||
    review.splits?.length ||
    review.scope !== shown.tree_scan_scope ||
    review.max_entries !== shown.tree_scan_limit ||
    !!review.reads_song_facts !== (shown.song_details?.state === 'on')
  )
    throw Error('The listing needs a new review. Check the folder in Team and settings.');
  const result = await client.post(path + '/commit', commit(review, { include_subfolders: true }));
  if (result.root_id !== root.id || !['complete', 'partial'].includes(result.status))
    throw Error('The folder stayed linked, but listing did not finish. You can try again.');
  return result.status === 'partial';
}

// onLinked hears of each saved link, so a retry offers only the folders that
// are left.
export async function linkMusicRoots(
  client,
  choices,
  shown,
  list,
  current,
  progress,
  onLinked = () => {}
) {
  let partial = false;
  for (const row of choices) {
    if (!current()) throw Error(changed);
    progress('Linking ' + row.name + '…');
    // A native pick already has its own single-use review. Suggested and
    // workspace rows resolve only through the host, never through a typed path.
    const review =
      row.review || (await client.post('/roots/music', { ...row.request, choice: row.key }));
    if (
      !current() ||
      !review.token ||
      review.root_path !== row.path ||
      review.includes_scan !== false
    )
      throw Error(changed);
    const result = await client.post('/roots/commit', commit(review));
    if (!result.root_id) throw Error(changed);
    onLinked(row);
    if (list) {
      progress('Listing songs in ' + row.name + '…');
      if (await listMusicRoot(client, { id: result.root_id, path: row.path }, shown, current))
        partial = true;
    }
  }
  return partial;
}

export async function reviewMusicTools(shown, offer, active) {
  if (!active()) return;
  if (
    !offer?.key ||
    !offer.format ||
    !offer.display_name ||
    offer.quest_id !== `install_${offer.key}` ||
    !['key', 'quest_id', 'format', 'display_name', 'plugin_name'].every(
      field => shown?.[field] === offer[field]
    )
  )
    throw Error('The plugin status changed. Check your songs again.');
  const { reviewSongWorkspaceTools } = await import('./setup-journey.js');
  if (active()) return reviewSongWorkspaceTools(offer, { fromBase: true });
}

// A first idea belongs to this Base's own notes, never to a linked folder.
export function startIdea({ id, slug, trigger, active }) {
  const doc = trigger.ownerDocument;
  if (!active() || !slug || doc.querySelector('dialog.home-review[open]')) return;
  const dialog = node('dialog', '', 'home-review music-links');
  const form = node('form'),
    body = node('section'),
    footer = node('footer');
  const title = node('h2', 'Start a song idea');
  title.id = 'music-idea-heading';
  dialog.setAttribute('aria-labelledby', title.id);
  const name = node('input'),
    idea = node('textarea');
  name.required = true;
  name.maxLength = 120;
  idea.rows = 4;
  idea.maxLength = 8000;
  const nameLabel = node('label', 'Working title'),
    ideaLabel = node('label', 'First idea (optional)');
  nameLabel.append(name);
  ideaLabel.append(idea);
  const status = node('p');
  status.setAttribute('role', 'alert');
  body.append(
    title,
    node('p', 'Save a note in Music Production. Your project folders stay untouched.'),
    nameLabel,
    ideaLabel,
    status
  );
  const cancel = button('Cancel', () => dialog.close());
  const save = node('button', 'Save idea');
  save.type = 'submit';
  save.disabled = true;
  name.oninput = () => {
    save.disabled = !name.value.trim();
  };
  footer.append(cancel, save);
  form.append(body, footer);
  dialog.append(form);
  let saving = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || !active() || !name.value.trim()) return;
    saving = form.inert = true;
    status.textContent = 'Saving idea…';
    try {
      const { note } = await api('/api/workspaces/' + encodeURIComponent(id) + '/notes', {
        name: name.value.trim(),
        content: idea.value.trim(),
        tags: ['song-idea']
      });
      if (!note?.id || note.workspace_id !== id) throw Error();
      if (active()) window.location.assign(workspaceNotePath(slug, note.id));
      dialog.close();
    } catch {
      saving = form.inert = false;
      status.textContent = 'Couldn’t confirm the save. Check your Base notes before trying again.';
    }
  };
  dialog.oncancel = e => {
    if (saving) e.preventDefault();
  };
  dialog.onclose = () => {
    dialog.remove();
    if (active()) trigger.focus();
  };
  doc.body.append(dialog);
  dialog.showModal();
  name.focus();
}

/**
 * listingLine words how a linked folder's newest listing ended. A folder never
 * listed, one listed in part and one whose listing failed are three different
 * things, and none of them says the folder has no songs. Pure.
 */
export function listingLine(root) {
  if (root?.needs_review) return 'Needs review';
  switch (root?.last_scan?.status) {
    case undefined:
      return 'Not listed yet';
    case 'complete':
      return 'Songs listed';
    case 'partial':
      return 'Partly listed · Some locations could not be checked';
    case 'running':
      return 'Listing songs now';
    default:
      return 'Last listing did not finish · List songs to try again';
  }
}

const detailsNotice =
  'Song details are on for this Base, so listing also reads them from your project files. You can turn them off in Team and settings.';

function surveyToken(id) {
  try {
    return sessionStorage.getItem('ori.music.scan.' + id);
  } catch {
    return null;
  }
}
function scanLine(state) {
  return (
    'List up to ' +
    state.tree_scan_limit +
    ' entries per folder. Scope includes ' +
    state.tree_scan_scope +
    '.'
  );
}

export function openMusicLinks({ id, trigger, active, done, reviewTools, offer, journey }) {
  const doc = trigger.ownerDocument;
  if (!active() || doc.querySelector('dialog.home-review[open]')) return;
  const client = createLibraryClient(id);
  const dialog = node('dialog', '', 'home-review music-links');
  dialog.setAttribute('aria-labelledby', 'music-links-heading');
  const header = node('header');
  const close = button('', () => dialog.close());
  close.className = 'btn-close';
  close.setAttribute('aria-label', 'Close');
  header.append(node('strong', 'Music Production'), close);
  const section = node('section'),
    title = node('h2'),
    body = node('div'),
    status = node('p'),
    footer = node('footer');
  title.id = 'music-links-heading';
  title.tabIndex = -1;
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  section.append(title, body, status);
  dialog.append(header, section, footer);
  journey?.header(header, close, 'folders');
  const current = () => active() && dialog.open;
  const selected = new Map();
  const token = surveyToken(id);
  let busy = false,
    state,
    message = '',
    listed = false,
    tools = false;
  let source = token ? 'scan' : 'workspaces';
  const visits = new Map();
  function screen(label, copy) {
    title.textContent = label;
    body.replaceChildren(node('p', copy));
    footer.replaceChildren();
    status.textContent = '';
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
  }
  function action(label, fn, primary = false) {
    const b = button(label, () => run(fn));
    if (primary) b.type = 'submit';
    return b;
  }
  async function run(fn) {
    if (!current() || busy) return;
    busy = true;
    body.inert = footer.inert = close.disabled = true;
    try {
      await fn();
    } catch (error) {
      if (!current()) return;
      screen(
        'Check linked folders',
        error.message || 'Connection interrupted. Check which folders were saved.'
      );
      body.append(
        node(
          'p',
          'Any completed links are kept. Your original files stay in place.' +
            (selected.size ? ' ' + plural(selected.size) + ' still selected to link.' : '')
        )
      );
      footer.append(
        journey ? skipFolders() : action('Close', () => dialog.close()),
        action('Check folders', start, true)
      );
    } finally {
      busy = false;
      body.inert = footer.inert = close.disabled = false;
    }
  }
  function description(name, path, info) {
    const copy = node('span');
    copy.append(node('strong', name), node('small', path));
    if (info) copy.append(node('small', info));
    return copy;
  }
  async function start() {
    visits.clear();
    status.textContent = 'Checking linked folders…';
    state = await loadLinkedRoots(client);
    if (!current()) return;
    // A link whose answer was lost is saved all the same.
    for (const root of state.roots) if (!root.needs_review) selected.delete(root.path);
    if (!state.initialized) {
      const review = await client.post('/initialize/review');
      if (!current()) return;
      if (review.home_id !== id || !review.token || review.linked_count !== 0)
        throw Error('Review the existing projects in Team and settings before adding folders.');
      screen(
        'Start an empty song list?',
        'This creates the list in your Base. You’ll choose folders separately.'
      );
      footer.append(
        journey ? skipFolders() : action('Cancel', () => dialog.close()),
        action(
          'Start song list',
          async () => {
            await client.post('/initialize/commit', commit(review));
            await start();
          },
          true
        )
      );
      return;
    }
    if (state.roots.length) manage();
    else await choose(!token && state.picker_available ? 'pick' : source);
  }
  function change(text, hasListing = false, next = true) {
    message = text;
    listed = hasListing;
    dialog.close(next ? 'next' : '');
  }
  function manage() {
    screen(
      'Linked folders',
      'Your files stay where they are. List songs when you want to check for changes.'
    );
    for (const root of state.roots) {
      const row = node('div', '', 'music-link-row');
      const info = listingLine(root);
      const name = root.path.split(/[\\/]/).pop();
      row.append(description(name, root.path, info));
      if (!root.needs_review)
        row.append(
          action('List songs', () => {
            screen('List songs in ' + name + '?', scanLine(state));
            body.append(node('p', root.path));
            if (state.song_details?.state === 'on') body.append(node('p', detailsNotice));
            footer.append(
              action('Back', manage),
              action(
                'List songs',
                async () => {
                  status.textContent = 'Listing songs…';
                  const partial = await listMusicRoot(client, root, state, current);
                  change(
                    partial ? 'Some locations could not be checked.' : 'Song list updated.',
                    true
                  );
                },
                true
              )
            );
          })
        );
      row.append(
        action('Unlink', async () => {
          const path = rootURL(root.id) + '/revoke';
          const review = await client.post(path + '/review', { if_revision: state.revision });
          if (!current() || review.root_id !== root.id || !review.token) throw Error(changed);
          screen(
            'Unlink ' + name + '?',
            'Stop checking this folder. ' +
              (review.entry_count ? 'Your saved song history stays in this Base. ' : '') +
              'No files or workspaces will be deleted.'
          );
          body.append(node('p', root.path));
          footer.append(
            action('Back', start),
            action(
              'Unlink folder',
              async () => {
                await client.post(path + '/commit', commit(review));
                change('Folder unlinked. Original files are unchanged.', false, false);
              },
              true
            )
          );
        })
      );
      body.append(row);
    }
    if (journey)
      footer.append(
        action('Link more folders', () => choose(source)),
        action('Continue', () => dialog.close('next'), true)
      );
    else
      footer.append(
        action('Done', () => dialog.close()),
        action('Link more folders', () => choose(source), true)
      );
    if (offer?.display_name && current())
      body.append(
        action(`Review ${offer.display_name} plugin`, () => {
          tools = true;
          dialog.close();
        })
      );
  }
  function skipFolders() {
    return action('Skip folders', () => dialog.close('skip'));
  }
  function defer() {
    if (state.roots.length) return action('Back', start);
    return journey ? skipFolders() : action('Maybe later', () => dialog.close());
  }
  async function choose(which) {
    source = which;
    screen(
      'Which folders belong here?',
      'Choose folders that contain your projects. You’ll review the links before saving.'
    );
    const tabs = node('div', '', 'music-link-tabs');
    const options = token ? [['scan', 'Suggested']] : [];
    options.push(
      ['workspaces', 'Workspaces'],
      ['pick', /Mac/.test(navigator.platform) ? 'This Mac' : 'This computer']
    );
    for (const [key, label] of options) {
      const b = action(label, () => choose(key));
      b.setAttribute('aria-pressed', String(which === key));
      tabs.append(b);
    }
    body.append(tabs);
    const pick = action('Choose a folder…', pickNative, true);
    pick.disabled = !state.picker_available;
    if (which === 'pick') {
      body.append(
        node(
          'p',
          state.picker_available
            ? 'Choose a folder on this computer. Any suggestions you selected will stay in the review.'
            : 'The folder picker is unavailable here. Open Ori on the computer with your projects.'
        )
      );
      footer.append(defer(), pick);
      return;
    }
    const req = which === 'scan' ? { source: which, scan: token } : { source: which };
    status.textContent = 'Checking folders…';
    if (!visits.has(which)) {
      const result = await client.post('/roots/music', req).catch(() => null);
      visits.set(which, result);
    }
    if (!current()) return;
    status.textContent = '';
    const { folders: optionsHere, project_app: app } = visits.get(which) || {};
    if (!optionsHere?.length)
      body.append(
        node(
          'p',
          !optionsHere
            ? 'These suggestions are unavailable. Choose a folder from your computer.'
            : which === 'scan'
              ? 'No suggested project folders. Choose a folder yourself.'
              : 'No workspaces backed by a folder are available.'
        )
      );
    const next = action('Review', () => review([...selected.values()]), true);
    function update() {
      next.disabled = !selected.size;
      next.textContent = selected.size ? 'Review ' + plural(selected.size) : 'Review links';
    }
    for (const row of optionsHere || []) {
      const already = state.roots.some(root => !root.needs_review && root.path === row.path);
      const label = node('label', '', 'music-link-row');
      const check = node('input');
      check.type = 'checkbox';
      check.checked = already || selected.has(row.path);
      check.disabled = already;
      check.onchange = () => {
        if (check.checked) selected.set(row.path, { ...row, request: req });
        else selected.delete(row.path);
        update();
      };
      const hint = already
        ? 'Already linked'
        : row.songs
          ? `${row.songs} ${app || 'music'} project${row.songs === 1 ? '' : 's'} seen in your scan`
          : 'Existing workspace stays in place';
      label.append(check, description(row.name, row.path, hint));
      body.append(label);
    }
    if (state.picker_available) body.append(action('Choose a folder…', pickNative));

    update();
    footer.append(defer(), next);
  }
  async function pickNative() {
    const pick = await client.post('/roots/pick');
    if (!current() || pick.cancelled) return;
    if (!pick.selection_token) throw Error(changed);
    const stateNow = await client.request('/roots');
    if (!current()) return;
    const result = await client.post('/roots/review', {
      selection_token: pick.selection_token,
      if_revision: stateNow.revision
    });
    if (!current() || !result.token || !result.root_path || result.includes_scan !== false)
      throw Error(changed);
    if (state.roots.some(row => !row.needs_review && row.path === result.root_path)) {
      await start();
      status.textContent = 'This folder is already linked. Choose List songs to check for changes.';
      return;
    }
    selected.delete(result.root_path);
    review([
      { name: result.root_path.split(/[\\/]/).pop(), path: result.root_path, review: result },
      ...selected.values()
    ]);
  }
  function review(choices) {
    screen(
      'Link ' + plural(choices.length) + '?',
      'Ori will save these locations and allow metadata checks in this Base. No files will move and no song workspaces will be created.'
    );
    for (const row of choices) {
      const line = node('div', '', 'music-link-row');
      line.append(description(row.name, row.path));
      body.append(line);
    }
    const label = node('label', '', 'music-link-row');
    const now = node('input');
    now.type = 'checkbox';
    now.checked = state.song_details?.state !== 'on';
    label.append(now, description('List songs now', scanLine(state)));
    body.append(
      label,
      node(
        'p',
        'You can unlink folders or list songs later. Linking alone does not open project files or audio.'
      )
    );
    // An earlier yes to song details applies to every listing from now on.
    if (state.song_details?.state === 'on') body.append(node('p', detailsNotice));
    const accept = action(
      '',
      async () => {
        const list = now.checked;
        // If the network drops after a commit, closing still refreshes the Base.
        message = 'Check Manage folders to see which changes were saved.';
        const partial = await linkMusicRoots(
          client,
          choices,
          state,
          list,
          current,
          text => {
            status.textContent = text;
          },
          row => selected.delete(row.path)
        );
        change(
          plural(choices.length) +
            ' linked.' +
            (list
              ? partial
                ? ' Some locations could not be checked.'
                : ' Song list updated.'
              : ' List songs later from Manage folders.'),
          list
        );
      },
      true
    );
    now.onchange = () => {
      accept.textContent = now.checked ? 'Link & list songs' : 'Link ' + plural(choices.length);
    };
    now.onchange();
    footer.append(
      action('Back', () => choose(source)),
      accept
    );
  }
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove();
      if (!active()) return;
      if (journey) {
        if (dialog.returnValue === 'skip') void journey.go('studio');
        else if (dialog.returnValue === 'next') void journey.go('songs', message);
        else void journey.leave(message);
      } else if (tools) void reviewTools();
      else if (message) void done(message, listed);
      else trigger.focus();
    },
    { once: true }
  );
  doc.body.append(dialog);
  dialog.showModal();
  void run(start);
}
