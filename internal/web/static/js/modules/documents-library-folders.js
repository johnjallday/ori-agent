import { documentsExplore } from './documents-explore.js';
import { miniFolder } from './documents-folder-art.js';
import { collectionContext } from './documents-library-history.js';
import { ungroupedFolders } from './documents-library-ungrouped.js';

// One report revision owns both editors. Never resolve membership by title,
// filename search or a document ID.
export async function documentsChoice(id, fields, signal) {
  const response = await fetch(`/api/workspaces/${encodeURIComponent(id)}/documents-first-look`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(fields)
  });
  if (fields.action === 'send_review' && [422, 502].includes(response.status)) {
    const failure = Error('Incomplete folder review');
    failure.reviewStatus = response.status;
    throw failure;
  }
  if (!response.ok)
    throw Error(
      'Could not verify this choice. Reopen Shelves to check the collection and folders.'
    );
  return response.json();
}

// Select only a server-issued suggestion, never a title or an edited set.
export function focusSuggestion(data, suggestion) {
  return {
    ...data,
    suggestion,
    group: suggestion.group,
    history: suggestion.history,
    group_name: suggestion.name,
    members: suggestion.folders,
    observation: suggestion.reason,
    question: '',
    next: []
  };
}

export function discoveryProgress({ node, button, body, ungrouped: browse }, data, finish) {
  if (data.names_listed == null) return;
  const progress = node('section', '');
  progress.className = 'discovery-progress';
  progress.setAttribute('aria-label', 'Discovery progress');
  const folders = data.folders?.length || 0;
  progress.append(
    node(
      'small',
      `${data.names_listed} ${data.used_inside_names ? 'top-level ' : ''}names listed · ${data.names_checked} checked by manager`
    ),
    node('strong', `${data.folders_reviewed} of ${folders} folders reviewed by you`)
  );
  const meter = node('progress', '');
  meter.max = folders || 1;
  meter.value = data.folders_reviewed;
  meter.setAttribute('aria-label', 'Folders reviewed by you');
  progress.append(meter);
  const ungrouped = data.ungrouped || [];
  const details = node('details', '');
  details.append(
    node('summary', `Ungrouped · ${ungrouped.length}`),
    node('small', 'All listed folders without a saved link, including skipped and pending folders.')
  );
  if (ungrouped.length) {
    const names = node('ul', '');
    names.tabIndex = 0;
    details.ontoggle = () => {
      if (!details.open || names.childElementCount) return;
      // Give exclusions and skips a visible place in a short preview.
      const separate = name => data.ungrouped_status?.[name] === 'separate';
      const preview = browse
        ? [...ungrouped.filter(separate), ...ungrouped.filter(name => !separate(name))].slice(0, 6)
        : ungrouped;
      for (const name of preview) names.append(node('li', name));
    };
    details.append(names);
    if (browse) details.append(button('Browse Ungrouped', browse));
  }
  progress.append(details);
  if (data.pending || data.more || data.can_ask) progress.append(button('Finish later', finish));
  body.append(progress);
}

// Keep continuation separate from the active editor. Listing never implies
// consent to send another batch, and declining never changes coverage.
export function discoveryActions({ node, button, body }, data, choose, reviewNames) {
  if (data.interrupted)
    body.append(
      node(
        'p',
        'Listing interrupted. Recheck from the beginning, one page at a time. Previous names and decisions stay saved.'
      )
    );
  else if (data.limit_reached)
    body.append(node('p', 'Partial view · report limit reached. Some names are not listed.'));
  else if (data.partial)
    body.append(node('p', 'Partial view. Some names were skipped or beyond the listing limit.'));
  if (data.more) {
    const row = node('div', '');
    row.className = 'documents-look__actions library-actions';
    row.append(
      button(data.interrupted ? 'Restart listing' : 'List next page', () => choose('list_more')),
      node('small', 'Up to 500 top-level entries. No model request.')
    );
    body.append(row);
  }
  if (data.can_ask && reviewNames) {
    const retry = node('details', '');
    const summary = node('summary', 'Review saved names with the manager’s model');
    retry.append(
      summary,
      node(
        'p',
        `Choose from ${data.review_count} saved top-level names. Names one level inside checked folders are selected by default. Up to 96 names and 12 KiB of name text. File contents stay private.`
      )
    );
    if (data.reused?.length)
      retry.append(
        node(
          'p',
          `Includes ${data.reused.length} earlier names to find connections across batches: ${data.reused.join(' · ')}`
        )
      );
    const actions = node('div', '');
    actions.className = 'documents-look__actions library-actions';
    actions.append(
      button('Review saved names', reviewNames, true),
      button('Not now', () => {
        retry.open = false;
        summary.focus();
      })
    );
    retry.append(actions);
    body.append(retry);
  }
}

export function collectionQueue({ node, button, body }, data, select) {
  if (!(data.suggestions?.length > 1)) return;
  const list = node('div', '');
  list.className = 'collection-queue';
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', 'Folder collections');
  for (const item of data.suggestions) {
    const { group } = item;
    const state = !group
      ? 'Review'
      : group.action === 'remove_collection'
        ? 'Removed'
        : group.collection_id
          ? 'Saved'
          : group.action === 'keep'
            ? 'Kept'
            : 'Skipped';
    const pick = button('', () => select(focusSuggestion(data, item)));
    pick.append(
      node('strong', group?.name || item.name),
      node('span', !group && item.local ? 'Local · Review' : state)
    );
    pick.setAttribute('aria-pressed', String(item.id === data.suggestion.id));
    list.append(pick);
  }
  body.append(list);
}

export function collectionEditor({ node, button, data, choose, cancel, skip, drafts }) {
  const saved = data.group?.collection_id ? data.group : null;
  const form = node('fieldset', '');
  form.className = 'folder-collection-editor';
  const name = node('input', '');
  name.type = 'text';
  name.className = 'form-control';
  name.setAttribute('aria-label', 'Collection name');
  name.maxLength = 64;
  const draft = drafts?.get(data.suggestion.id);
  name.value = draft?.name ?? saved?.name ?? data.group_name ?? data.prefix ?? '';
  form.append(node('legend', 'Collection name', 'h6'), name);
  const selected = new Set(draft?.folders || saved?.folders || data.members);
  const unavailable = new Set(data.unavailable);
  const extras = node('details', '');
  extras.append(node('summary', 'Add folder'));
  const choices = new Set([...data.members, ...selected]);
  const count = node('small', '');
  count.setAttribute('aria-live', 'polite');
  form.append(count);
  function checkbox(folder, illustrated = false) {
    const label = node('label', '');
    const box = node('input', '');
    box.type = 'checkbox';
    box.value = folder;
    box.checked = selected.has(folder);
    box.disabled = unavailable.has(folder) && !box.checked;
    box.onchange = () => {
      if (box.checked) selected.add(folder);
      else selected.delete(folder);
      update(true);
    };
    if (illustrated) {
      const art = node('span', '', 'doc-mini');
      art.innerHTML = miniFolder();
      label.append(art);
    }
    label.append(box, node('span', folder + (unavailable.has(folder) ? ' · unavailable' : '')));
    return label;
  }
  const members = drafts ? node('div', '', 'doc-grid') : form;
  for (const folder of choices) members.append(checkbox(folder, Boolean(drafts)));
  if (drafts) form.append(members);
  const others = data.folders.filter(f => !choices.has(f));
  if (others.length) {
    const filter = node('input', '');
    filter.type = 'search';
    filter.setAttribute('aria-label', 'Filter folders to add');
    filter.placeholder = 'Filter listed folders';
    filter.className = 'form-control';
    const list = node('div', '');
    list.className = 'collection-extras';
    const populate = () => {
      const term = filter.value.toLowerCase().trim();
      const matches = others.filter(f => f.toLowerCase().includes(term));
      list.replaceChildren(...matches.slice(0, 100).map(checkbox));
      if (matches.length > 100)
        list.append(
          node('small', `Showing 100 of ${matches.length}. Narrow the filter to find a folder.`)
        );
      if (!matches.length) list.append(node('small', 'No matching listed folders.'));
    };
    if (others.length > 12) extras.append(filter);
    filter.oninput = populate;
    extras.ontoggle = () => {
      if (extras.open) populate();
    };
    extras.append(list);
    form.append(extras);
  }
  const save = button(
    saved ? 'Save changes' : 'Save collection',
    () =>
      choose(
        saved ? 'edit_collection' : 'save_collection',
        { name: name.value.trim(), folders: [...selected] },
        'Saved in Documents Library. Nothing moved.'
      ),
    true
  );
  save.classList.add('library-primary');
  function update(changed = false) {
    if (changed && drafts)
      drafts.set(data.suggestion.id, { name: name.value, folders: [...selected] });
    const invalid = [...selected].some(f => unavailable.has(f));
    const duplicate =
      drafts &&
      data.suggestions?.some(
        other =>
          other.id !== data.suggestion.id &&
          other.group?.collection_id &&
          other.group.action !== 'remove_collection' &&
          other.group.name?.toLowerCase() === name.value.trim().toLowerCase()
      );
    count.textContent = duplicate
      ? 'That name is already on another shelf.'
      : invalid
        ? 'Uncheck unavailable folders to save.'
        : `${selected.size} selected · Choose at least two folders.`;
    save.disabled =
      invalid ||
      duplicate ||
      !name.value.trim() ||
      selected.size < 2 ||
      (saved &&
        name.value.trim() === saved.name &&
        selected.size === saved.folders.length &&
        saved.folders.every(f => selected.has(f)));
  }
  name.oninput = update;
  update();
  const actions = node('div', '');
  actions.className = 'documents-look__actions library-actions';
  actions.append(save);
  if (skip) actions.append(button(drafts ? 'Skip this suggestion' : 'Skip', skip));
  if (cancel) actions.append(button('Cancel', cancel));
  if (drafts || (!saved && data.names_checked))
    form.append(
      node(
        'p',
        'Saving links these folders in Documents Library. It won’t move or tag any files or folders.',
        'doc-note'
      )
    );
  form.append(actions);
  return form;
}

export function libraryCollection(ui, handoff) {
  const { id, node, button, body, run } = ui;
  function open(collectionID, browse = false) {
    run(
      'shelves',
      browse ? 'Ungrouped' : 'Folder collection',
      async () => ({
        data: await documentsChoice(id, { action: 'collection', collection_id: collectionID })
      }),
      browse ? showUngrouped : render
    );
  }
  function publish(data) {
    if (ui.page.workspaceId === id) ui.page.documentsManager?.updateReport?.(data);
    document.dispatchEvent(
      new CustomEvent('ori:documents-look-changed', { detail: { workspaceID: id } })
    );
  }
  function previewNames(data) {
    const panel = node('div', '', 'doc-library-review');
    const review = documentsExplore({
      host: ui.dialog,
      panel,
      node,
      button,
      manager: ui.manager.name,
      data,
      request: (fields, signal) => documentsChoice(id, fields, signal),
      start: title => {
        ui.show('shelves', title);
        body.append(panel);
      },
      back: () => open(data.group?.collection_id),
      recover: message =>
        run(
          'shelves',
          'Folder collection',
          () => documentsChoice(id, { action: 'collection' }),
          latest => {
            publish(latest);
            ui.status.textContent =
              latest.revision === data.revision ? message : 'Restored the latest saved report.';
            render({ data: latest });
          }
        ),
      complete: ({ report, omitted }) => {
        publish(report);
        ui.show('shelves', 'Folder collection');
        render({ data: report, previous: data });
        if (omitted)
          ui.status.textContent =
            'Some suggestions didn’t match the selected folders and were left out.';
        ui.dialog.querySelector('h3').focus();
      }
    });
    review.share();
    const heading = ui.dialog.querySelector('h3');
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start', behavior: 'instant' });
    body.cancelReview = () => {
      delete body.cancelReview;
      if (review.cancel()) {
        void documentsChoice(id, { action: 'collection' })
          .then(publish)
          .catch(() => {});
      }
    };
  }
  function submit(previous, choice) {
    const review = choice.action === 'review_selected';
    run(
      'shelves',
      review ? 'Ungrouped' : 'Folder collection',
      async () => {
        const data = await documentsChoice(id, { revision: previous.revision, ...choice });
        if (data.review_problem)
          return { data: previous, message: data.review_problem, selection: choice.folders };
        publish(data);
        return { data, previous };
      },
      result => {
        if (!review) {
          if (
            choice.action === 'undo_collection' &&
            previous.suggestion?.manual &&
            result.data.suggestion?.id !== previous.suggestion.id
          ) {
            ui.show('shelves', 'Ungrouped');
            return showUngrouped({ ...result, message: 'Collection creation undone.' });
          }
          return render(result);
        }
        const known = new Set(previous.suggestions?.map(g => g.id));
        const fresh = result.data.suggestions?.find(g => !known.has(g.id));
        if (!fresh)
          return showUngrouped({
            ...result,
            message:
              result.message || 'No new collections suggested. Previous choices are unchanged.'
          });
        ui.show('shelves', 'Folder collection');
        render({ data: focusSuggestion(result.data, fresh) });
      }
    );
  }
  function showUngrouped({ data, message, selection }) {
    ungroupedFolders(ui, data, choice => submit(data, choice), message, selection);
  }
  function render({ data, previous }) {
    const group = data.group;
    const choose = (action, fields) =>
      submit(data, {
        suggestion_id: action === 'list_more' ? undefined : data.suggestion.id,
        action,
        ...fields
      });
    const edit = () => {
      const editor = collectionEditor({
        node,
        button,
        data,
        choose,
        cancel: () => open(group?.collection_id)
      });
      body.replaceChildren(editor);
      editor.querySelector('input').focus();
    };
    if (data.suggestion?.manual) body.append(node('small', data.suggestion.reason));
    else if (data.basis) body.append(node('small', data.basis));
    discoveryProgress(ui, data, () => ui.dialog.close());
    collectionQueue(ui, data, selected => {
      body.replaceChildren();
      render({ data: selected });
      body.querySelector('[aria-pressed="true"]').focus();
    });
    body.append(node('p', data.observation));
    if (group?.folders) {
      body.append(node('h4', group.name));
      for (const folder of group.folders) {
        const missing = data.unavailable?.includes(folder);
        const row = node('article', folder + (missing ? ' · unavailable' : ''));
        if (!missing && group.collection_id) {
          const link = button('Show in Files', async () => {
            link.disabled = true;
            try {
              const location = await documentsChoice(id, {
                action: 'locate_folder',
                suggestion_id: data.suggestion.id,
                revision: data.revision,
                name: folder
              });
              const command = window.workspaceCommand;
              if (!row.isConnected || !ui.dialog.open) return;
              if (
                !location.stamp ||
                !location.link ||
                command?.page !== ui.page ||
                ui.page.workspaceId !== id ||
                ui.page._destroyed
              )
                throw Error();
              handoff(() => command.openCollectionFolder(location));
            } catch {
              row.textContent = `${folder} · unavailable. Reopen the collection to check the original.`;
            }
          });
          link.setAttribute('aria-label', `Show ${folder} in Files`);
          row.append(link);
        }
        body.append(row);
      }
    }
    if (group?.action === 'keep') {
      body.append(
        node('p', 'This group is only in First look. Save these links to the Library?'),
        button('Save collection', () => choose('convert_group'))
      );
    } else if (!group && data.members?.length) {
      body.append(collectionEditor({ node, button, data, choose, skip: () => choose('dismiss') }));
    } else if (group?.collection_id) {
      if (group.action !== 'remove_collection')
        body.append(
          button('Edit collection', edit),
          button('Remove collection', () => choose('remove_collection'))
        );
      body.append(button('Undo', () => choose('undo_collection')));
    }
    if (group && !group.collection_id) body.append(button('Undo', () => choose('undo')));
    collectionContext(ui, data, previous);
    discoveryActions(ui, data, choose, () => previewNames(data));
  }
  return { collection: open, ungrouped: () => open(undefined, true) };
}
