import { bindProjectDiscovery } from './documents-project-discovery.js';

// A review of the saved Files anchor, never a path or a filename-search grant.
export async function folderStaffingDraft(id) {
  try {
    const r = await fetch(`/api/workspaces/${encodeURIComponent(id)}/folder-manager-draft`, {
      cache: 'no-store'
    });
    return r.status === 200 ? await r.json() : null;
  } catch {
    return null;
  }
}

// One dialog serves the marker, the folded balloon, and the header (even
// off the map). Its controls survive background map redraws.
export function renderDocumentsLook(host, page, draft, current) {
  const id = draft.workspace_id;
  const scope = `${encodeURIComponent(draft.owner)}.${encodeURIComponent(id)}`;
  const key = `ori.documentsLook.dismissed.${scope}`;
  const el = name => host.querySelector(`[data-documents-${name}]`);
  const action = el('action'),
    dismiss = el('dismiss'),
    status = el('status');
  const heading = host.querySelector('h2');
  const returnControl = () => document.querySelector('[data-cmd-documents-manager]');
  let restoreFocus = true;
  const close = (restore = true) => {
    restoreFocus = restore;
    host.close();
  };
  host.onclose = () => {
    if (host.open) return;
    el('project-panel').hidden = true;
    if (restoreFocus) returnControl()?.focus({ preventScroll: true });
  };
  el('close').onclick = () => close();
  const face = () => {
    if (current())
      el('face').innerHTML = globalThis.WorkspaceRoleRoster?.avatarMarkup?.(draft.manager) || '';
  };
  face();
  if (draft.manager.appearance?.mode === 'character')
    globalThis.CharacterCatalog?.load?.()
      ?.then(face)
      .catch(() => {});
  el('manager').textContent = draft.manager.name;
  status.textContent = '';
  let collapsed = false;
  try {
    collapsed = localStorage.getItem(key) === '1';
  } catch {
    /* storage unavailable */
  }
  const saved = draft.look_state;
  const verify = draft.verify_folder;
  bindProjectDiscovery(el('projects'), el('project-panel'), id, Boolean(draft.project_discovery));
  const build = el('build');
  if (build) {
    build.hidden = !draft.station_offer;
    build.onclick = () => {
      if (!current() || !draft.station_offer) return;
      close(false);
      window.FileJanitorConsole?.openStationBuild(id, returnControl());
    };
  }
  const invite = 'Want me to look around Documents?';
  const paint = offer => {
    el('look-copy').hidden = !offer;
    dismiss.hidden = !offer;
    heading.textContent = verify ? 'Verify the Documents folder' : invite;
    el('description').textContent = verify
      ? 'Confirm that the linked folder is your current Documents folder. Verification saves its identity; it does not list files, enable search, or start a look.'
      : 'I’ll check names and folder structure. If a model is configured, it may receive those names and metadata, not document contents. Nothing moves.';
    action.textContent = saved
      ? saved === 'looking'
        ? 'View progress'
        : 'First-look report'
      : offer
        ? verify
          ? 'Verify Documents folder'
          : 'Start first look'
        : 'Documents first look…';
  };
  action.disabled = false;
  paint(host.open && !saved && !el('look-copy').hidden);
  const open = (offer = false) => {
    if (!current()) return;
    paint(offer && !saved);
    restoreFocus = true;
    if (!host.open) host.showModal();
    action.focus();
  };
  dismiss.onclick = () => {
    if (!current()) return;
    collapsed = true;
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* keep this visit usable */
    }
    close();
    page.commanderPresenter?.retick();
  };
  action.onclick = async () => {
    if (!current() || action.disabled) return;
    if (saved) {
      close();
      if (
        !globalThis.workspaceCommand?.openFolderAgent?.(action) &&
        !page.commanderPresenter?.review?.()
      )
        status.textContent = 'The saved look is loading. Try again in a moment.';
      return;
    }
    if (el('look-copy').hidden) {
      open(true);
      return;
    }
    action.disabled = true;
    dismiss.disabled = true;
    status.textContent = verify ? 'Verifying the linked folder…' : 'Opening the first-look ticket…';
    try {
      const r = await fetch(
        `/api/workspaces/${encodeURIComponent(id)}/${verify ? 'verify-documents-folder' : 'folder-manager-look'}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            verify
              ? { verification: verify }
              : { link: draft.look_link, agent: draft.manager.name, brief: draft.brief }
          )
        }
      );
      if (!r.ok) throw Error();
      if (current()) location.reload();
    } catch {
      // A lost POST reply is not permission to retry the write. Read status.
      const observed = await folderStaffingDraft(id);
      if (!current()) return;
      if (
        observed?.workspace_id === id &&
        (observed.look_state || (verify && observed.look_link))
      ) {
        location.reload();
        return;
      }
      status.textContent =
        'The folder or ticket could not be verified. Reload to check its current status.';
      action.textContent = 'Reload status';
      dismiss.hidden = true;
      action.disabled = false;
      action.onclick = () => location.reload();
      action.focus();
    }
  };
  dismiss.disabled = false;
  return {
    name: draft.manager.name,
    open,
    cue: () =>
      saved || collapsed
        ? null
        : {
            kind: 'report',
            line: invite,
            agent: draft.manager.name,
            activate: () => open(true),
            signature: `documents-invite|${scope}`,
            body(doc) {
              const b = doc.createElement('button');
              b.type = 'button';
              b.className = 'btn btn-primary btn-sm';
              b.textContent = 'About the first look';
              b.onclick = () => open(true);
              return b;
            }
          }
  };
}

export async function showAssignedFolderLook(page) {
  const host = globalThis.document?.getElementById?.('workspaceAssignedFolderLook');
  if (!host) return;
  const guided = document.getElementById('workspaceDocumentsLook');
  const id = page.workspaceId;
  const generation = (page.lookGeneration = (page.lookGeneration || 0) + 1);
  const current = () =>
    !page._destroyed && page.workspaceId === id && page.lookGeneration === generation;
  const names = page.workspace?.shared_data?.anchor_directory_reference_id
    ? page.getWorkspaceAgentNames()
    : [];
  if (!page.workspace?.shared_data?.anchor_directory_reference_id || !names.length) {
    host.hidden = true;
    setManager(null);
    return;
  }
  const draft = await folderStaffingDraft(id);
  if (!current()) return;
  const managerOffer = guided && draft?.workspace_id === id && draft?.manager?.name;
  if (managerOffer) {
    host.hidden = true;
    setManager(renderDocumentsLook(guided, page, draft, current));
    return;
  }
  setManager(null);
  function setManager(next) {
    const changed = page.documentsManager?.name !== next?.name;
    page.documentsManager = next;
    if (!next && guided?.open) guided.close();
    if (changed) globalThis.workspaceCommand?.refreshNextAction?.(id);
    page.commanderPresenter?.retick();
  }
  host.hidden = draft?.workspace_id !== id || !(draft.look_link || draft.look_state);
  if (host.hidden) return;
  const select = host.querySelector('[data-look-agent]'),
    action = host.querySelector('[data-look-action]'),
    status = host.querySelector('[data-look-status]');
  const selected = select.value;
  select.replaceChildren(...names.map(name => new Option(name, name)));
  if (names.includes(selected)) select.value = selected;
  host.querySelector('[data-look-description]').textContent = draft.look_state
    ? 'This workspace already has a first look.'
    : 'Open one ticket to review folder names and structure and suggest setup. File contents stay unread. Nothing is moved or installed.';
  host.querySelector('[data-look-picker]').hidden = Boolean(draft.look_state);
  action.textContent = draft.look_state
    ? draft.look_state === 'looking'
      ? 'View progress'
      : 'View report'
    : 'Look around';
  action.disabled = Boolean(draft.look_state && !page.folderAgentPhase);
  status.textContent = action.disabled ? 'Loading saved first look…' : '';
  action.onclick = async () => {
    if (!current()) return;
    if (draft.look_state) {
      if (!page.commanderPresenter?.review?.())
        status.textContent = 'The saved look is loading. Try again in a moment.';
      return;
    }
    action.disabled = true;
    try {
      const r = await fetch(`/api/workspaces/${encodeURIComponent(id)}/folder-manager-look`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ link: draft.look_link, agent: select.value, brief: draft.brief })
      });
      if (!r.ok) throw Error();
      if (current()) location.reload();
    } catch {
      if (current()) {
        status.textContent =
          'The first look could not be verified. Reload to check the saved ticket or report.';
      }
    }
  };
}
