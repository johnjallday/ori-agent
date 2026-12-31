import { tagIntroduction } from './document-tags.js';
import { openDocumentsLibrary } from './documents-library.js';
import { documentsTalk } from './documents-chat-interview.js';
import { mountDocumentsFirstLook } from './documents-first-look.js';
import { watchDocumentsReport } from './documents-report-exposure.js';
import { chatRefOf, folderAgentChat } from './folder-agent-chat.js';
import { bindDocumentsInterview } from './documents-interview.js';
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

// A saved look can have progress or a recovery action without a new consent link.
export function offersReportTags(draft) {
  return (
    !draft.first_look &&
    !draft.everyday_documents &&
    !draft.verify_folder &&
    !draft.look_failure &&
    !draft.library_unavailable &&
    Boolean(draft.look_ticket && ['reported', 'kept', 'completed'].includes(draft.look_state))
  );
}

export function hasDocumentsReview(draft) {
  return Boolean(
    draft.first_look ||
    (draft.everyday_documents && (draft.look_link || draft.look_state || draft.look_failure))
  );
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
  const heading = host.querySelector('[data-documents-look-copy] h2');
  const returnControl = () =>
    (host.dataset?.fromChat && document.getElementById('personalAssistantInput')) ||
    (host.dataset?.fromGuide && document.querySelector('[data-documents-guide]')) ||
    (host.dataset?.fromOverview && document.querySelector('[data-documents-first-look]')) ||
    (host.dataset?.fromMarker && document.querySelector('.ws-cmd-map-agent.is-command-node')) ||
    document.querySelector('[data-cmd-documents-manager]');
  // The questions are asked in the manager's chat. The guide window is for
  // reading and editing the whole guide, and the way in when chat is not.
  const openGuide = (fromChat = false) => {
    if (!current() || host.open) return;
    open(false, true);
    host.dataset[fromChat ? 'fromChat' : 'fromGuide'] = '1';
    el('report').openGuide?.();
  };
  const talk =
    draft.everyday_documents &&
    documentsTalk({
      id,
      manager: draft.manager,
      look: () => draft.first_look,
      openGuide: () => openGuide(true),
      firstLook: hasDocumentsReview(draft)
        ? () => {
            open(!draft.first_look && Boolean(draft.look_link));
            host.dataset.fromChat = '1';
          }
        : null
    });
  const teach = (trigger, topic) => {
    if (!current()) return;
    if (host.open) close(false);
    if (!talk.start(trigger || returnControl(), topic)) openGuide();
  };
  let restoreFocus = true;
  const close = (restore = true) => {
    restoreFocus = restore;
    host.close();
  };
  host.onclose = () => {
    if (host.open) return;
    closeDiscovery?.();
    interview?.close();
    el('report').cancelReview?.();
    el('report').replaceChildren?.();
    el('tag-intro')?.replaceChildren?.();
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
  const showReport = () =>
    mountDocumentsFirstLook(
      host,
      draft,
      options => {
        if (
          page._destroyed ||
          page.workspaceId !== id ||
          page.documentsManager?.ticket !== draft.look_ticket
        )
          return;
        close(false);
        openDocumentsLibrary(page, returnControl(), options);
      },
      () => folderStaffingDraft(id),
      talk && {
        open: topic => teach(null, topic),
        refreshed: talk.refreshed,
        choices: talk.choices,
        drafts: talk.drafts
      }
    );
  if (host.open || !draft.first_look) showReport();
  action.classList?.toggle('btn-primary', !draft.first_look);
  action.classList?.toggle('btn-outline-secondary', Boolean(draft.first_look));
  const existing = draft.existing_report === true;
  const verify = draft.verify_folder;
  const tags = el('tag-intro');
  if (tags) {
    tags.hidden = !offersReportTags(draft);
    tags.replaceChildren?.();
  }
  const ticket = draft.look_ticket || '';
  const seenKey = `ori.documentsLook.seen.${scope}.${encodeURIComponent(ticket)}`;
  let seen = page.seenDocumentsReport === seenKey;
  try {
    seen ||= localStorage.getItem(seenKey) === '1';
  } catch {
    /* optional preference */
  }
  const interview = bindDocumentsInterview(
    el('interview'),
    el('organize'),
    draft,
    `${seenKey}.organize`,
    page,
    () => {
      close();
      page.commanderPresenter?.retick();
    }
  );
  const stopExposure =
    !seen &&
    saved === 'reported' &&
    watchDocumentsReport(
      host.ownerDocument,
      id,
      ticket,
      () => {
        if (!current()) return;
        seen = true;
        page.seenDocumentsReport = seenKey;
        try {
          localStorage.setItem(seenKey, '1');
        } catch {
          /* usable this visit */
        }
        page.commanderPresenter?.retick();
      },
      { mapReport: existing }
    );
  const closeDiscovery = bindProjectDiscovery(
    el('projects'),
    el('project-panel'),
    id,
    Boolean(draft.project_discovery)
  );
  const invite = 'Want me to look around Documents?';
  const savedAction = !saved
    ? ''
    : saved === 'looking'
      ? 'View progress'
      : saved === 'failed'
        ? 'Open saved ticket'
        : 'First-look report';
  const paint = offer => {
    el('look-copy').hidden = !offer;
    dismiss.hidden = !offer;
    heading.textContent = verify ? 'Verify the Documents folder' : invite;
    el('description').textContent = verify
      ? 'Confirm that the linked folder is your current Documents folder. Verification saves its identity; it does not list files, enable search, or start a look.'
      : draft.everyday_documents
        ? 'I’ll list up to 500 top-level names on this Mac. No files opened, no names sent to a model. No indexing or moves.'
        : 'I’ll check names and folder structure. If a model is configured, it may receive those names and metadata, not document contents. Nothing moves.';
    if (draft.look_failure) {
      status.textContent = draft.look_failure;
      action.textContent = 'Reload status';
      return;
    }
    if (draft.everyday_documents && saved === 'looking')
      status.textContent = draft.look_waiting
        ? 'Waiting to look. Your manager starts once the other looks end.'
        : 'Checking top-level names for a useful starting point. No files will be opened.';
    action.textContent = draft.first_look
      ? 'Setup options'
      : savedAction ||
        (offer
          ? verify
            ? 'Verify Documents folder'
            : 'Start first look'
          : 'Documents first look…');
  };
  action.disabled = false;
  paint(host.open && !saved && !el('look-copy').hidden);
  const open = (offer = false, fromOverview = false) => {
    if (!current()) return;
    paint(offer && !saved);
    restoreFocus = true;
    if (!host.open) {
      if (host.dataset) {
        host.dataset.fromGuide = '';
        host.dataset.fromChat = '';
        host.dataset.fromOverview = fromOverview ? '1' : '';
        host.dataset.fromMarker = host.ownerDocument.activeElement?.matches(
          '.ws-cmd-map-agent.is-command-node'
        )
          ? '1'
          : '';
      }
      if (draft.first_look) showReport();
      if (tags && !tags.hidden && tags.replaceChildren)
        tags.replaceChildren(tagIntroduction(id, draft.manager.name));
      host.showModal();
    }
    if (draft.first_look) el('report').querySelector('h2').focus();
    else action.focus();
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
    if (draft.look_failure) return location.reload();
    if (saved) return openOriginalReport();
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
              : {
                  link: draft.look_link,
                  agent: draft.manager.name,
                  brief: draft.brief,
                  ...(draft.everyday_documents && { local_only: true })
                }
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
  const review = trigger =>
    draft.first_look || draft.look_failure ? open() : openOriginalReport(trigger);
  const openOriginalReport = trigger => {
    if (!current()) return;
    const command = globalThis.workspaceCommand;
    if (saved === 'failed' && ticket && command) {
      close(false);
      command.openTicketsView(ticket);
      return;
    }
    const entry = folderAgentChat(id);
    if (!entry || !ticket || entry.raw?.ticket_id !== ticket || entry.raw?.state !== saved) {
      open();
      status.textContent = 'The saved look is loading. Try again in a moment.';
      return;
    }
    close(false);
    // Prefer the recorded message; without one the existing Details host
    // holds the full, live report. Neither route acknowledges its decisions.
    const ref = chatRefOf(entry.raw);
    if (ref && globalThis.PersonalAssistantPanel?.openFolderReport)
      void globalThis.PersonalAssistantPanel.openFolderReport(id, ref, trigger || returnControl());
    else {
      command?.setCommandViewMode('details', { focus: false });
      page.commanderPresenter?.review();
    }
  };
  const ownsReport = view =>
    Boolean(
      !existing &&
      ticket &&
      view?.workspaceID === id &&
      view.ticketID === ticket &&
      ['looking', 'reported', 'failed', 'kept'].includes(view.state)
    );
  return {
    name: draft.manager.name,
    needsVerification: Boolean(verify),
    libraryUnavailable: Boolean(draft.library_unavailable),
    updateReport(next) {
      if (current() && draft.first_look) draft.first_look = next;
    },
    open,
    // The owner can teach the manager at any time, even before a first look.
    teach: talk ? teach : null,
    watchQuestions: talk?.watch,
    // One route for a new invitation, a waiting look and a saved report.
    // Opening the invitation never submits the listing consent.
    openFirstLook: hasDocumentsReview(draft)
      ? (fromOverview = false) => open(!draft.first_look && Boolean(draft.look_link), fromOverview)
      : null,
    ownsReport,
    savedAction,
    review,
    ticket,
    dispose: () => stopExposure && stopExposure(),
    cue() {
      const organizing = seen && saved === 'reported' && interview?.inviting();
      // Never replace a folder hire's original report or its setup controls
      // with a guided "first look is ready" cue.
      if (existing && !organizing) return null;
      const line = organizing
        ? 'Tell me how you organize'
        : !saved
          ? !collapsed && invite
          : saved === 'reported' && !seen
            ? 'Your first look is ready · Review'
            : saved === 'looking'
              ? draft.look_waiting
                ? 'Waiting to look around Documents'
                : 'Looking around Documents…'
              : saved === 'failed'
                ? draft.look_failure || 'First look did not finish · Open saved ticket'
                : '';
      if (!line) return null;
      const activate = organizing
        ? () => {
            open();
            interview.open();
          }
        : saved
          ? () => review()
          : () => open(true);
      return {
        // A follow-up invitation must not displace an actionable report.
        kind: organizing ? 'invitation' : saved === 'looking' ? 'live' : 'report',
        line,
        agent: draft.manager.name,
        activate,
        signature: `documents|${scope}|${ticket}|${line}`,
        body(doc) {
          const b = doc.createElement('button');
          b.type = 'button';
          b.className = 'btn btn-sm btn-primary';
          b.textContent = organizing ? line : saved ? savedAction : 'About the first look';
          b.onclick = activate;
          return b;
        }
      };
    }
  };
}

// New Workspace gives its Manager a linked-folder report. Keep that report's
// own review actions and Commander cue instead of offering a second look.
function linkedDocumentsManager(page, draft, current) {
  return {
    name: draft.manager.name,
    linkedFolder: draft.documents_link,
    open() {
      if (current()) page.openLinkedReport(draft.documents_link);
    },
    ownsReport: () => false,
    cue: () => null,
    dispose() {}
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
  const anchor = page.workspace?.shared_data?.anchor_directory_reference_id;
  const linked = page.workspace?.shape === 'managed' && page.linkedLooks?.views();
  const names = anchor || linked?.length ? page.getWorkspaceAgentNames() : [];
  if (!names.length) {
    host.hidden = true;
    setManager(null);
    return;
  }
  const draft = await folderStaffingDraft(id);
  if (!current()) return;
  const managerOffer =
    guided &&
    draft?.workspace_id === id &&
    draft?.manager?.name &&
    (draft.documents_link
      ? linked &&
        linked.some(v => v.link === draft.documents_link && v.agent_name === draft.manager.name)
      : anchor);
  if (managerOffer) {
    host.hidden = true;
    setManager(
      draft.documents_link
        ? linkedDocumentsManager(page, draft, current)
        : renderDocumentsLook(guided, page, draft, current)
    );
    if (
      location.hash === '#documents-first-look' &&
      page.documentsManager.openFirstLook &&
      !page.openedDocumentsLook
    ) {
      page.openedDocumentsLook = true;
      page.documentsManager.openFirstLook();
    }
    if (
      location.hash === '#documents-library' &&
      !page.openedLibraryLink &&
      !draft.library_unavailable
    ) {
      page.openedLibraryLink = true;
      openDocumentsLibrary(page, document.querySelector('[data-cmd-library]'));
      page.library?.querySelector('[data-room="shelves"]')?.click();
    }
    return;
  }
  setManager(null);
  function setManager(next) {
    // An ordinary workspace has no Documents UI to retire or repaint.
    if (!next && !page.documentsManager) return;
    const replaced =
      page.documentsManager?.name !== next?.name ||
      page.documentsManager?.linkedFolder !== next?.linkedFolder;
    const changed =
      replaced ||
      page.documentsManager?.libraryUnavailable !== next?.libraryUnavailable ||
      page.documentsManager?.needsVerification !== next?.needsVerification ||
      Boolean(page.documentsManager?.teach) !== Boolean(next?.teach) ||
      Boolean(page.documentsManager?.openFirstLook) !== Boolean(next?.openFirstLook) ||
      page.documentsManager?.ticket !== next?.ticket ||
      page.documentsManager?.savedAction !== next?.savedAction;
    if (!next || replaced) page.library?.close();
    page.documentsManager?.dispose();
    page.documentsManager = next;
    if (!next && guided?.open) guided.close();
    if (changed) globalThis.workspaceCommand?.refreshWorkspaceView?.(id);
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
    : draft.look_link?.startsWith('everyday:')
      ? 'Allow the manager to list this folder and start a first-look ticket? A configured model may receive names, structure and metadata. No file contents, indexing or changes.' +
        (draft.desktop_link ? ' No thumbnails, rules or moves.' : '')
      : 'Open one ticket to review folder names and structure and suggest setup. File contents stay unread. Nothing is moved or installed.';
  host.querySelector('[data-look-picker]').hidden = Boolean(draft.look_state);
  action.textContent = draft.look_state
    ? draft.look_state === 'looking'
      ? 'View progress'
      : 'View report'
    : draft.look_link?.startsWith('everyday:')
      ? 'Allow and start first look'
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
