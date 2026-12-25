import { mountCreationMaterial, copyCreationFiles } from './new-workspace-material.js';
import { savedGroupedCreationReference } from './grouped-creation-operation.js';
import {
  confirmCreationOperation,
  creationRecoveryTitle,
  observeCreationOperation,
  releaseCreationReference,
  reviewCreationOperation,
  savedCreationReference
} from './workspace-creation-operation.js';
import { workspaceRootURL } from './workspace-routes.js';
import { suggestedDesignGoal } from './workspace-app-starters.js';
import { hireManager, reviewManager, welcomeSheet } from './workspace-welcome.js';
import { showArrival } from './workspace-arrival.js';
import {
  TRASH_TWIN_START_FRESH,
  resolveTrashTwin,
  restoredWorkspaceRoute
} from './trash-twin-choice.js';

/**
 * The name the dialog shows when it opens again in the same visit: what was
 * typed, so closing it by accident loses nothing, unless a workspace was
 * created since. Only the name is kept: files and a folder grant access and
 * are picked again, and nothing outlives the page.
 */
export function nameOnReopen(typed, created) {
  return created ? '' : String(typed ?? '');
}

/**
 * A path typed into the folder field but never accepted is still the folder
 * the user means, so a create never goes ahead without it: the path is
 * accepted first, exactly as "Use this path" accepts it.
 *
 * Resolves null to go on creating, or the sentence to stop with. The sentence
 * is '' when the path was refused, because the field already says why. A
 * create with a manager stops too: a linked folder starts a workspace without
 * one, and that is the user's choice to make, not a silent swap. So does a
 * folder that came back with a warning the user has not read yet.
 */
export async function settleTypedFolder(material, withManager) {
  if (!material.typedPath) return null;
  const outcome = await material.useTypedPath();
  if (outcome === 'refused') return '';
  if (withManager)
    return `${material.folder.name} is linked and nothing was created yet. A workspace with a linked folder starts without a manager. Choose Create, or remove the folder to create with a manager.`;
  if (outcome === 'warned') return 'Nothing was created yet. Check the folder, then choose Create.';
  return null;
}

async function reviewName(name, id, folder, startFresh, withManager, mission, interest) {
  const response = await fetch('/api/workspaces/template-agent-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blank: true, workspace_name: name })
  });
  const plan = response.ok && (await response.json());
  if (!plan?.revision) throw new Error('Could not verify the team. Nothing was created.');
  if (withManager && (!plan.entry_agent_name || !plan.system_model_configured || folder)) {
    throw new Error(
      'Check the default model and create without a linked folder. Nothing was created.'
    );
  }
  return reviewCreationOperation(fetch, id, {
    ...(folder ? { read_only_folder_token: folder.token } : {}),
    ...(mission && !withManager ? { mission } : {}),
    name,
    entry_point: 'new_workspace',
    ...(interest ? { discovery_interest: interest } : {}),
    blank: true,
    create_template_agents: Boolean(withManager),
    team_intent: {
      version: 1,
      mode: withManager ? 'staffed' : 'agentless',
      plan_revision: plan.revision
    },
    role_staffing: withManager
      ? [{ role_id: 'manager', mode: 'create', name: plan.entry_agent_name }]
      : [],
    ...(startFresh ? { trash_twin: TRASH_TWIN_START_FRESH } : {})
  });
}

// A receipt proves creation, not that its old slug is still this workspace's route.
async function currentRoute(folder, reference) {
  const response = await fetch(`/api/workspaces/${encodeURIComponent(folder.id)}`, {
    cache: 'no-store'
  });
  const current = response.ok && (await response.json());
  if (
    current?.id !== folder.id ||
    !current.folder_slug ||
    ['missing', 'trashed'].includes(current.status) ||
    current.shared_data?.workspace_creation_operation_id !== reference.id ||
    current.shared_data?.workspace_creation_operation_digest !== reference.digest
  )
    throw new Error('Could not verify the created workspace. Check its status again.');
  return workspaceRootURL(current.folder_slug);
}

// Only the blank creator launched from First steps has an interview to resume.
// The workspace is already confirmed. Neither choice creates or hires again.
async function openAfterInterviewCreation(folder, agent, hq) {
  const { dialog, content, back, confirm, form } = welcomeSheet(folder.name + ' is ready');
  content.textContent = agent
    ? agent.name +
      ' can help you set up this empty workspace. No projects or folders are connected.'
    : 'Your workspace starts empty. You can invite a manager whenever you’re ready.';
  back.textContent = 'Continue interview';
  back.onclick = () => dialog.close('interview');
  confirm.textContent = 'Open workspace';
  confirm.disabled = false;
  form.onsubmit = event => {
    event.preventDefault();
    dialog.close('open');
  };
  await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  if (dialog.returnValue === 'open') return true;
  void window.OriHomeCockpit?.refreshQuietly?.();
  if (dialog.returnValue === 'interview') resumeFirstSteps(hq);
  return false;
}

function resumeFirstSteps(hq) {
  const pa = window.PersonalAssistantPanel?._state?.personalAssistant;
  if (pa?.state === 'active' && pa.hq_workspace_id === hq)
    document.querySelector('[data-first-activity]')?.click();
}

function mount(dialog) {
  const form = dialog.querySelector('form');
  const name = form.querySelector('input');
  const status = form.querySelector('[data-create-status]');
  const submit = form.querySelector('[data-create-plain]');
  const manager = form.querySelector('[data-create-manager]');
  const managerHelp = form.querySelector('#newWorkspaceManagerHelp');
  const cancel = form.querySelector('[data-bs-dismiss]');
  const previous = form.querySelector('[data-previous-workspace]');
  const review = form.querySelector('[data-review-request]');
  const field = form.querySelector('[data-creation-material]');
  let busy, reference, blocked, submission, finished, draft;
  const meet = form.querySelector('[data-meet-manager]');
  const retry = form.querySelector('[data-retry-manager]');
  // A folder picker can fill the visible name. Only user input should
  // suggest a goal or be remembered after the picker grant is discarded.
  let typedName = '';
  let previousName = null;
  // A broad interest starts empty. Ask about projects and goals in the
  // workspace, after its owner has chosen solo or reviewed a manager.
  let emptyStart = false;
  let discoveryInterest = '';
  let interviewHQ = '';
  let privateDesign = false;
  const mission = form.querySelector('#newWorkspaceMission');
  const designSwitch = form.querySelector('[data-design-switch]');
  const art = form.querySelector('[data-lot-art]');
  designSwitch.onclick = () => {
    privateDesign = !privateDesign;
    paint();
    (privateDesign ? goal : mission).focus();
  };
  let goalEdited = false;
  const goalField = form.querySelector('#newWorkspaceGoalField');
  const goal = form.querySelector('#newWorkspaceGoal');
  goal.addEventListener('input', () => {
    goalEdited = true; // Clearing a suggestion is also an edit.
    paint();
  });
  dialog.addEventListener('workspace-design-request', event => {
    if (busy || reference || blocked) return;
    privateDesign = goalEdited = true;
    goal.value = event.detail;
    paint();
  });
  const material = mountCreationMaterial(field, name, paint);

  function paint() {
    const reviewing = blocked || !!reference || finished;
    const hasMaterial = !!material.folder || material.files.length > 0;
    const discovery = form.querySelector('[data-discovery-choices]');
    if (discovery) {
      const pa = window.PersonalAssistantPanel?._state?.personalAssistant;
      discovery.hidden =
        previousName !== null ||
        !document.getElementById('cockpitQuickSetup') ||
        pa?.state !== 'active' ||
        !pa.hq_workspace_id ||
        // Local discovery uses its own review. A blocked creation reference
        // still prevents submitting the workspace form.
        !!reference ||
        finished ||
        busy ||
        privateDesign ||
        hasMaterial ||
        material.picking ||
        !!material.typedPath ||
        !!mission.value;
    }
    name.disabled = busy || reviewing;
    field.hidden = mission.parentElement.hidden = reviewing || privateDesign || emptyStart;
    field.disabled = mission.disabled = busy || field.hidden;
    goalField.hidden = manager.hidden = managerHelp.hidden = reviewing || !privateDesign;
    goal.disabled = busy || goalField.hidden;
    designSwitch.hidden = emptyStart || reviewing || hasMaterial || !!mission.value.trim();
    designSwitch.disabled = busy || material.picking || !!material.typedPath;
    designSwitch.textContent = privateDesign ? 'Back to workspace' : 'Design a private app instead';
    if (!goalEdited) goal.value = suggestedDesignGoal(typedName);
    goal.setCustomValidity(
      new TextEncoder().encode(goal.value.trim()).length > 1200
        ? 'This description is too long. Try a few sentences or leave it blank.'
        : ''
    );
    const variant = window.OriWorkspaceBuildingArt?.journeyVariant(name.value);
    if (variant && art.dataset.variant !== variant) {
      art.innerHTML = window.OriWorkspaceBuildingArt.svgForVariant(variant, { context: 'catalog' });
      art.dataset.variant = variant;
    }
    form.querySelector('[data-lot-name]').textContent = name.value.trim() || 'Your workspace';
    form.querySelector('[data-lot-detail]').textContent = privateDesign
      ? 'Private app · Manager'
      : material.folder
        ? 'Read-only folder'
        : material.files.length
          ? `${material.files.length} to copy`
          : 'No files yet';
    cancel.disabled = review.disabled = busy;
    review.hidden = !blocked && !reference;
    cancel.textContent = reference || blocked || finished ? 'Close' : 'Cancel';
    submit.hidden = finished || (privateDesign && !reviewing);
    submit.textContent = reference ? 'Check status' : 'Create solo';
    const unavailable =
      busy ||
      blocked ||
      finished ||
      material.picking ||
      (!reference && (!name.value.trim() || material.folder?.expired));
    submit.disabled = unavailable || submit.hidden;
    manager.disabled = unavailable || manager.hidden;
    meet.hidden = reviewing || privateDesign;
    meet.disabled = unavailable || meet.hidden;
  }
  function checkOtherOwner() {
    if (savedGroupedCreationReference(localStorage)) {
      blocked = true;
      throw new Error('Review the previous group request before creating a workspace.');
    }
  }
  function readReference() {
    try {
      checkOtherOwner();
      return savedCreationReference(localStorage);
    } catch (error) {
      blocked = true;
      status.textContent = error.message;
      return null;
    }
  }
  let arriving = false;
  async function openWelcome(folder, agent, receipt) {
    const resume = interviewHQ;
    arriving = true;
    busy = false;
    window.bootstrap.Modal.getInstance(dialog)?.hide();
    try {
      await showArrival(folder, agent);
    } catch {
      // A missing Map or animation never changes the verified receipt.
    } finally {
      arriving = false;
    }
    if (resume && !(await openAfterInterviewCreation(folder, agent, resume))) return;
    // A pause can last indefinitely. Never navigate using a slug another
    // workspace could have claimed while the arrival was on screen.
    try {
      const route = await currentRoute(folder, receipt);
      // A prior Map or Tickets preference must not hide this first welcome.
      // Override just this visit, without changing other workspaces' default.
      let destination = route;
      try {
        if (localStorage.getItem('oriWorkspaceCommandViewMode')) destination += '?mode=details';
      } catch {
        // Workspace Command also defaults to Overview without storage.
      }
      window.location.assign(destination);
    } catch {
      window.Toast?.error?.(
        'Workspace created, but its current address could not be verified. Open it from Home.'
      );
      window.OriHomeCockpit?.refreshQuietly?.();
    }
  }
  dialog.addEventListener('show.bs.modal', event => {
    if (arriving) return event.preventDefault();
    // `finished` is set only once a workspace was created (or brought back).
    name.value = typedName = nameOnReopen(typedName, finished);
    busy = blocked = finished = false;
    submission = draft = null;
    retry.hidden = true;
    material.reset();
    previous.hidden = true;
    status.textContent = '';
    reference = readReference();
    if (reference)
      status.textContent = 'Check the previous request before creating another workspace.';
    const project = event.relatedTarget?.dataset;
    emptyStart = false;
    discoveryInterest = '';
    interviewHQ = '';
    if (project?.projectName) {
      // Leave the editable project with its caller until we can accept it.
      if (blocked || reference) return event.preventDefault();
      previousName = typedName;
      name.value = typedName = project.projectName;
      emptyStart = project.discovery === 'blank';
      if (emptyStart) {
        discoveryInterest = project.discoveryInterest || '';
        interviewHQ = project.interviewHq || '';
      }
      mission.value = emptyStart ? '' : project.projectGoal || '';
    }
    paint();
  });
  dialog.addEventListener('shown.bs.modal', () =>
    (blocked ? cancel : reference ? submit : name).focus()
  );
  dialog.addEventListener('hide.bs.modal', e => {
    if (busy) e.preventDefault();
  });
  dialog.addEventListener('hidden.bs.modal', () => material.reset());
  dialog.addEventListener('hidden.bs.modal', () => {
    emptyStart = privateDesign = goalEdited = false;
    if (previousName !== null) {
      if (!finished) typedName = previousName;
      previousName = null;
    }
    mission.value = goal.value = '';
    goal.setCustomValidity('');
    if (interviewHQ && !finished && !reference && !blocked) resumeFirstSteps(interviewHQ);
    interviewHQ = '';
  });
  review.addEventListener('click', () => {
    dialog.addEventListener(
      'hidden.bs.modal',
      () => {
        window.sessionManager.showAddWorkspaceModal({
          entryPoint: 'home_creation_status',
          invoker: document.getElementById('cockpitNewWorkspaceBtn')
        });
      },
      { once: true }
    );
    window.bootstrap.Modal.getInstance(dialog).hide();
  });
  name.addEventListener('input', () => {
    typedName = name.value;
    paint();
  });
  field.addEventListener('input', paint);
  mission.addEventListener('input', paint);
  function meetManager(creating, onConfirm) {
    return reviewManager({
      name: name.value.trim(),
      goal: mission.value.trim(),
      linked: !!material.folder,
      creating,
      prior: draft,
      remember: value => {
        draft = value;
      },
      onConfirm
    });
  }
  retry.onclick = () =>
    meetManager(false, async next => {
      const { folder, reference: ref } = submission;
      await currentRoute(folder, ref);
      const agent = await hireManager(folder.id, { operation: ref.id, digest: ref.digest }, next);
      dialog.querySelector('.journey-sheet')?.close();
      await openWelcome(folder, agent, ref);
    });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const designing = event.submitter === manager;
    if (busy || (designing ? manager : submit).disabled) return;
    // Only a typed path waits here, and the buttons are disabled while it is
    // checked (material.picking); every other create stays synchronous to
    // `busy`, so a second press never gets past it.
    if (material.typedPath) {
      const stop = await settleTypedFolder(material, designing);
      if (stop !== null) {
        status.textContent = stop;
        // The field keeps focus on a refusal; otherwise Create is the next press.
        if (stop) submit.focus();
        return;
      }
      // The dialog may have changed while the path was checked.
      if (busy || submit.disabled) return;
    }
    const designRequest = designing ? goal.value.trim() : '';
    let hire;
    if (event.submitter === meet) {
      if (meet.disabled) return;
      busy = true;
      paint();
      try {
        await meetManager(true, next => {
          hire = next;
        });
      } finally {
        busy = false;
        paint();
      }
      if (!hire) {
        meet.focus();
        return;
      }
    }
    busy = true;
    previous.hidden = true;
    status.textContent = reference ? 'Checking the original request…' : 'Creating workspace…';
    paint();
    try {
      let outcome;
      if (!reference) {
        // A different tab may have confirmed since the form opened. Never
        // submit over it or treat its result as the one requested here.
        reference = readReference();
        if (blocked) return;
        if (!reference) {
          // A restorable workspace with this name in the Trash: ask first.
          const twin = await resolveTrashTwin({ name: name.value.trim() }, { opener: name });
          if (twin?.action === 'restored') {
            finished = true;
            status.textContent = 'Opening the workspace you brought back…';
            window.location.assign(restoredWorkspaceRoute(twin));
            return;
          }
          if (!twin) {
            status.textContent = '';
            return;
          }
          const reviewed = await reviewName(
            name.value.trim(),
            material.id,
            material.folder,
            twin.action === 'fresh',
            designing,
            mission.value.trim(),
            discoveryInterest
          );
          checkOtherOwner();
          outcome = await confirmCreationOperation(fetch, localStorage, reviewed);
          reference = reviewed;
          submission = {
            reference: reviewed,
            files: [...material.files],
            linked: !!material.folder,
            designing,
            hire,
            guided: designing && !designRequest,
            designRequest
          };
        }
      }
      outcome ||= await observeCreationOperation(fetch, reference);
      if (outcome.state === 'complete') {
        const route = await currentRoute(outcome.result.folder, reference);
        // Never adopt a retained/other-tab receipt. Cache the dispatch itself:
        // even a failure to release local storage must not repeat an upload.
        const mine =
          submission?.reference.id === reference.id &&
          submission.reference.digest === reference.digest;
        if (mine) {
          status.textContent = submission.files.length
            ? 'Workspace created. Copying files…'
            : 'Opening workspace…';
          submission.copies ??= copyCreationFiles(outcome.result.folder.id, submission.files);
        }
        const files = mine ? await submission.copies : [];
        const link = outcome.result.read_only_folder;
        let designIssue = '';
        if (mine && submission.designRequest) {
          try {
            const { carryDesign } = await import('./workspace-app-conversation.js');
            await carryDesign(outcome.result.folder.id, reference, submission.designRequest);
          } catch {
            designIssue =
              'The design could not follow you. Ask your assistant again in the new workspace.';
          }
        }
        releaseCreationReference(localStorage, reference);
        reference = null;
        if (
          mine &&
          !designIssue &&
          files.every(file => file.state === 'Copied') &&
          (!submission.linked || link === 'linked')
        ) {
          finished = true;
          let agent;
          if (submission.hire) {
            submission.folder = outcome.result.folder;
            const { id, digest } = submission.reference;
            status.textContent = 'Workspace created. Adding your manager…';
            try {
              agent = await hireManager(
                submission.folder.id,
                { operation: id, digest },
                submission.hire
              );
            } catch (error) {
              previous.textContent = `Open ${submission.folder.name}`;
              previous.href = route;
              previous.hidden = retry.hidden = false;
              status.textContent = `Workspace created. ${error.message} Retry only the hire, or open your workspace.`;
              return;
            }
          }
          if (!submission.designing) {
            await openWelcome(outcome.result.folder, agent, submission.reference);
            return;
          }
          // This fragment opens the local chooser only. It carries no goal,
          // credentials or permission to create a draft.
          window.location.assign(submission.guided ? `${route}#design-workspace` : route);
          return;
        }
        previous.textContent = `Open ${outcome.result.folder.name}`;
        previous.href = route;
        previous.hidden = false;
        finished = true;
        const report = files.map(file => `${file.state}: ${file.name}.`);
        if (mine && submission.hire) report.push('No manager added. Review the team in Overview.');
        if (designIssue) report.push(designIssue);
        if (link && link !== 'linked')
          report.push(
            link === 'not_linked'
              ? 'Folder not linked. Choose it again in the workspace.'
              : 'Folder link unconfirmed. Check Files before adding it again.'
          );
        status.textContent = `${mine ? 'Workspace created.' : 'The previous workspace was created.'} ${report.join(' ')} Open it to check Files and add any missing items.`;
      } else if (outcome.state === 'missing') {
        // Only a separate status read can return the journal's scoped 404;
        // confirm normalizes a missing reply to uncertain. Never retry here.
        releaseCreationReference(localStorage, reference);
        reference = null;
        submission = null;
        material.reset();
        status.textContent = outcome.message;
      } else if (['refused', 'abandoned'].includes(outcome.state)) {
        releaseCreationReference(localStorage, reference);
        reference = null;
        submission = null;
        const reselect = !!material.folder;
        material.renew();
        status.textContent =
          outcome.refusal?.conflict?.type === 'folder_slug'
            ? 'That workspace name is already in use. Choose another name.'
            : outcome.message || 'Nothing was created. Check the name and try again.';
        if (reselect) status.textContent += ' Choose the folder again before creating.';
      } else {
        status.textContent = `${creationRecoveryTitle(outcome.state)}. ${outcome.message || 'Check status again or review the original request.'}`;
      }
    } catch (error) {
      status.textContent = error.message || 'Could not verify workspace creation.';
    } finally {
      busy = false;
      paint();
      (finished ? previous : blocked ? cancel : reference ? submit : name).focus();
    }
  });
}

const dialog = document.getElementById('nameWorkspaceModal');
if (dialog) mount(dialog);
