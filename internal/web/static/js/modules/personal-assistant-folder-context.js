// One local folder preview per personal conversation. No paths, observations or
// authority are recovered from browser storage. Only Send shares a reference.
import { showChatWorkspaceGuide } from './hq-workspace-guide.js';
import { folderSelectionFocus, folderTreeView } from './personal-assistant-folder-tree.js';
import { initFolderExplorer } from './personal-assistant-folder-explorer.js';
import { folderChooserView } from './personal-assistant-folder-chooser.js';
import { createFolderPathEntry } from './folder-path-entry.js';
import { collectCurrentWorkspaceContext } from './personal-assistant-workspace-context.js';
import {
  currentFolderDiscussion,
  folderDiscussionOptions,
  folderDiscussionText,
  folderPresentation,
  renderFolderSummary
} from './personal-assistant-folder-presentation.js';
import {
  declinedLine,
  proposalView,
  renderProposal,
  structureOption
} from './personal-assistant-proposal.js';
export { observationSummary, coverageSummary } from './personal-assistant-folder-presentation.js';

const removedNotice = 'Folder removed. Your draft is unchanged.';
const ENDPOINT = '/api/home-assistant/folder-context';
// Ask again: undoes one folder's No thanks by the key its decline carried.
const FORGET_ENDPOINT = '/api/personal-assistant/folder-digest/forget';
export const FOLDER_DISCLOSURE =
  'File contents have not been read. Send shares the recorded file/folder and project names, kinds, counts, project markers, last-changed dates, scan time and coverage with your configured model. Selecting a folder stays local.';

/** Pure state machine with injected I/O: stale picker/network results cannot
 * cross a conversation switch, removal or replacement. */
export function createFolderContextController({
  post,
  changed = () => {},
  reviewResumed = () => {},
  uuid,
  currentId,
  isBusy = () => false,
  isConsumed = () => false
}) {
  const state = {
    conversationId: currentId(),
    draftId: uuid(),
    revision: '',
    picked: null, // local review only: never included in request() or browser storage
    needsPick: false,
    observation: null,
    consentOpen: false,
    // The group Ori proposes for a folder that holds several projects, as the
    // attach response described it. A local preview only: after Send the
    // reply's own suggestion carries the proposal.
    structure: null,
    // The earlier No thanks on that folder, and why no card could be shown.
    declined: null,
    structureUnavailable: '',
    blocker: null,
    hireCandidate: '',
    hireUnavailable: '',
    focusIDs: [],
    accepted: null,
    offerId: '',
    authority: '',
    preview: false,
    pending: false,
    selecting: false,
    scanName: '',
    generation: 0,
    notice: ''
  };
  let recommendationGeneration = 0;
  let revealingBlocker = false;
  const target = () => ({
    ...(state.conversationId
      ? { conversation_id: state.conversationId }
      : { draft_id: state.draftId }),
    revision: state.revision
  });
  const notify = message => {
    state.notice = message;
    changed(state);
  };
  function reset(id = '', saved = {}) {
    state.generation++;
    Object.assign(state, {
      conversationId: id,
      draftId: uuid(),
      revision: saved.revision || '',
      picked: null,
      needsPick: false,
      observation: saved.observation || null,
      consentOpen: false,
      structure: null,
      declined: null,
      structureUnavailable: '',
      blocker: null,
      hireCandidate: '',
      hireUnavailable: '',
      focusIDs: [],
      accepted: saved.observation || null,
      offerId: saved.offer_id || '',
      authority: saved.authority || (saved.historical ? state.authority || 'historical' : ''),
      preview: false,
      pending: false,
      selecting: false,
      scanName: '',
      notice: ''
    });
    changed(state);
  }
  async function pick(kind, signal) {
    if (isBusy() || state.pending) {
      notify('Wait for the current request before choosing a folder.');
      return false;
    }
    if (signal?.aborted) return false;
    const generation = ++state.generation;
    const owner = state.conversationId;
    const replacing = Boolean(state.picked || state.needsPick);
    state.pending = true;
    state.consentOpen = false;
    state.needsPick = false;
    state.picked = null; // beginning a replacement invalidates the old Files review
    notify('Choosing a folder…');
    try {
      const review = await post(`${ENDPOINT}/attachment`, { ...target(), action: 'pick', kind });
      if (generation !== state.generation || owner !== currentId() || signal?.aborted) return false;
      if (!review?.id) {
        state.needsPick = replacing;
        notify(
          replacing
            ? 'Choose the folder again to attach it. Your draft is unchanged.'
            : 'No folder chosen.'
        );
        return false;
      }
      Object.assign(state, {
        picked: review,
        observation: null,
        preview: false,
        authority: '',
        structure: null,
        hireCandidate: '',
        hireUnavailable: '',
        blocker: null,
        focusIDs: []
      });
      notify('');
      return true;
    } catch (error) {
      if (generation === state.generation && owner === currentId() && !signal?.aborted)
        notify(error.message || 'Choose the folder again.');
      return false;
    } finally {
      if (generation === state.generation) {
        state.pending = false;
        if (signal?.aborted)
          notify(replacing ? 'Choose the folder again. Your draft is unchanged.' : '');
        else changed(state);
      }
    }
  }
  async function resumePick(picked) {
    const generation = state.generation;
    const valid = () =>
      picked &&
      state.picked === picked &&
      generation === state.generation &&
      state.conversationId === currentId() &&
      !isBusy();
    const message = 'Choose the folder again to check its current links. Your draft is unchanged.';
    if (!valid()) throw new Error(message);
    try {
      const review = await post(`${ENDPOINT}/attachment`, {
        ...target(),
        action: 'resume',
        id: picked.id
      });
      if (!valid() || review?.id !== picked.id) throw new Error(message);
      return review;
    } catch {
      if (valid()) {
        state.picked = null;
        state.needsPick = true;
        notify(message);
      }
      throw new Error(message);
    }
  }
  async function openLinkedWorkspace(match, navigate) {
    const picked = state.picked;
    if (!picked?.matches?.includes(match) || state.pending || isBusy()) return false;
    const generation = state.generation;
    state.pending = true;
    notify(`Checking the link to ${match.name}…`);
    try {
      const review = await resumePick(picked);
      if (
        state.generation !== generation ||
        state.picked !== picked ||
        state.conversationId !== currentId() ||
        isBusy()
      )
        return false;
      const verified = review.matches?.find(
        item => item.id === match.id && item.link === match.link
      );
      if (!verified?.slug) {
        state.picked = null;
        state.needsPick = true;
        notify('The workspace link changed. Choose the folder again.');
        return false;
      }
      navigate(verified.slug);
      notify('');
      return true;
    } catch {
      // resumePick reports a stale selection only to its original conversation.
      return false;
    } finally {
      if (generation === state.generation) {
        state.pending = false;
        changed(state);
      }
    }
  }
  function consent(open) {
    if (!state.picked || state.pending || isBusy()) return;
    state.consentOpen = open;
    changed(state);
  }
  async function inspect() {
    if (!state.picked || !state.consentOpen || state.pending || isBusy()) return false;
    const generation = ++state.generation;
    const picked = state.picked;
    const owner = state.conversationId;
    state.pending = true;
    state.consentOpen = false;
    notify('Looking at names and counts locally…');
    try {
      const observation = await post(`${ENDPOINT}/attachment`, {
        ...target(),
        action: 'inspect',
        id: picked.id
      });
      if (generation !== state.generation || owner !== currentId()) return false;
      if (!observation?.discussion_only || !observation.id)
        throw new Error('Choose the folder again before inspecting.');
      Object.assign(state, { observation, preview: true, authority: '', focusIDs: [] });
      notify('');
      return true;
    } catch (error) {
      if (generation === state.generation && owner === currentId()) {
        state.picked = null;
        state.needsPick = true;
        notify(error.message || 'Choose the folder again. Your draft is unchanged.');
      }
      return false;
    } finally {
      if (generation === state.generation) {
        state.pending = false;
        changed(state);
      }
    }
  }
  // selectionToken goes with mode 'selection': the receipt for a typed path
  // the folder-picker endpoint accepted. The path itself is never sent here.
  async function select(mode, chip = '', selectionToken = '') {
    if (isBusy()) {
      notify('Wait for the current reply before changing its folder.');
      return false;
    }
    const generation = ++state.generation;
    const owner = state.conversationId;
    state.pending = true;
    state.selecting = true;
    state.scanName = chip ? chip[0].toUpperCase() + chip.slice(1) : '';
    notify('Looking at folder metadata locally… No file contents are read.');
    try {
      const result = await post(`${ENDPOINT}/select`, {
        ...target(),
        mode,
        ...(chip ? { chip } : {}),
        ...(selectionToken ? { selection_token: selectionToken } : {})
      });
      if (generation !== state.generation || owner !== currentId()) return false;
      if (result.cancelled || !result.observation) {
        notify('Selection cancelled. Your draft and previous folder are unchanged.');
        return false;
      }
      if (
        result.resumed_review?.id &&
        result.folder_context?.offer_id === state.offerId &&
        result.resumed_review.id === state.offerId &&
        owner
      ) {
        reset(owner, result.folder_context);
        reviewResumed(result.resumed_review);
        notify('Your existing review is ready. This pick did not start setup.');
        return true;
      }
      state.picked = null;
      state.needsPick = false;
      state.observation = result.observation;
      state.structure = result.structure?.version === 1 ? result.structure : null;
      state.declined = state.structure ? folderDecline(result.declined) : null;
      state.structureUnavailable = String(result.structure_unavailable || '');
      state.blocker = result.blocker || null;
      // One project Ori can set up as a hire: its review opens on attach.
      state.hireCandidate = state.structure ? '' : String(result.hire_candidate || '');
      // Or why it cannot open now (another setup review waits), said in one line.
      state.hireUnavailable =
        state.structure || state.hireCandidate ? '' : String(result.hire_unavailable || '');
      state.focusIDs = [];
      if (typeof result.revision === 'string' && result.revision !== state.revision) {
        state.revision = result.revision;
        state.accepted = null; // server retired the previous binding/reviews
        state.offerId = '';
      }
      state.authority = '';
      state.preview = true;
      // The preview says "Local preview · not sent" itself.
      notify('');
      return true;
    } catch (error) {
      if (generation === state.generation && owner === currentId())
        notify(
          error.message ||
            'The folder could not be inspected. Try Add folder again; your draft is unchanged.'
        );
      return false;
    } finally {
      if (generation === state.generation) {
        state.pending = false;
        state.selecting = false;
        changed(state);
      }
    }
  }
  async function remove() {
    if (isBusy()) {
      notify('Wait for the current reply before removing its folder.');
      return false;
    }
    if (state.picked) {
      state.generation++;
      Object.assign(state, {
        picked: null,
        consentOpen: false,
        pending: false,
        observation: null,
        preview: false
      });
      notify(removedNotice);
      return true;
    }
    const generation = ++state.generation;
    const owner = state.conversationId;
    state.pending = true;
    try {
      // Detaching a purely local preview requires no write. If this conversation
      // has an accepted binding, detach it even when a replacement is previewed.
      if (state.accepted && owner) {
        const result = await post(`${ENDPOINT}/detach`, {
          conversation_id: owner,
          revision: state.revision
        });
        if (generation !== state.generation || owner !== currentId()) return false;
        state.revision = result.revision;
      }
      state.observation = null;
      state.structure = null;
      state.declined = null;
      state.structureUnavailable = '';
      state.blocker = null;
      state.hireCandidate = '';
      state.hireUnavailable = '';
      state.focusIDs = [];
      state.accepted = null;
      state.offerId = '';
      state.preview = false;
      state.authority = '';
      notify(
        'Folder removed from future context. Earlier discussion remains history; completed setup is unchanged.'
      );
      return true;
    } catch (error) {
      if (generation === state.generation && owner === currentId())
        notify(
          error.message ||
            'Could not remove the saved folder. Reopen the conversation and try again.'
        );
      return false;
    } finally {
      if (generation === state.generation) {
        state.pending = false;
        changed(state);
      }
    }
  }
  // askAgain undoes the attached folder's earlier No thanks. Only the key its
  // decline carried is sent; the folder is not looked at again, and its card
  // simply gets Set up back.
  async function askAgain() {
    if (!state.declined || state.pending) return false;
    const generation = state.generation;
    state.pending = true;
    changed(state);
    try {
      await post(FORGET_ENDPOINT, { folder_key: state.declined.folder_key });
      if (generation !== state.generation) return false;
      state.declined = null;
      return true;
    } catch (error) {
      if (generation === state.generation)
        notify(error.message || 'Could not ask about this folder again right now. Try again.');
      return false;
    } finally {
      if (generation === state.generation) {
        state.pending = false;
        changed(state);
      }
    }
  }
  function request() {
    if (
      !state.observation ||
      state.pending ||
      state.conversationId !== currentId() ||
      isConsumed(state)
    )
      return null;
    const focus = folderSelectionFocus(state.observation, state.focusIDs);
    if (!focus) return null;
    return {
      selection_id: state.observation.id,
      revision: state.revision,
      ...(state.conversationId ? {} : { draft_id: state.draftId }),
      ...(state.authority ? { historical: true } : {}),
      // All checked entries may resolve to whole-folder discussion. Never send
      // an invalid list or silently truncate the user's selected topics.
      ...(focus.topics.length ? { focus_ids: [...state.focusIDs] } : {})
    };
  }
  function setFocus(ids, binding) {
    if (
      !state.observation ||
      state.pending ||
      isConsumed(state) ||
      state.conversationId !== currentId() ||
      (binding &&
        (binding.observationId !== state.observation.id ||
          binding.generation !== state.generation ||
          binding.conversationId !== state.conversationId)) ||
      !folderSelectionFocus(state.observation, ids)
    )
      return false;
    state.focusIDs = [...ids];
    changed(state);
    return true;
  }
  function accepted(id, saved) {
    if (!saved) return;
    // Checks changed while the model replied apply only to the NEXT turn. Do
    // not replace them with the already-frozen sent turn's focus.
    const focusIDs =
      state.observation?.id === saved.observation?.id &&
      (!state.conversationId || state.conversationId === id)
        ? [...state.focusIDs]
        : [];
    reset(id, saved);
    state.focusIDs = focusIDs;
    changed(state);
  }
  // A turn without a folder can be the one that saves the conversation. The
  // next Add folder must then target that conversation, not the draft it was
  // before; otherwise its result is discarded as belonging to another thread.
  function adopt(id) {
    const next = String(id || '');
    if (!next || state.conversationId === next || state.observation || state.pending) return false;
    state.generation++;
    if (state.picked)
      state.notice =
        'Your message was saved. Choose the folder again to use it in this conversation.';
    Object.assign(state, {
      conversationId: next,
      revision: '',
      accepted: null,
      offerId: '',
      picked: null
    });
    changed(state);
    return true;
  }
  async function review(candidateId, close = false, offerId = state.offerId, placement = {}) {
    if (
      isBusy() ||
      state.pending ||
      (close
        ? !state.conversationId || !offerId
        : !state.observation ||
          (state.authority && !(state.conversationId && state.offerId && !state.preview)))
    )
      return null;
    const generation = ++state.generation;
    const owner = state.conversationId;
    state.pending = true;
    notify(
      close
        ? 'Closing this review…'
        : 'Preparing the existing setup review… Nothing is created or sent to a model.'
    );
    try {
      const result = await post(`${ENDPOINT}/review${close ? '/close' : ''}`, {
        ...target(),
        ...(close
          ? { offer_id: offerId }
          : {
              selection_id: state.observation.id,
              candidate_id: candidateId,
              ...(typeof window !== 'undefined'
                ? {
                    context: {
                      ...collectCurrentWorkspaceContext(),
                      // The workspace the user named for this suggestion. The host
                      // resolves it again; the page stays the location.
                      ...(placement.subject_workspace_id
                        ? { subject_workspace_id: String(placement.subject_workspace_id) }
                        : {})
                    }
                  }
                : {}),
              ...(placement.operation
                ? { operation: placement.operation, destination_id: placement.destination_id || '' }
                : {}),
              ...(placement.recheck === true ? { recheck: true } : {}),
              // What the user changed in Adjust on a proposed group.
              ...(placement.structure ? { structure: placement.structure } : {})
            })
      });
      if (generation !== state.generation || currentId() !== owner) return null;
      return result;
    } catch (error) {
      if (generation === state.generation)
        notify(
          error.message ||
            'The review could not be saved. Reopen this conversation before retrying.'
        );
      return null;
    } finally {
      if (generation === state.generation) {
        state.pending = false;
        changed(state);
      }
    }
  }
  const snapshot = () => ({ ...state, focusIDs: [...state.focusIDs] });
  async function refreshRecommendation() {
    if (!state.observation || state.pending || isBusy()) return false;
    const generation = state.generation;
    const observationId = state.observation.id;
    const owner = state.conversationId;
    const ticket = ++recommendationGeneration;
    try {
      const result = await post(`${ENDPOINT}/recommendation`, {
        ...target(),
        selection_id: observationId
      });
      if (
        ticket !== recommendationGeneration ||
        generation !== state.generation ||
        owner !== currentId() ||
        state.observation?.id !== observationId
      )
        return false;
      if (result.observation_id !== observationId) return false;
      state.structure = result.structure || null;
      state.declined = folderDecline(result.declined);
      state.blocker = result.blocker || null;
      state.structureUnavailable = String(result.structure_unavailable || '');
      state.hireCandidate = state.structure ? '' : String(result.hire_candidate || '');
      state.hireUnavailable =
        state.structure || state.hireCandidate ? '' : String(result.hire_unavailable || '');
      state.authority = '';
      notify('');
      return true;
    } catch (_) {
      if (
        ticket === recommendationGeneration &&
        generation === state.generation &&
        owner === currentId()
      ) {
        state.authority = 'expired';
        notify(
          'This selection could not be revalidated. Your draft is kept; pick the folder again to review setup.'
        );
      }
      return false;
    }
  }
  async function recheckBlocker(expected) {
    if (!folderBlockerView(expected)?.open || state.authority) return false;
    if (!(await refreshRecommendation())) return false;
    return ['kind', 'offer_id', 'conversation_id'].every(
      key => (expected[key] || '') === (state.blocker?.[key] || '')
    );
  }
  // Home stays in this conversation; it needs no return slot. Guard both its
  // recheck and exact-card read against duplicate clicks and source changes.
  async function revealBlocker(expected, reveal) {
    if (revealingBlocker || expected?.kind !== 'home') return false;
    revealingBlocker = true;
    const generation = state.generation;
    const owner = state.conversationId;
    const valid = () => generation === state.generation && owner === currentId() && !state.pending;
    try {
      if (!(await recheckBlocker(expected)) || !valid()) return false;
      return Boolean(await reveal(valid));
    } finally {
      revealingBlocker = false;
    }
  }
  async function restore(saved) {
    if (!saved || saved.conversationId !== currentId()) return false;
    const generation = state.generation + 1;
    Object.assign(state, saved, {
      generation,
      pending: false,
      selecting: false,
      authority: 'revalidating'
    });
    changed(state);
    if (state.picked || state.observation?.discussion_only) {
      state.authority = saved.authority;
      changed(state);
      return true;
    }
    return refreshRecommendation();
  }
  return {
    state,
    pick,
    resumePick,
    openLinkedWorkspace,
    consent,
    inspect,
    select,
    remove,
    reset,
    request,
    setFocus,
    accepted,
    adopt,
    review,
    notify,
    askAgain,
    snapshot,
    restore,
    recheckBlocker,
    revealBlocker,
    refreshRecommendation
  };
}

// folderContextChoices is what the Add folder sheet shows for the server's
// choices: one button per approved choice, then the sentence that explains a
// missing dialog. Pure, so the sheet's wording is testable without a page.
export function folderContextChoices(payload) {
  const view = folderChooserView(payload);
  const choices = view.chips.map(chip => ({ label: chip.label, mode: 'chip', chip: chip.id }));
  if (view.pickerVisible) choices.push({ label: view.pickerLabel, mode: 'picker' });
  return { choices, note: view.note };
}

async function jsonRequest(url, body) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      data.message || 'The folder controls are unavailable. Your draft is unchanged.'
    );
  return data;
}

let controller;
let explorer;
let elements;
let chooserGeneration = 0;
let lastEventKey;
let discussionBinding = null;
let discussionTrigger = null;
let discussionChoiceBinding = null;

function closeDiscussionChooser({ restoreFocus = true } = {}) {
  if (elements?.discussionChooser) elements.discussionChooser.hidden = true;
  discussionTrigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus && discussionTrigger?.isConnected) discussionTrigger.focus();
  discussionTrigger = null;
  discussionChoiceBinding = null;
}

function discussionRow(value) {
  if (
    consumedSetup(controller?.state) ||
    !currentFolderDiscussion(
      controller?.state,
      value,
      window.PersonalAssistantConversation?.currentId?.()
    ) ||
    window.PersonalAssistantConversation?.isLoading?.() ||
    window.OriAskRouting?.getState?.().busy ||
    window.PersonalAssistantPanel?._state?.view?.available === false
  )
    return null;
  return (
    Array.from(document.querySelectorAll('#homeAssistantConversation [data-message-id]')).find(
      row =>
        row.dataset.messageId === value.messageId &&
        row.dataset.conversationId === value.conversationId &&
        row.dataset.messageRole === 'assistant'
    ) || null
  );
}

function discussionDraft(value, projectId = '') {
  if (!discussionRow(value)) return false;
  const text = folderDiscussionText(controller.state.observation, projectId, {
    historical: Boolean(controller.state.authority) || value.restored === true
  });
  const accepted = Boolean(text && window.PersonalAssistantPanel?.suggestReply?.(text));
  // Legacy draft shortcuts must not conflict with a different checkbox focus.
  // A rejected suggestion preserves both the exact text AND the next focus.
  if (accepted) controller.setFocus([]);
  return accepted;
}

// discussionChips are the controls under a folder reply. A folder Ori proposed
// a group for gets the proposal's own controls, and choosing one folder moves
// into Adjust; any other folder keeps the two discussion shortcuts.
export function discussionChips({
  structure = false,
  historical = false,
  children = 0,
  markers = false
}) {
  if (structure && !historical)
    return [
      { id: 'setup', label: 'Set up' },
      { id: 'adjust', label: 'Adjust…' },
      { id: 'discuss', label: 'Just discuss' }
    ];
  const chips = [
    {
      id: 'whole',
      label: historical
        ? 'Discuss saved observations'
        : children > 1
          ? 'Discuss the collection'
          : 'Discuss this folder'
    }
  ];
  if (children)
    chips.push({ id: 'choose', label: markers ? 'Choose a project…' : 'Choose a folder…' });
  return chips;
}

// folderDecline is the host's record of an earlier No thanks on a folder, or
// null. Only its closed fields are kept: the folder's key (never a path), its
// name and when.
export function folderDecline(value) {
  const key = String(value?.folder_key || '');
  const at = new Date(String(value?.at || ''));
  if (
    !/^[0-9a-f]{64}$/.test(key) ||
    !String(value?.name || '').trim() ||
    Number.isNaN(at.getTime())
  )
    return null;
  return { folder_key: key, name: String(value.name).trim(), at: value.at };
}

// Why no card could be shown for an attached collection, in one line.
const STRUCTURE_UNAVAILABLE = {
  review_pending:
    'Another setup review is open. Finish or close it to see the proposal for this folder.',
  setup_unavailable: 'Setting up workspaces is not available here.'
};

// Why the hire card for an attached project could not open, in one line.
const HIRE_UNAVAILABLE = {
  review_pending: 'Another setup review is open. Finish or close it to set up this folder.'
};

// Only the server's known owner projection becomes a named notice. Names stay
// text, never markup or selectors; unknown contracts keep the legacy line.
export function folderBlockerView(blocker) {
  if (
    !blocker ||
    !['conversation', 'arranged', 'home', 'build', 'unavailable'].includes(blocker.kind) ||
    !blocker.subject ||
    !blocker.message ||
    !['pending', 'awaiting_outcome'].includes(blocker.status)
  )
    return null;
  const status = blocker.status === 'pending' ? 'Waiting for review' : 'Setup unfinished';
  return {
    line: `${blocker.subject} · ${status}. ${blocker.message}`,
    open: Boolean(
      blocker.offer_id &&
      (blocker.kind === 'home' ||
        (['conversation', 'arranged'].includes(blocker.kind) && blocker.conversation_id))
    ),
    label: `Open ${blocker.subject} review`
  };
}

// structureCardView is the whole decision for the card shown as soon as a
// collection is attached, before Send: the proposal and its three controls, the
// one line that says why there is none, or nothing. parkedId is the folder the
// user said Not now to in this conversation.
export function structureCardView(state, parkedId = '') {
  const live = Boolean(state?.preview && !state.authority && state.observation);
  const id = String(state?.observation?.id || '');
  if (!live) return { kind: 'none', key: '' };
  if (state.structure) {
    if (parkedId && parkedId === id) return { kind: 'none', key: '' };
    const declined = Boolean(state.declined);
    const recommendation = state.structure.recommendation;
    const library = recommendation?.operation === 'library';
    const blocked = state.structureUnavailable === 'review_pending';
    return {
      kind: 'proposal',
      key: `${id}:${declined ? 'declined' : 'open'}:${JSON.stringify(recommendation || null)}:${JSON.stringify(state.blocker || null)}:${state.structureUnavailable || ''}`,
      actions: [
        // An earlier No thanks stands where Set up would, until Ask again.
        declined
          ? {
              id: 'ask',
              label: declinedLine(state.declined, state.structure.folder),
              style: 'btn btn-sm btn-outline-secondary personal-assistant-structure__declined',
              disabled: Boolean(state.pending)
            }
          : {
              id: 'setup',
              label: library ? 'Review library setup' : 'Review group setup',
              style: 'btn btn-sm btn-primary',
              disabled: Boolean(
                state.pending ||
                blocked ||
                (library &&
                  (recommendation.destination?.state === 'unknown' ||
                    ['unavailable', 'destination_incompatible', 'destination_ambiguous'].includes(
                      recommendation.destination?.readiness
                    )))
              )
            },
        {
          id: 'adjust',
          label: library ? 'Choose another setup…' : 'Adjust…',
          style: 'btn btn-sm btn-outline-secondary',
          disabled: Boolean(state.pending || blocked)
        },
        { id: 'later', label: 'Not now', style: 'btn btn-sm btn-link', disabled: false }
      ]
    };
  }
  const line =
    STRUCTURE_UNAVAILABLE[state.structureUnavailable] ||
    HIRE_UNAVAILABLE[state.hireUnavailable] ||
    '';
  const blocker = folderBlockerView(state.blocker);
  return line
    ? {
        kind: 'unavailable',
        key: `${id}:unavailable${blocker ? `:${JSON.stringify(state.blocker)}` : ''}`,
        line
      }
    : { kind: 'none', key: '' };
}

// The folder the user said Not now to: its card stays away for this
// conversation, and nothing is written.
let parkedStructure = '';

// emptySendView is what an empty Send means with a folder attached: a folder
// Ori recommended setup for is asked to explain that recommendation.
// The placeholder says it before Send.
export function emptySendView(folder, collection, completed = false) {
  if (!folder) return null;
  if (completed) return { placeholder: 'What would you like to do next?', text: '' };
  return collection
    ? {
        placeholder: `Explain setup for ${folder}`,
        text: 'Explain the setup recommendation for this folder'
      }
    : { placeholder: 'Explore this folder', text: 'Explore this folder' };
}

// Canonical observations remain review/history provenance. A used setup
// attachment is no longer an attachment to the next conversational turn.
export function folderComposerState(state, completed = false) {
  return completed
    ? { ...state, observation: null, focusIDs: [], structure: null, authority: '', preview: false }
    : state;
}
function consumedSetup(state = controller?.state) {
  return window.PersonalAssistantFolderSetup?.consumed?.(state) === true;
}
function composerState() {
  return folderComposerState(controller?.state, consumedSetup());
}

function currentEmptySend() {
  const state = controller?.state;
  if (!state?.observation) return null;
  const collection =
    Boolean(state.preview && state.structure) ||
    Boolean(window.PersonalAssistantFolderSetup?.structure?.());
  return emptySendView(state.observation.folder, collection, consumedSetup(state));
}

// The reply whose proposal the user chose to just discuss: its chips go, and
// nothing is written.
let discussedMessage = '';

// The proposal card shown as soon as a collection is attached, before Send.
// It is drawn from the attach response alone; pressing a control is what
// starts a request, and Not now starts none.
function renderStructure(state) {
  const host = elements?.structure;
  if (!host) return;
  const view = structureCardView(state, parkedStructure);
  const key = `${view.key}:${state.generation}`;
  if (host.dataset.structureKey === key) {
    for (const action of view.actions || []) {
      const button = host.querySelector(`[data-structure-action="${action.id}"]`);
      if (button) button.disabled = action.disabled;
    }
    return;
  }
  host.dataset.structureKey = key;
  host.replaceChildren();
  host.hidden = view.kind === 'none';
  if (view.kind === 'unavailable') {
    if (!folderBlockerView(state.blocker))
      host.append(node('p', view.line, 'personal-assistant-structure__unavailable'));
    else renderBlockerNotice(host, state, view.line);
    return;
  }
  if (view.kind !== 'proposal') return;
  host.append(
    renderProposal(
      proposalView(structureOption(state.structure)),
      document,
      window.OriWorkspaceBuildingArt
    )
  );
  if (state.blocker || state.structureUnavailable === 'review_pending')
    renderBlockerNotice(
      host,
      state,
      'Another setup review is open. Finish or close it before reviewing this collection.'
    );
  const actions = node('div', '', 'personal-assistant-structure__actions');
  const runs = {
    setup: button => window.PersonalAssistantFolderSetup?.reviewStructure?.(button),
    ask: async () => {
      if (await controller.askAgain())
        host.querySelector('[data-structure-action="setup"]')?.focus();
    },
    adjust: button =>
      window.PersonalAssistantFolderSetup?.adjustStructure?.(button, controller.state.structure),
    later: () => {
      parkedStructure = String(controller.state.observation?.id || '');
      renderStructure(controller.state);
      document.getElementById('personalAssistantInput')?.focus();
    }
  };
  for (const action of view.actions) {
    const button = node('button', action.label, action.style);
    button.type = 'button';
    button.dataset.structureAction = action.id;
    button.disabled = action.disabled;
    button.addEventListener('click', () => runs[action.id](button));
    actions.append(button);
  }
  host.append(actions);
  // A new proposal is read from its question down, also in a short drawer: the
  // transcript scrolls to it and stops following the bottom.
  if (typeof requestAnimationFrame === 'function')
    requestAnimationFrame(() => window.PersonalAssistantTranscript?.revealControl?.(host, true));
}

// Shared by a collection proposal and a single-project hire that cannot open.
function renderBlockerNotice(host, state, fallback) {
  const blocker = { ...state.blocker };
  const view = folderBlockerView(blocker);
  const generation = state.generation;
  const notice = node('div', '', 'personal-assistant-blocker');
  const status = node('p', view?.line || fallback, 'personal-assistant-proposal__note');
  status.setAttribute('role', 'status');
  notice.append(status);
  const actions = node('div', '', 'personal-assistant-structure__actions');
  if (
    view?.open &&
    (blocker.kind !== 'home' ||
      typeof window.PersonalAssistantToday?.revealFolderReview === 'function')
  ) {
    const open = node('button', view.label, 'btn btn-sm btn-outline-secondary');
    open.type = 'button';
    open.dataset.structureAction = 'blocker';
    open.addEventListener('click', () => {
      if (generation !== controller.state.generation) return;
      if (blocker.kind === 'home') {
        void controller.revealBlocker(blocker, valid =>
          window.PersonalAssistantToday?.revealFolderReview?.(blocker.offer_id, valid)
        );
      } else {
        void window.PersonalAssistantConversation?.visitFolderReview?.(blocker.conversation_id, {
          offerId: blocker.offer_id,
          recheck: () => controller.recheckBlocker(blocker)
        });
      }
    });
    actions.append(open);
  }
  const refresh = node('button', 'Refresh recommendation', 'btn btn-sm btn-link');
  refresh.type = 'button';
  refresh.addEventListener('click', () => void controller.refreshRecommendation());
  actions.append(refresh);
  notice.append(actions);
  host.append(notice);
}

function renderDiscussion() {
  const existing = document.querySelector('[data-folder-discussion]');
  // A cancelled selection may restore the same canonical snapshot. Recapture
  // its new generation, rebuilding the strip; old captured callbacks still fail.
  if (
    discussionBinding &&
    currentFolderDiscussion(
      controller?.state,
      { ...discussionBinding, generation: controller?.state.generation },
      window.PersonalAssistantConversation?.currentId?.()
    )
  ) {
    discussionBinding = { ...discussionBinding, generation: controller.state.generation };
  }
  const row = discussionRow(discussionBinding);
  if (!row || discussedMessage === discussionBinding?.messageId) {
    existing?.remove();
    closeDiscussionChooser({ restoreFocus: false });
    return;
  }
  // The reply's own suggestion says whether Ori proposed a group for this folder.
  const proposed = Boolean(window.PersonalAssistantFolderSetup?.structure?.());
  if (
    existing?.parentElement === row.firstElementChild &&
    existing.dataset.folderGeneration === String(discussionBinding.generation) &&
    existing.dataset.folderStructure === String(proposed)
  )
    return;
  existing?.remove();
  const value = { ...discussionBinding };
  const strip = node('div', '', 'personal-assistant-folder-discussion');
  strip.dataset.folderDiscussion = value.messageId;
  strip.dataset.folderGeneration = String(value.generation);
  strip.dataset.folderStructure = String(proposed);
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', 'Folder conversation choices');
  const children = folderDiscussionOptions(controller.state.observation);
  const historical = Boolean(controller.state.authority) || value.restored === true;
  if (proposed && !historical) {
    // A proposed group: its own controls. Each one checks again, when pressed,
    // that this reply's proposal is still the current one.
    const runs = {
      setup: button => window.PersonalAssistantFolderSetup?.reviewStructure?.(button),
      adjust: button => window.PersonalAssistantFolderSetup?.adjustStructure?.(button),
      // Parks the proposal for this conversation: no decline is written, and
      // Set up stays one Add folder away.
      discuss: () => {
        discussedMessage = value.messageId;
        window.PersonalAssistantFolderSetup?.parkSuggestion?.();
        renderDiscussion();
        document.getElementById('personalAssistantInput')?.focus();
      }
    };
    for (const chip of discussionChips({ structure: true })) {
      const button = node('button', chip.label, 'personal-assistant-conversation__button');
      button.type = 'button';
      button.dataset.structureChip = chip.id;
      button.addEventListener('click', () => {
        if (discussionRow(value)) runs[chip.id](button);
      });
      strip.append(button);
    }
    const bubble = row.firstElementChild;
    bubble?.insertBefore(
      strip,
      bubble.querySelector(
        '.personal-assistant-message__setup, .personal-assistant-message__actions'
      )
    );
    return;
  }
  const whole = node(
    'button',
    historical
      ? 'Discuss saved observations'
      : children.length > 1
        ? 'Discuss the collection'
        : 'Discuss this folder',
    'personal-assistant-conversation__button'
  );
  whole.type = 'button';
  whole.addEventListener('click', () => discussionDraft(value));
  strip.append(whole);
  if (children.length) {
    const choose = node(
      'button',
      children.some(
        child =>
          controller.state.observation.projects.find(project => project.id === child.id)?.marker
      )
        ? 'Choose a project…'
        : 'Choose a folder…',
      'personal-assistant-conversation__button'
    );
    choose.type = 'button';
    choose.setAttribute('aria-controls', 'personalAssistantFolderDiscussionChooser');
    choose.setAttribute('aria-expanded', 'false');
    choose.addEventListener('click', () => {
      if (!discussionRow(value)) return;
      discussionTrigger = choose;
      discussionChoiceBinding = value;
      elements.discussionCandidate.replaceChildren(new Option('Choose an observed folder…', ''));
      for (const candidate of folderDiscussionOptions(controller.state.observation)) {
        const option = new Option(
          candidate.label + (candidate.ambiguous ? ' (indistinguishable name)' : ''),
          candidate.id
        );
        option.disabled = candidate.ambiguous;
        elements.discussionCandidate.add(option);
      }
      choose.setAttribute('aria-expanded', 'true');
      elements.discussionChooser.hidden = false;
      elements.discussionCandidate.focus();
    });
    strip.append(choose);
  }
  const bubble = row.firstElementChild;
  bubble?.insertBefore(
    strip,
    bubble.querySelector('.personal-assistant-message__setup, .personal-assistant-message__actions')
  );
}

function bindDiscussion(value) {
  discussionBinding = value ? { ...value, generation: controller?.state.generation } : null;
  closeDiscussionChooser({ restoreFocus: false });
  renderDiscussion();
}

function updateSendHint() {
  if (!elements?.hint) return;
  elements.hint.hidden =
    !composerState()?.observation ||
    Boolean(document.getElementById('personalAssistantInput')?.value.trim());
}
const node = (tag, text, className = '') => {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
};

// Rebuild only when the selection changes so a status update keeps keyboard focus.
let renderedMatches = null;
function renderWorkspaceMatches(picked, pending) {
  const host = elements.matches;
  if (renderedMatches !== picked) {
    renderedMatches = picked;
    host.replaceChildren();
    const matches = [...new Map((picked?.matches || []).map(m => [m.id, m])).values()];
    if (matches.length) {
      host.append(
        node(
          'p',
          matches.length === 1
            ? `${picked.label} is linked to ${matches[0].name}.`
            : `${picked.label} is linked to several workspaces. Choose one to open.`
        )
      );
      const actions = node('div', '', 'personal-assistant-folder-context__links');
      host.append(actions);
      for (const match of matches) {
        const duplicateName = matches.some(
          other => other.id !== match.id && other.name === match.name
        );
        const label = duplicateName ? `${match.name} (${match.slug})` : match.name;
        const open = node('button', `Open ${label}`, 'personal-assistant-conversation__button');
        open.type = 'button';
        open.addEventListener('click', () =>
          controller.openLinkedWorkspace(match, slug => {
            if (!document.getElementById('personalAssistantPanel').hidden)
              window.location.assign(`/workspaces/${encodeURIComponent(slug)}`);
          })
        );
        actions.append(open);
      }
    }
  }
  host.hidden = !picked?.matches?.length;
  for (const button of host.querySelectorAll('button')) button.disabled = pending;
}

function renderAttachment(state) {
  if (!elements) return;
  const view = folderComposerState(state, consumedSetup(state));
  const attached = Boolean(view?.observation || state?.picked);
  if (elements.picked) {
    elements.repick.hidden = !state.needsPick;
    renderWorkspaceMatches(state.consentOpen ? null : state.picked, state.pending);
    elements.picked.hidden = !state.picked || Boolean(state.observation);
    elements.workspace.hidden =
      !state.picked || state.consentOpen || Boolean(state.picked.matches?.length);
    elements.consent.hidden = !state.consentOpen;
    elements.look.hidden = state.consentOpen;
    elements.look.disabled = state.pending;
    elements.question.textContent = state.picked
      ? `What would you like to do with ${state.picked.label}?`
      : '';
  }
  const active = document.activeElement;
  const needsFocus =
    consumedSetup(state) &&
    (elements.active.contains(active) ||
      document.getElementById('personalAssistantFolderExplorer')?.contains(active) ||
      active?.closest?.(
        '[data-folder-discussion], #personalAssistantFolderDiscussionChooser, #personalAssistantReviewFolderSetup'
      ));
  elements.active.hidden = !attached;
  elements.add.classList.toggle('personal-assistant-panel__chip--icon', attached);
  elements.add.setAttribute('aria-label', attached ? 'Replace folder' : 'Add folder');
  elements.add.title = attached ? 'Replace folder' : '';
  elements.name.textContent = state?.picked?.label || view?.observation?.folder || '';
  elements.remove.disabled = Boolean(state?.pending && !state.picked);
  elements.preview.hidden = !attached || !view.preview;
  elements.history.hidden = !attached || !view.authority;
  elements.history.textContent =
    attached && view.authority
      ? `Discussing saved observations only (${view.authority}). Pick again for fresh inspection. File contents have not been read.`
      : '';
  if (needsFocus) document.getElementById('personalAssistantInput')?.focus({ preventScroll: true });
}

function refreshCompletion() {
  renderAttachment(controller?.state);
  updateSendHint();
  window.PersonalAssistantPanel?.setComposerPlaceholder?.(currentEmptySend()?.placeholder || '');
  renderDiscussion();
  explorer?.refresh();
  window.PersonalAssistantArrangement?.contextChanged?.();
}

function render(state) {
  if (!elements) return;
  renderAttachment(state);
  if (state.observation) renderFolderSummary(elements.summary, state.observation, { local: true });
  for (const row of document.querySelectorAll('[data-folder-observation-id]')) {
    const status = row.querySelector('.personal-assistant-folder-context__status');
    if (status)
      status.textContent = folderPresentation(
        { coverage: { partial: row.dataset.folderPartial === 'true' } },
        {
          historical:
            row.dataset.folderHistorical === 'true' ||
            Boolean(state.authority) ||
            state.observation?.id !== row.dataset.folderObservationId
        }
      ).status;
  }
  elements.status.textContent = state.notice;
  renderStructure(state);
  updateSendHint();
  window.PersonalAssistantPanel?.setComposerPlaceholder?.(currentEmptySend()?.placeholder || '');
  window.PersonalAssistantPanel?.setFolderBusy?.(state.pending, 'context');
  window.PersonalAssistantConversation?.refresh?.();
  window.PersonalAssistantFolder?.contextProgress?.(state);
  window.PersonalAssistantFolderSetup?.contextChanged?.(state);
  window.PersonalAssistantArrangement?.contextChanged?.();
  renderDiscussion();
  explorer?.refresh();
}

function closeChooser({ restoreFocus = true } = {}) {
  chooserGeneration++;
  if (!elements) return;
  elements.chooser.hidden = true;
  elements.add.setAttribute('aria-expanded', 'false');
  if (restoreFocus) elements.add.focus();
}

async function open() {
  if (!elements || !controller || controller.state.pending) return;
  if (window.OriAskRouting?.getState?.().busy) {
    controller.notify('Wait for the current reply before adding a folder.');
    return;
  }
  const generation = ++chooserGeneration;
  elements.chooser.hidden = false;
  elements.add.setAttribute('aria-expanded', 'true');
  elements.choices.replaceChildren(node('p', 'Loading approved folder choices…'));
  // Escape belongs to the chooser even before its asynchronous choices arrive.
  document.getElementById('personalAssistantFolderChooserCancel')?.focus();
  try {
    const { choices, note } = folderContextChoices(await jsonRequest(`${ENDPOINT}/choices`));
    if (generation !== chooserGeneration) return;
    elements.choices.replaceChildren();
    const choose = async (mode, chip, selectionToken) => {
      closeChooser();
      const selectedGeneration = chooserGeneration;
      const selected = await controller.select(mode, chip, selectionToken);
      // One project Ori can set up as a hire is answered by its hire card: its
      // review opens in the conversation, as Review setup would. A folder Ori
      // proposed a group for, or whose hire waits on another open review,
      // stays on the chat side, where that card or line is shown; any other
      // folder opens its tree (Tree + Chat).
      const hire = selected ? controller.state.hireCandidate : '';
      const reviewed = Boolean(
        hire && window.PersonalAssistantFolderSetup?.reviewCandidate?.(hire)
      );
      if (
        selected &&
        !reviewed &&
        !controller.state.offerId &&
        !controller.state.structure &&
        !controller.state.hireUnavailable &&
        folderTreeView(controller.state.observation)
      )
        explorer?.explore({ automatic: true });
      // Disabling Add during selection can move focus to body. Restore it
      // only if the user has not moved elsewhere or left this conversation.
      if (selectedGeneration === chooserGeneration && document.activeElement === document.body)
        elements.add.focus();
    };
    for (const choice of choices) {
      const button = node('button', choice.label, 'personal-assistant-panel__chip');
      button.type = 'button';
      button.addEventListener('click', () => choose(choice.mode, choice.chip));
      elements.choices.append(button);
    }
    if (note) elements.choices.append(node('p', note));
    // Any other folder: a typed path, checked by the folder-picker endpoint.
    const entry = createFolderPathEntry({
      onSelect: selection => choose('selection', '', selection.selectionToken)
    });
    elements.choices.append(entry.element);
    (elements.choices.querySelector('.personal-assistant-panel__chip') || entry.input).focus();
  } catch (error) {
    if (generation === chooserGeneration)
      elements.choices.replaceChildren(node('p', error.message));
  }
}

function reset(id = '', saved = {}) {
  closeChooser({ restoreFocus: false });
  lastEventKey = undefined;
  bindDiscussion(null);
  controller?.reset(id, saved);
}

// Only the server's typed event channel reaches here. Ordinary model prose
// never becomes a card or an executable setup control.
function renderEvent(id, event, beforeRow, { historical = false } = {}) {
  if (!id || !event) return null;
  const observation = event.observation;
  const key = `${observation?.id || 'removed'}:${event.offer_id || ''}`;
  const rendered = Array.from(document.querySelectorAll('[data-folder-context-key]'));
  if (
    (observation || lastEventKey === key) &&
    rendered.some(row => row.dataset.folderContextKey === key)
  ) {
    lastEventKey = key;
    return null;
  }
  const alreadyObserved =
    observation && rendered.some(row => row.dataset.folderObservationId === observation.id);
  lastEventKey = key;
  const row = node('section', '', 'personal-assistant-folder-context');
  row.dataset.folderEventId = id;
  row.dataset.folderContextKey = key;
  row.dataset.messageRole = 'folder_context';
  row.setAttribute(
    'aria-label',
    observation ? 'Saved folder observations' : 'Folder context removed'
  );
  if (alreadyObserved) {
    row.append(
      node(
        'p',
        `${observation.folder} · workspace setup review`,
        'personal-assistant-folder-context__eyebrow'
      )
    );
  } else if (observation) {
    row.dataset.folderObservationId = observation.id;
    row.dataset.folderHistorical = String(historical);
    row.dataset.folderPartial = String(observation.coverage?.partial === true);
    renderFolderSummary(row, observation, { historical });
  } else {
    row.append(
      node(
        'p',
        'Folder context removed. Earlier discussion remains history; completed setup is unchanged.'
      )
    );
  }
  if (event.offer_id) {
    const slot = node('div', 'Loading saved setup review…');
    slot.dataset.folderReviewId = event.offer_id;
    row.append(slot);
  }
  return window.OriAskRouting?.appendContextEvent?.(row, beforeRow) || null;
}

function init() {
  const add = document.getElementById('personalAssistantFolderChip');
  if (!add || controller) return;
  elements = {
    add,
    picked: document.getElementById('personalAssistantPickedFolder'),
    workspace: document.getElementById('personalAssistantFolderHandoff'),
    matches: document.getElementById('personalAssistantFolderMatches'),
    repick: document.getElementById('personalAssistantRepickFolder'),
    question: document.getElementById('personalAssistantPickedQuestion'),
    consent: document.getElementById('personalAssistantInspectConsent'),
    look: document.getElementById('personalAssistantLookAtNames'),
    chooser: document.getElementById('personalAssistantContextChooser'),
    choices: document.getElementById('personalAssistantFolderChoices'),
    active: document.getElementById('personalAssistantActiveFolder'),
    name: document.getElementById('personalAssistantActiveFolderName'),
    remove: document.getElementById('personalAssistantRemoveFolder'),
    preview: document.getElementById('personalAssistantFolderPreview'),
    summary: document.getElementById('personalAssistantFolderSummary'),
    structure: document.getElementById('personalAssistantFolderStructure'),
    history: document.getElementById('personalAssistantFolderHistorical'),
    status: document.getElementById('personalAssistantContextStatus'),
    hint: document.getElementById('personalAssistantFolderSendHint'),
    discussionChooser: document.getElementById('personalAssistantFolderDiscussionChooser'),
    discussionCandidate: document.getElementById('personalAssistantFolderDiscussionCandidate')
  };
  controller = createFolderContextController({
    post: jsonRequest,
    changed: render,
    reviewResumed: offer => window.PersonalAssistantFolderSetup?.resumeReview?.(offer),
    uuid: () => crypto.randomUUID(),
    currentId: () => window.PersonalAssistantConversation?.currentId?.() || '',
    isConsumed: state => consumedSetup(state),
    isBusy: () =>
      window.OriAskRouting?.getState?.().busy === true ||
      window.PersonalAssistantConversation?.isLoading?.() === true
  });
  explorer = initFolderExplorer({
    current: composerState,
    setFocus: (ids, binding) =>
      !window.PersonalAssistantConversation?.isLoading?.() && controller.setFocus(ids, binding),
    notify: message => controller.notify(message),
    layoutChanged: () => window.PersonalAssistantFolderSetup?.refreshReviewLink?.()
  });
  document.getElementById('personalAssistantInput')?.addEventListener('input', updateSendHint);
  document.addEventListener('personal-assistant:status', renderDiscussion);
  document.addEventListener('personal-assistant:sent', () => {
    updateSendHint();
    bindDiscussion(null);
  });
  document
    .getElementById('personalAssistantFolderDiscussionDraft')
    ?.addEventListener('click', () => {
      const value = discussionChoiceBinding;
      if (!discussionRow(value) || !elements.discussionCandidate.reportValidity()) return;
      const candidate = elements.discussionCandidate.value;
      closeDiscussionChooser({ restoreFocus: false });
      discussionDraft(value, candidate);
    });
  document
    .getElementById('personalAssistantFolderDiscussionCancel')
    ?.addEventListener('click', () => closeDiscussionChooser());
  document.addEventListener(
    'keydown',
    event => {
      if (event.key !== 'Escape' || elements.discussionChooser.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      closeDiscussionChooser();
    },
    true
  );
  document.getElementById('personalAssistantGuideWorkspace')?.addEventListener('click', () => {
    const picked = controller.state.picked;
    if (picked && !picked.matches?.length && !controller.state.pending)
      showChatWorkspaceGuide(window, document, picked.label, () => controller.resumePick(picked));
  });
  elements.repick?.addEventListener('click', () =>
    window.PersonalAssistantFolder?.openFromAttach?.()
  );
  elements.look?.addEventListener('click', () => {
    controller.consent(true);
    document.getElementById('personalAssistantInspectOnce')?.focus();
  });
  document.getElementById('personalAssistantInspectCancel')?.addEventListener('click', () => {
    controller.consent(false);
    elements.look.focus();
  });
  document.getElementById('personalAssistantInspectOnce')?.addEventListener('click', async () => {
    if (await controller.inspect()) document.getElementById('personalAssistantInput')?.focus();
  });
  elements.remove.addEventListener('click', async () => {
    const saved = !controller.state.picked && controller.state.accepted;
    if (await controller.remove()) {
      if (saved) renderEvent(controller.state.revision, { version: 1 });
      elements.add.focus();
    }
  });
  document
    .getElementById('personalAssistantFolderChooserCancel')
    .addEventListener('click', closeChooser);
  elements.chooser.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeChooser();
  });
  render(controller.state);
}

const api = {
  open,
  close: () => {
    closeChooser({ restoreFocus: false });
    closeDiscussionChooser({ restoreFocus: false });
  },
  bindDiscussion,
  refreshDiscussion: () => {
    renderDiscussion();
    explorer?.refresh();
  },
  explore: () => explorer?.explore() || false,
  showChat: () => explorer?.showChat(),
  reset,
  hydrate: (id, saved) => {
    // Resume has already rendered canonical events; keep their deduplication key.
    closeChooser({ restoreFocus: false });
    explorer?.collapse({ focus: false });
    controller?.reset(id, saved);
  },
  renderEvent,
  guide: () => {
    if (controller && !controller.state.observation && !controller.state.conversationId)
      controller.notify(
        'Add a folder to discuss its structure, or review a workspace setup. Nothing happens automatically.'
      );
  },
  review: (candidateId, close = false, offerId, placement) =>
    controller?.review(candidateId, close, offerId, placement),
  current: () => controller?.state,
  snapshot: () => controller?.snapshot(),
  restore: saved => controller?.restore(saved),
  refreshRecommendation: () => controller?.refreshRecommendation(),
  clearRemovalNotice() {
    if (controller?.state.notice === removedNotice) controller.notify('');
  },
  notify: message => controller?.notify(message),
  resetEvents: () => {
    lastEventKey = undefined;
  },
  request: () => controller?.request() || null,
  // Attaches the folder a server-held selection names (a typed path the
  // server checked): the same local preview the chooser makes.
  pick: (kind, signal) => controller?.pick(kind, signal),
  selectHeld: selectionToken =>
    controller ? controller.select('selection', '', selectionToken) : Promise.resolve(false),
  // Attaches one of the usual folders (downloads, music, documents, desktop) as
  // the chooser's chip does, for a card that offers them without the sheet.
  selectChip: chip =>
    controller && chip ? controller.select('chip', String(chip)) : Promise.resolve(false),
  accepted: (id, saved) => controller?.accepted(id, saved),
  adopt: id => controller?.adopt(id) === true,
  isPending: () => controller?.state.pending === true,
  hasFolder: () => Boolean(composerState()?.observation),
  // What an empty Send sends with this folder attached, or null.
  emptySend: () => currentEmptySend(),
  refreshEmptySend: refreshCompletion,
  _controller: () => controller
};
if (typeof window !== 'undefined') window.PersonalAssistantFolderContext = api;
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
