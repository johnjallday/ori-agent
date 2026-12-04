// Show me a folder — the assistant's first proactive act.
//
// The user points the assistant at a folder; the server looks at its shape
// (names, dates, kinds, project markers — never contents) and returns one
// explained offer. This module owns the chooser, the exploring scene and the
// offer card, which appear in the Home assistant drawer's conversation as the
// assistant's replies to "Explore a folder". It never sends a filesystem
// location — chips are identifiers the server resolves, and the native picker
// runs server-side.

// Sets window.OriFolderPlanLines, which the plan line exports below come from.
import './folder-plan-lines.js';
import { recordFolderWorkspace } from './hq-guided-attempt.js';
import { readRestoreResult, showRestoreManagerNote } from './workspace-restore-result.js';
import { folderPickCopy } from './folder-pick-copy.js';
import { isSuggestedTicketRoute } from './workspace-suggested-ticket.js';
import { mountAssistantExplore } from './assistant-explore-folder.js';
import './folder-setup-visual.js';
import { mountPlacementPanel } from './assisted-workspace-placement.js';
import { createSourceSetupDialog } from './source-setup-dialog.js';
import { setupCreationReviewMaterial } from './workspace-creation-review.js';
// Sets window.OriFolderRecognitionLines: the Recognized and Needs lines, in the
// build pane's words.
import './folder-recognition-lines.js';
import {
  lastSavedLabel,
  libraryOpenAction,
  libraryOpenChoices,
  libraryOpenRoute,
  openLibrarySong,
  RECENT_SONGS_QUERY,
  recentSongs,
  songFactsLabel,
  songLineText
} from './library-open.js';
import { FOLDER_CHIP_ICON, folderChooserView } from './personal-assistant-folder-chooser.js';
import { createFolderPathEntry } from './folder-path-entry.js';
import { collectCurrentWorkspaceContext } from './personal-assistant-workspace-context.js';
import { commanderPresenter, homeCommanderMap, homeMapShowing } from './commander-map.js';
import { HOME_AGENT_FACES_EVENT } from './home-agent-portrait.js';
import { folderLookEnded } from './commander-speech.js';
import {
  chooseFolder,
  fetchFolderAgent,
  folderAgentCardView,
  folderAgentLive,
  unavailableFolderStatus,
  folderAgentReportView,
  notifyPlacement,
  openFolderAgentPlace,
  postFolderAgentAction,
  renderFolderAgentCard,
  renderFolderAgentReport,
  setupFinished,
  startFolderAgent
} from './folder-agent-card.js';
import {
  isFileJanitorReviewRoute,
  mapPlacementView,
  renderMapPlacement,
  reportedLine
} from './first-look-report.js';
import {
  claimNeedsItem,
  linkNeedsYouWords,
  needsItemClaimed,
  revealReportCard
} from './personal-assistant-needs-reveal.js';
import { MODEL_SETTINGS_URL } from './setup-journey-account-steps.js';
import { setupQuestActionURL } from './setup-quest-links.js';
import { createFolderPrerequisites, renderFolderPrerequisites } from './folder-prerequisites.js';
import { createPluginSetupWizard } from './plugin-setup-wizard.js';
import { resumeWorkspaceBuild } from './workspace-build-resume.js';
import {
  declinedLine,
  proposalView,
  renderProposal,
  shortDate,
  structureOption
} from './personal-assistant-proposal.js';
import { createAdjustSheet } from './personal-assistant-folder-adjust.js';
import { renderFolderFindings } from './personal-assistant-folder-presentation.js';
import { folderTaskDisclosure } from './folder-task-disclosure.js';
import {
  HOME_RECEIPT_ROUTE,
  setupCompletionView,
  setupTaskVisible,
  completedTaskView,
  completionDisclosureOpen
} from './personal-assistant-setup-completion.js';

// The chooser's render decision lives in its own module so the interview wizard
// can use it without mounting this card; it is re-exported for existing callers.
export { FOLDER_CHIP_ICON, folderChooserView };

const DIGEST_ENDPOINT = '/api/personal-assistant/folder-digest';

// FOLDER_QUEST_ACTION_URL is where the "Show your assistant a folder" mission
// card sends the user (show-folder-quest.js opens the chooser from it). The
// Quests widget matches a mission on it to render a pending offer inline;
// it knows no quest IDs.
export const FOLDER_QUEST_ACTION_URL = '/?quest=show-folder';

// folderActionAvailable reports whether "Show me a folder" may be offered:
// only for a hired assistant with a built HQ, active or paused (FR1, FR52).
export function folderActionAvailable(personalAssistant) {
  const state = String(personalAssistant?.state || '').trim();
  return state === 'active' || state === 'paused';
}

export function firstFolderPromptView(digest, available) {
  return {
    expand: available === true && digest?.prompt_first_folder === true,
    line: "Now let's explore a folder you're working in."
  };
}

// folderOfferWaiting reports whether an offer still needs the user: it has not
// been answered, or it was answered yes and its setup has not finished.
export function folderOfferWaiting(offer) {
  const status = String(offer?.status || '').trim();
  return Boolean(offer?.id) && (status === 'pending' || status === 'awaiting_outcome');
}

// folderPlacement says where the folder flow shows in the drawer. While it
// runs in the conversation ('thread') the chooser, the scene and the offer card
// are the assistant's replies there. An offer that was already waiting when the
// page loaded has no conversation around it, so its card goes in Needs you
// ('needs') and stays there while it is acted on. Otherwise nothing shows.
export function folderPlacement({ available, inThread, pinned, offer } = {}) {
  if (available !== true) return 'none';
  if (inThread === true) return 'thread';
  const id = String(offer?.id || '');
  return id && id === String(pinned || '') ? 'needs' : 'none';
}

// folderPinnedOffer is the offer to keep in Needs you after a digest read: one
// that is waiting, a set-up folder whose first look is still news (its click, a
// run, an answer, another try, or a result that just came in), or the one
// already placed there (the user may be part-way through acting on it). Nothing
// is pinned while the flow is in the conversation.
export function folderPinnedOffer({ inThread, pinned, offer } = {}) {
  const id = String(offer?.id || '');
  if (inThread === true || !id) return '';
  return folderOfferWaiting(offer) || folderFirstLookOpen(offer) || id === String(pinned || '')
    ? id
    : '';
}

// folderChipBusy: "Explore a folder" cannot be asked for again while a folder
// is being chosen or explored.
export function folderChipBusy({ inThread, chooserOpen, scanning, busy } = {}) {
  return inThread === true && (chooserOpen === true || scanning === true || busy === true);
}

// A view of what the server has actually observed. A folder graphic moving
// towards the portrait is only a metaphor: no files are moved or uploaded.
// Never derive counts or a blueprint from a proposed workspace plan.
//
// The scene is the assistant's reply once a folder has been chosen. While one
// is still being chosen the chooser is the whole reply, so there is no scene.
export function folderSceneView({
  scanning = false,
  failed = false,
  scanName = '',
  offer = null
} = {}) {
  const offered = folderOfferView(offer).visible;
  if (scanning) {
    return {
      visible: true,
      phase: 'scanning',
      label: `Exploring ${scanName || 'your folder'}…`,
      finds: []
    };
  }
  if (failed)
    return { visible: true, phase: 'error', label: 'I could not explore that folder.', finds: [] };
  if (offered) {
    const finds = [];
    const count = n => (Number.isSafeInteger(n) && n > 0 ? n : 0);
    if (count(offer.projects_count)) finds.push(plural(offer.projects_count, 'project'));
    if (count(offer.loose_files)) finds.push(plural(offer.loose_files, 'loose file'));
    if (!finds.length && offer.verdict === 'project' && offer.subject?.marker) {
      finds.push(String(offer.subject.marker));
    }
    const folder = String(offer.folder || '').trim() || 'your folder';
    return {
      visible: true,
      phase: 'found',
      label:
        offer.status === 'resolved' ? `${folder} is ready.` : `Here's what I noticed in ${folder}.`,
      finds
    };
  }
  return { visible: false, phase: 'choosing', label: '', finds: [] };
}

function segments(parts) {
  return parts.map(part =>
    typeof part === 'string'
      ? { text: part, strong: false }
      : { text: String(part.text), strong: true }
  );
}

function plural(n, noun) {
  const count = Number(n) || 0;
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

// projectConfirmView is the card for a project subject: what the scan found
// ("Thesis looks like a LaTeX manuscript."), the plan as a question ("Set up
// Thesis as a Writing project workspace?"), and Set up / Adjust…. Set up has
// the assistant create the workspace itself when the server offers that
// (create_available); Adjust… opens the Create Workspace modal pre-filled,
// which is also Set up's whole path when the server does not. A confirm
// reached from a mixed or ambiguous offer gets Back instead of Not this one
// and Later, which belong to the offer it came from.
function projectConfirmView(offer, base, subject, remember, { back = false } = {}) {
  if (offer.capability && !back) return capabilityConfirmView(offer, base, subject);
  if (isInboxFolderOffer(offer) && !back) return inboxConfirmView(offer, base, subject);
  const marker = String(offer.subject?.marker || '').trim();
  // The plan names its blueprint only when that blueprint will be used; a
  // missing one is explained by the note instead.
  const label = String(offer.blueprint || '').trim()
    ? String(offer.blueprint_label || '').trim()
    : '';
  const note = String(offer.blueprint_note || '').trim();
  const headline = marker
    ? segments([{ text: subject }, ` looks like a ${marker}.`])
    : segments([{ text: subject }, ' looks like a project.']);
  let question = label
    ? `Set up ${subject} as a ${label} workspace?`
    : `Set up a workspace for ${subject}?`;
  if (note) question += ` ${note}`;
  const destination = folderSetupDestinationLabel(offer);
  if (destination) question += ` ${destination}`;
  if (remember)
    question += ` I will also remember that ${subject} is a project you are working on.`;
  const createAvailable = offer.create_available === true;
  const actions = createAvailable
    ? [
        {
          id: 'setup',
          label: 'Set up',
          style: 'primary',
          decision: 'yes',
          choice: 'project',
          create: true
        },
        {
          id: 'adjust',
          label: 'Adjust…',
          style: 'outline',
          decision: 'yes',
          choice: 'project',
          modal: true
        }
      ]
    : [
        {
          id: 'yes',
          label: 'Set up workspace',
          style: 'primary',
          decision: 'yes',
          choice: 'project',
          modal: true
        }
      ];
  if (back) actions.push({ id: 'back', label: 'Back', style: 'link', back: true });
  else {
    actions.push({ id: 'no', label: 'Not this one', style: 'outline', decision: 'no' });
    actions.push({ id: 'later', label: 'Later', style: 'link', decision: 'later' });
  }
  return { ...base, headline, question, actions, confirming: back };
}

// setupLinesView normalizes the server's plan or run lines for rendering, and
// renderSetupLines draws them: the shared plan lines the Create Workspace build
// pane draws too (folder-plan-lines.js).
export const { setupLinesView, renderSetupLines, hireView, handoffNames, handoffLineParts } =
  globalThis.OriFolderPlanLines;

const SETUP_STOP_COPY = {
  plan_changed:
    'What Set up would do now differs from the plan you approved, so I stopped before going further. Review the changed setup before continuing.',
  needs_pick: (subject, setup) => folderPickCopy(subject, setup?.needs_pick_reason),
  needs_choice: subject =>
    `Choose the project file to use for ${subject}. The available files may have changed.`,
  needs_model:
    'The agent needs a model before setup can continue. Completed work is kept; see the saved progress below.',
  install_failed:
    'A required plugin could not be installed, updated or enabled. Completed work is kept. Review Plugins, then Try again continues from the saved run.',
  home_upgrade_required: (subject, setup) =>
    `${homeUpgradeSubject(setup?.home_upgrade)} still uses the installed release, so the update was not made. Completed work is kept. Upgrade that Home first; its review shows what changes. Then Continue setup reviews the remaining steps against the upgraded Home.`,
  interrupted: 'Setup was interrupted before it finished.',
  consent_stale:
    'Your shared agent was approved for an older version of this blueprint. Completed work is kept; Continue setup to review staffing yourself.',
  assistant_missing:
    'The shared agent this Home used is no longer available. Completed work is kept; Continue setup to choose the agent yourself.',
  // A single song's Home is ready and lists it; its manager suggests opening
  // it, in the Home.
  handoff_ready: (subject, setup) =>
    `${homeSuggestionLink(setup)?.name || String(setup?.destination?.name || '').trim() || 'Your Home'} is ready and lists ${subject}. ${handoffManager(setup)} suggests opening it there, with its own assistant.`,
  failed: 'A step did not finish.'
};

// handoffFirstPressLabel is what a single song's Set up does: the song itself
// is opened on its own press later, so this press sets up (or adds the song
// to) the Home. "" for any other plan.
export function handoffFirstPressLabel(plan) {
  const lines = Array.isArray(plan?.lines) ? plan.lines : [];
  const at = lines.findIndex(line => line?.kind === 'handoff');
  if (at < 0) return '';
  const { home, song } = handoffNames(plan);
  const homeName = home || 'the Home';
  const creates = lines.slice(0, at).some(line => line?.kind === 'home' || line?.kind === 'agents');
  return creates || !song ? `Set up ${homeName}` : `Add ${song} to ${homeName}`;
}

// handoffManager is "Your Portfolio Manager" as the run's handoff line names
// the Home's manager.
function handoffManager(setup) {
  return handoffLineParts(setup?.lines)?.manager || 'Your Portfolio Manager';
}

// A Home's own page, where its manager's suggestions are: its map with the
// drawer open on the manager, or (an older offer's) its dashboard page.
const HOME_SUGGESTION_ROUTE =
  /^\/workspaces\/[A-Za-z0-9._~%-]+(?:\?mode=map&panel=assistant|\/assistant)$/;

// homeSuggestionLink is the ready Home a single song waits in ({ name, route }):
// the plan's, before anything is pressed, or the stopped run's. null when the
// song is not the Home's suggestion or its page cannot be opened.
export function homeSuggestionLink(source) {
  const link = source?.suggested_in;
  const name = String(link?.name || '').trim();
  const route = String(link?.route || '').trim();
  return name && HOME_SUGGESTION_ROUTE.test(route) ? { name, route } : null;
}

// goToHomeAction leads to the Home where the song's open is pressed.
function goToHomeAction(home) {
  return { id: 'go-home', label: `Go to ${home.name}`, style: 'primary', href: home.route };
}

// A collection's run stops in the same ways; only what is already true differs.
const PORTFOLIO_STOP_COPY = {
  needs_model:
    'What finished is kept. The Home needs a model before its agents can be added; nothing was listed yet.',
  needs_pick: (subject, setup) => folderPickCopy(subject, setup?.needs_pick_reason)
};

// A software project's setup is the host's own: there is no step-by-step
// journey behind it, so a stop is explained by what is saved and repaired from
// the card itself.
const SOFTWARE_STOP_COPY = {
  plan_changed:
    'What is saved no longer matches what you reviewed, so I stopped before going further. Anything that finished is kept. Review the setup again to carry on.',
  needs_pick: (subject, setup) => folderPickCopy(subject, setup?.needs_pick_reason),
  needs_model:
    'The assistant has no model yet, so setup paused. Choose a model, then continue; nothing is lost.',
  interrupted:
    'Setup was interrupted before it finished. What it finished is kept; Try again carries on from there.',
  failed:
    'A step did not finish. What finished is kept and nothing in the project folder was changed; Try again carries on from there.'
};

// An inbox folder's File Janitor setup is the host's own as well. A changed
// review or a folder File Janitor will not take is reviewed afresh from a new
// pick; anything else carries on from what is saved.
const INBOX_STOP_COPY = {
  plan_changed:
    'What is saved no longer matches what you reviewed, or Filing will not take this folder, so I stopped before going further. Anything that finished is kept and no file was moved. Pick the folder again to review it afresh.',
  needs_pick: (subject, setup) => folderPickCopy(subject, setup?.needs_pick_reason),
  interrupted:
    'Setup was interrupted before it finished. What it finished is kept; Try again carries on from there.',
  failed:
    'A step did not finish. What finished is kept and no file was moved; Try again carries on from there.'
};

function inboxStoppedActions(reason) {
  if (reason === 'plan_changed' || reason === 'needs_pick')
    return [{ id: 'repick', label: 'Pick it again', style: 'primary', repick: true }];
  return [{ id: 'retry', label: 'Try again', style: 'primary', oneCard: true, retry: true }];
}

// A group setup is the host's own too. It creates workspaces one at a time, so
// a stop always leaves what finished in place and is carried on from the card.
const STRUCTURE_STOP_COPY = {
  member_failed:
    'One workspace could not be created, so I stopped there. What finished is kept and nothing in your folder was changed; Continue carries on from that workspace.',
  plan_changed:
    'What is saved no longer matches what you reviewed, so I stopped before going further. Anything that finished is kept.',
  needs_pick: (subject, setup) => folderPickCopy(subject, setup?.needs_pick_reason),
  interrupted:
    'Setup was interrupted before it finished. What it finished is kept; Try again carries on from there.',
  failed:
    'A step did not finish. What finished is kept and nothing in your folder was changed; Try again carries on from there.'
};

// What a stopped setup asks of the user, short enough for its headline, so the
// card reads "Album-4 needs you to choose the project file" before its sentence.
// A variant overrides only the asks its own stop copy words differently.
const SETUP_STOP_ASK = {
  plan_changed: 'review the changed setup',
  needs_pick: 'pick the folder again',
  needs_choice: 'choose the project file',
  needs_model: 'set up a model',
  install_failed: 'check a plugin that did not install',
  home_upgrade_required: 'upgrade its Home first',
  interrupted: 'finish setup',
  consent_stale: 'review its shared agent',
  assistant_missing: 'choose its agent',
  handoff_ready: 'open it in its Home',
  member_failed: 'continue creating its workspaces',
  failed: 'retry a step that did not finish'
};
const SOFTWARE_STOP_ASK = { plan_changed: 'review the setup again' };
const STRUCTURE_STOP_ASK = { plan_changed: 'review the saved workspaces' };
const INBOX_STOP_ASK = { plan_changed: 'pick the folder again' };

// stopAsk is the headline ask for one stop reason. A reason the variant's stop
// copy does not explain is "a step did not finish" there, so it asks the same.
function stopAsk(reason, { software, structure, inbox }) {
  const [copy, asks] = inbox
    ? [INBOX_STOP_COPY, INBOX_STOP_ASK]
    : structure
      ? [STRUCTURE_STOP_COPY, STRUCTURE_STOP_ASK]
      : software
        ? [SOFTWARE_STOP_COPY, SOFTWARE_STOP_ASK]
        : [SETUP_STOP_COPY, {}];
  if (!copy[reason]) return SETUP_STOP_ASK.failed;
  return asks[reason] || SETUP_STOP_ASK[reason] || SETUP_STOP_ASK.failed;
}

function structureStoppedActions(reason) {
  const retry = { id: 'retry', label: 'Try again', style: 'primary', oneCard: true, retry: true };
  switch (reason) {
    case 'needs_pick':
      return [{ id: 'repick', label: 'Pick it again', style: 'primary', repick: true }];
    case 'member_failed':
      return [{ ...retry, label: 'Continue' }];
    case 'plan_changed':
      return [
        { id: 'review-saved', label: 'Review saved workspaces', style: 'primary', href: '/' }
      ];
    default:
      return [retry];
  }
}

const CONTINUE_SETUP = {
  id: 'resume',
  label: 'Continue setup',
  style: 'outline',
  journey: true
};

// A Home's own upgrade review (assistant-program.js opens it for ?upgrade=review).
const HOME_UPGRADE_ROUTE = /^\/workspaces\/[A-Za-z0-9._~%-]+\/assistant\?upgrade=review$/;
const PLUGINS_URL = '/plugins';

// homeUpgradeSubject names the Home a setup waits on, as a sentence starts.
function homeUpgradeSubject(home) {
  const name = String(home?.name || '').trim();
  return name ? `Home “${name}”` : 'A Home';
}

// homeUpgradeAction opens the Home's package-upgrade review, which moves every
// Home that uses the plugin. A Home with no page to open (in the trash, or its
// folder missing) is upgraded from Plugins instead.
function homeUpgradeAction(home) {
  const name = String(home?.name || '').trim();
  const route = String(home?.route || '').trim();
  return {
    id: 'upgrade-home',
    label: name ? `Upgrade ${name}` : 'Upgrade the Home',
    style: 'primary',
    href: HOME_UPGRADE_ROUTE.test(route) ? route : PLUGINS_URL
  };
}

function softwareStoppedActions(reason) {
  const retry = { id: 'retry', label: 'Try again', style: 'primary', oneCard: true, retry: true };
  switch (reason) {
    case 'plan_changed':
      return [{ id: 'review', label: 'Review again', style: 'primary', softwareReview: true }];
    case 'needs_pick':
      return [{ id: 'repick', label: 'Pick it again', style: 'primary', repick: true }];
    case 'needs_model':
      return [
        { id: 'model', label: 'Set up a model', style: 'primary', href: MODEL_SETTINGS_URL },
        { ...retry, label: 'Continue', style: 'outline' }
      ];
    default:
      return [retry];
  }
}

function stoppedActions(reason, setup, subject = '') {
  const retry = { id: 'retry', label: 'Try again', style: 'primary', oneCard: true, retry: true };
  switch (reason) {
    case 'handoff_ready': {
      // The open is pressed in the Home, on its manager's suggestion. A run
      // whose Home page cannot be named keeps the open here.
      const home = homeSuggestionLink(setup);
      if (home) return [goToHomeAction(home)];
      return [
        {
          id: 'open-song',
          label: subject ? `Open ${subject}` : 'Open the song',
          style: 'primary',
          oneCard: true,
          // Not `open`: that flag reopens the folder chooser.
          openSong: true
        }
      ];
    }
    case 'plan_changed':
      return [{ ...CONTINUE_SETUP, label: 'Review changed setup', style: 'primary' }];
    case 'consent_stale':
    case 'assistant_missing':
      return [{ ...CONTINUE_SETUP, style: 'primary' }];
    case 'needs_pick':
      return [
        { id: 'repick', label: 'Pick it again', style: 'primary', repick: true },
        CONTINUE_SETUP
      ];
    case 'needs_choice':
      return [
        ...(Array.isArray(setup.entry_candidates) ? setup.entry_candidates : [])
          .map(name => String(name || '').trim())
          .filter(Boolean)
          .map((name, index) => ({
            id: `choose-${index}`,
            label: name,
            style: 'outline',
            oneCard: true,
            entry: name
          })),
        CONTINUE_SETUP
      ];
    case 'needs_model':
      return [
        {
          id: 'model',
          label: 'Set up a model',
          style: 'primary',
          newTab: true,
          href:
            globalThis.OriFolderSetupVisual.modelRequirementView(setup.visual?.model)?.settings ||
            MODEL_SETTINGS_URL
        },
        { ...retry, style: 'outline' },
        CONTINUE_SETUP
      ];
    case 'home_upgrade_required':
      // No Try again: before the upgrade it stops here again, and the upgrade
      // changes the reviewed Home, so the remaining steps are reviewed afresh.
      return [homeUpgradeAction(setup.home_upgrade), CONTINUE_SETUP];
    default:
      return [retry, CONTINUE_SETUP];
  }
}

// setupRunView is the card while the server runs (or has stopped) a one-card
// setup: the plan lines with a state each, one status line, and — only when
// stopped — one plain sentence saying what finished and what is needed. A raw
// stop reason code is never shown.
export function setupRunView(
  setup,
  subject,
  { portfolio = false, software = false, structure = false, inbox = false } = {}
) {
  const lines = setupLinesView(setup?.lines);
  const status = String(setup?.status || 'running');
  if (status === 'done')
    return {
      status,
      lines,
      statusLine: 'Setup finished; checking the saved result.',
      question: 'Checking the saved result…',
      actions: []
    };
  if (status !== 'stopped') {
    const working = lines.find(line => line.state === 'working');
    return {
      status,
      lines,
      statusLine: working ? `Working on: ${working.name}` : 'Starting…',
      question: `Setting up ${subject}…`,
      actions: []
    };
  }
  const reason = String(setup?.stop_reason || 'failed');
  // Waiting at the hand-off, the steps here are the Home's: the song's are
  // the Home manager's suggestion, not unfinished work of this setup.
  const handoffAt = lines.findIndex(line => line.kind === 'handoff');
  const counted = reason === 'handoff_ready' && handoffAt >= 0 ? lines.slice(0, handoffAt) : lines;
  const finished = counted.filter(line => line.state === 'done').length;
  const progress =
    reason === 'handoff_ready' && counted.length && finished === counted.length
      ? ''
      : counted.length
        ? `${finished} of ${counted.length} steps finished. `
        : '';
  let sentence =
    (portfolio && PORTFOLIO_STOP_COPY[reason]) || SETUP_STOP_COPY[reason] || SETUP_STOP_COPY.failed;
  if (software) sentence = SOFTWARE_STOP_COPY[reason] || SOFTWARE_STOP_COPY.failed;
  if (structure) sentence = STRUCTURE_STOP_COPY[reason] || STRUCTURE_STOP_COPY.failed;
  if (inbox) sentence = INBOX_STOP_COPY[reason] || INBOX_STOP_COPY.failed;
  if (typeof sentence === 'function') sentence = sentence(subject, setup);
  const stopped = globalThis.OriFolderSetupVisual.stoppedRequirement(setup);
  if (stopped) sentence = `Stopped at ${stopped}. ${sentence}`;
  const actions = structure
    ? structureStoppedActions(reason)
    : software
      ? softwareStoppedActions(reason)
      : inbox
        ? inboxStoppedActions(reason)
        : stoppedActions(reason, setup || {}, subject);
  return {
    status,
    lines,
    statusLine: '',
    ask: stopAsk(reason, { software, structure, inbox }),
    question: `${progress}${sentence}`,
    // Remove is last, so the first-glance primary stays "finish it".
    actions: [...actions, REMOVE_SETUP]
  };
}

// REMOVE_SETUP closes a stopped setup for good: it leaves Needs you and nothing
// it created is undone. It opens a confirm first (removeConfirmView).
const REMOVE_SETUP = { id: 'remove', label: 'Remove', style: 'link', remove: true };

// What a finished plan line leaves behind, by line kind, for the confirm's
// "Kept:" sentence. Kinds that are settings of a step, not a thing, say nothing.
const KEPT_NOUNS = {
  workspace: 'the workspace',
  member: 'the workspaces',
  workspaces: 'the workspaces',
  group: 'the group',
  home: 'the Home',
  library: 'the library',
  folder: 'the folder link',
  agents: 'the agent',
  assistant: 'the agent',
  integration: 'the plugin',
  provider: 'the plugin',
  task: 'the first ticket'
};

// removeConfirmView is the card while the user is asked to confirm Remove: the
// question, what stays, how to start over, and Remove / Keep. It takes the view
// the offer would otherwise show and keeps all of it but the question and actions,
// so the drawer's card and Home's mission card draw the same block.
export function removeConfirmView(offer, view = {}) {
  const kept = [];
  setupLinesView(offer?.setup?.lines)
    .filter(line => line.state === 'done')
    .forEach(line => {
      const noun = KEPT_NOUNS[line.kind];
      if (noun && !kept.includes(noun)) kept.push(noun);
    });
  const keptLine = kept.length ? `Kept: ${kept.join(', ')}.` : 'Kept: nothing was created yet.';
  return {
    ...view,
    removing: true,
    question: `Remove this setup from Needs you? ${keptLine} Show the folder again to start over.`,
    reason: '',
    capabilityDetail: '',
    actions: [
      { id: 'remove-confirm', label: 'Remove', style: 'primary', removeConfirm: true },
      { id: 'remove-keep', label: 'Keep', style: 'outline', removeKeep: true }
    ]
  };
}

// confirmationSummary is the line under a plan's confirm button: what the click
// covers. Only a plan that installs a plugin says that it covers more than that.
export function confirmationSummary(plan) {
  const installs = (Array.isArray(plan?.lines) ? plan.lines : []).some(line =>
    ['integration', 'provider'].includes(line?.kind)
  );
  return installs
    ? 'Confirmation covers the whole setup above, not just plugin installation.'
    : 'Confirmation covers the whole setup above.';
}

// isInboxFolderOffer is an offer about an inbox folder (Downloads, Desktop,
// Documents and the like), which the host's own File Janitor setup answers.
export function isInboxFolderOffer(offer) {
  return (
    offer?.subject?.shape === 'inbox' &&
    offer?.subject?.is_root === true &&
    !offer?.capability &&
    !offer?.software &&
    !offer?.portfolio
  );
}

// A handoff carries references and explicit card edits, never display plans or
// paths. The server independently resolves the owner, event and held selection.
export function inboxPlacementRequest(offer, context, edits = {}) {
  const binding = offer?.placement_handoff;
  if (
    !isInboxFolderOffer(offer) ||
    !offer?.conversation_id ||
    offer.setup ||
    (!binding && offer.status !== 'pending') ||
    context?.conversationId !== offer.conversation_id ||
    context?.offerId !== offer.id ||
    context.pending ||
    !context.revision ||
    !context.observation?.id ||
    (binding && binding.revision !== context.revision)
  )
    return null;
  const digest = binding?.plan_digest || offer.plan?.digest;
  if (!digest) return null;
  const request = {
    offer_id: offer.id,
    conversation_id: offer.conversation_id,
    observation_id: context.observation.id,
    source_revision: context.revision,
    plan_digest: digest,
    monitoring: edits.monitoring === true
  };
  if (typeof edits.brief === 'string') request.brief = edits.brief;
  if (typeof edits.name === 'string') request.name = edits.name;
  return request;
}

const WORKSPACE_PAGE = /^\/workspaces\/[a-z0-9][a-z0-9-]*(?:\?panel=file-janitor)?$/;

// inboxRefusalView is the card of an inbox folder that cannot be hired for (FR16):
// "File Curator already tidies <folder>" with Open it, or the hire's headline with
// File Janitor's own reason and no primary. Null while the folder can be hired for.
function inboxRefusalView(offer, base, subject) {
  if (base.decided || offer.plan) return null;
  const reason = String(offer.setup_unavailable_reason || '');
  const message = String(offer.setup_unavailable_message || '').trim();
  if (reason === 'folder_tidied') {
    const route = String(offer.tidied?.route || '').trim();
    return {
      ...base,
      headline: segments(['File Curator already tidies ', { text: subject }]),
      question: offer.tidied?.name
        ? `${offer.tidied.name} already keeps this folder tidy, so nothing new is created.`
        : 'Another workspace already keeps this folder tidy, so nothing new is created.',
      reason: '',
      actions: WORKSPACE_PAGE.test(route)
        ? [{ id: 'open-tidied', label: 'Open it', style: 'primary', href: route }]
        : [],
      plan: null,
      hire: null,
      setup: null
    };
  }
  if (reason === 'root_refused') {
    return {
      ...base,
      headline: segments(['Hire File Curator for ', { text: subject }, ' (unavailable)']),
      question: message || 'Filing cannot use this folder. Nothing is created.',
      reason: '',
      actions: [],
      plan: null,
      hire: null,
      setup: null
    };
  }
  return null;
}

// homeUpgradeFirstView is a project card whose Home provider needs an update
// that a Home still on the installed release would block: Set up would stop at
// its first step, so the card names that Home and opens its upgrade review.
// Set up is offered again once the Home has moved.
function homeUpgradeFirstView(offer, view) {
  const home = offer.home_upgrade;
  return {
    ...view,
    question:
      String(offer.setup_unavailable_message || '').trim() ||
      `${homeUpgradeSubject(home)} still uses an older release of a plugin this setup needs. Upgrade that Home first; then Set up is offered here.`,
    capabilityDetail: '',
    actions: [
      homeUpgradeAction(home),
      ...(view.actions || []).filter(action => action.style !== 'primary')
    ]
  };
}

// inboxConfirmView is an inbox folder's hire card: Hire File Curator (or
// Assign it, when a saved File Curator exists), the one question, the plan's
// lines and Hire & build or Not now. It installs nothing and has no
// step-by-step journey, so there is no Adjust.
function inboxConfirmView(offer, base, subject) {
  if (offer.placement_handoff && offer.status !== 'resolved')
    return {
      ...base,
      headline: segments([{ text: subject }, ' has a workspace draft.']),
      question: 'Return to its current choices and reviewed setup. Opening it creates nothing.',
      reason: '',
      plan: null,
      hire: null,
      setup: null,
      resume: true,
      actions: [
        {
          id: 'placement-resume',
          label: 'Return to workspace draft',
          style: 'primary',
          placement: 'suggested'
        }
      ]
    };
  const run = offer.setup ? setupRunView(offer.setup, subject, { inbox: true }) : null;
  const planLines = !run ? setupLinesView(offer.plan?.lines) : [];
  const hasPlan = planLines.length > 0;
  const continuing = base.status === 'awaiting_outcome';
  const hire =
    hasPlan && (continuing || !base.decided)
      ? hireView(offer.plan, subject, { needs: offer.needs })
      : null;
  let actions = [];
  if (run) actions = run.actions;
  else if (hire && !base.decided)
    actions = [
      { id: 'setup', label: hire.confirmLabel, style: 'primary', oneCard: true },
      { id: 'no', label: 'Not now', style: 'outline', decision: 'no' }
    ];
  else if (hire && continuing)
    actions = [{ id: 'setup', label: hire.confirmLabel, style: 'primary', oneCard: true }];
  if (hire && !base.decided && offer.conversation_id && !offer.setup) {
    actions = [
      { id: 'place-review', label: 'Review setup', style: 'primary', placement: 'map' },
      {
        id: 'suggested-setup',
        label: 'Use automatic placement',
        style: 'outline',
        placement: 'suggested'
      },
      { id: 'no', label: 'Not now', style: 'outline', decision: 'no' }
    ];
  }
  // Another workspace already tidies this folder, or File Janitor will not take
  // it: the card says so, creates nothing, and offers the owner when there is one.
  const refusal = inboxRefusalView(offer, base, subject);
  if (refusal) return refusal;
  const lines = globalThis.OriFolderRecognitionLines;
  return {
    ...base,
    headline: hire
      ? hire.headline
      : segments([{ text: subject }, ' is a folder File Curator can tidy.']),
    question: run
      ? run.question
      : hasPlan
        ? `${subject} holds loose files rather than one project, so File Curator can keep it tidy.`
        : `Setting up ${subject} is unavailable right now.`,
    recognitionLine: run || !lines ? '' : lines.recognitionLine(offer.recognition),
    needsLine: '',
    capabilityDetail: '',
    reason: run ? '' : base.reason,
    actions,
    resume: continuing,
    plan: hasPlan ? { lines: planLines, digest: String(offer.plan?.digest || '') } : null,
    hire,
    setup: run
  };
}

// setupResultView reduces saved runs/receipts, including bounded Home project
// shortcuts. It owns no modal, lifecycle, polling or confirmation.
export function setupResultView(
  offer,
  { songs = [], total = 0, now = new Date(), toSetUp = 0, words = null } = {}
) {
  if (!offer) return { visible: false };
  const receipt = folderReceiptView(offer);
  // A settled offer may carry only its receipt. Without either a saved run
  // or a receipt there is nothing to show.
  if (!offer.setup && !receipt.visible) return { visible: false };
  const folder = String(offer.folder || '').trim() || 'this project';
  const subject = String(offer.subject?.name || '').trim() || folder;
  const software = Boolean(offer.software);
  const run = setupRunView(offer.setup, subject, {
    portfolio: Boolean(offer.portfolio),
    software,
    structure: Boolean(offerStructure(offer))
  });
  const steps = run.lines.length;
  const finished = run.lines.filter(line => line.state === 'done').length;
  if (receipt.visible) {
    // A resolved receipt does not repaint skipped/failed lines as successful.
    const settled = run.lines;
    const completed = settled.filter(line => line.state === 'done').length;
    // A hire ends on its agent at work: the look it started, or why it waits.
    const hired = receipt.hireLook?.visible ? offer.first_task : null;
    const agent = String(hired?.agent || '').trim();
    const done = {
      visible: true,
      phase: 'done',
      eyebrow: 'Setup ready',
      title: receipt.home ? `${receipt.homeName} is ready` : `${subject} is ready`,
      status: hired
        ? hired.state === 'finished'
          ? `${agent || 'Your agent'} finished the first look. Open the report to see what it found.`
          : hired.state === 'running'
            ? `${agent || 'Your agent'} is reading ${subject}, read-only. I'll tell you here when it has something.`
            : `Here is what I set up. ${String(hired.message || '').trim() || 'Its first look has not started.'}`
        : receipt.home
          ? 'Here is what I set up. Open a project from the library when you want to work on it.'
          : software
            ? 'Here is what I set up. Nothing in the project was run or changed, and the first assessment waits for you to start it.'
            : receipt.group
              ? 'Here is what I set up. Each workspace is linked to its own folder. Nothing was moved, copied or read, and no ticket was created.'
              : 'Here is what I set up. The first ticket starts when you open the workspace.',
      count: steps ? `${completed} of ${steps} steps finished` : '',
      lines: settled,
      profile: receipt.profile || null,
      receiptRows: receipt.rows,
      map: receipt.map || null,
      route: receipt.route,
      openLabel: receipt.openLabel,
      actions: []
    };
    // Projects the scan found and nobody has set up yet: the one next step is
    // putting them on the map, so that is the primary action and the song
    // shortcuts wait (folder-to-map-handoff FR-1, FR-5).
    const waiting = receipt.home ? Number(toSetUp) : 0;
    if (Number.isInteger(waiting) && waiting > 0) {
      return {
        ...done,
        status: homeWaitingNote(receipt.homeName, waiting),
        route: folderLandingRoute(receipt.homeID, receipt.route, waiting),
        libraryRoute: receipt.route,
        openLabel: `Put ${waiting} on the map`
      };
    }
    const picks = receipt.home ? recentSongs(songs) : [];
    if (!picks.length) return done;
    const library = plural(Math.max(Number(total) || 0, picks.length), 'song');
    return {
      ...done,
      title: 'Pick a song to start with',
      status: `${receipt.homeName} is ready with ${library}. These are the ones you saved most recently.`,
      songs: picks.map(row => {
        const name = String(row.name || '').trim() || 'This song';
        return {
          id: String(row.id),
          name,
          saved: lastSavedLabel(row.last_saved_at, now),
          facts: songFactsLabel(row.facts, words),
          // This screen follows a setup that recorded the Home's approval for
          // its shared assistant, so opening a song adds it.
          ariaLabel: libraryOpenAction({ ...row, name }, false, { state: 'on' }).ariaLabel
        };
      }),
      openLabel: `Browse all ${library}`
    };
  }
  const stopped = run.status === 'stopped';
  return {
    visible: true,
    phase: stopped ? 'stopped' : 'running',
    eyebrow: stopped ? 'Setup paused' : 'Your assistant is working',
    title: stopped ? `${subject} needs you` : `Setting up ${subject}`,
    // The count line already says how many steps finished.
    status: stopped ? run.question.replace(/^\d+ of \d+ steps finished\. /, '') : run.statusLine,
    count: steps ? `${finished} of ${steps} steps finished` : '',
    lines: run.lines,
    receiptRows: [],
    route: '',
    openLabel: '',
    // The pop-up has no place for Remove's confirm; the card does.
    actions: run.actions.filter(action => !action.remove)
  };
}

// finishedRunWorkspace is the project workspace a run this page followed made,
// once it has finished, so the Map draws it where its automatic layout puts
// it (nothing asks where it sits; the receipt's "On the Map" row offers
// Move). `followed` is the offer whose run this page saw going, `announced`
// the offers already handed on. '' when there is nothing to draw yet, or at
// all: a Home or group outcome is drawn by its own path.
export function finishedRunWorkspace(offer, { followed = '', announced = [] } = {}) {
  const id = String(offer?.id || '');
  if (!id || id !== followed || announced.includes(id)) return '';
  if (offer.status !== 'resolved' || offer.outcome?.kind !== 'project') return '';
  return String(offer.outcome.workspace_id || '').trim();
}

// Display-only canonical disclosure. The browser never sends this name or any
// witness fields as a destination; confirmation sends the plan digest only.
export function folderSetupDestinationLabel(offer) {
  const destination =
    offer?.status === 'resolved' && offer?.outcome?.parent
      ? offer.outcome.parent
      : offer?.setup
        ? offer.setup.destination || offer.destination
        : offer?.destination || offer?.plan?.destination;
  if (!destination) return '';
  if (destination.status === 'standalone') return 'Separate project without a parent Home.';
  const name = String(destination.name || '').trim();
  if (!name || !['existing', 'new'].includes(destination.status)) return '';
  const operation =
    offer?.operation === 'link_supporting_folder'
      ? 'supporting folder'
      : offer?.portfolio
        ? 'collection in its library'
        : 'separate project';
  const kind =
    destination.kind === 'project' ? 'Project' : destination.kind === 'group' ? 'Group' : 'Home';
  return `Destination: ${destination.status === 'new' ? 'new ' : ''}${kind} “${name}” · ${operation}.`;
}

// A reviewed capability rides the same result card. With a plan from the server
// the card is the one consent: Set up runs the whole setup on the server and
// Adjust… opens the step-by-step journey. Without one it opens the existing
// install → project-setup journey. It never uses the blank-workspace creator.
// A plan that names a hire is shown as one: Hire and build, Not now, and Adjust
// beside the plan's lines.
function capabilityConfirmView(offer, base, subject) {
  const capability = offer.capability;
  const portfolio = offer.portfolio;
  // A collection rides the same one-consent plan and run as a single project.
  const run = offer.setup
    ? setupRunView(offer.setup, subject, { portfolio: Boolean(portfolio) })
    : null;
  const planLines = !run ? setupLinesView(offer.plan?.lines) : [];
  const hasPlan = planLines.length > 0;
  const continuing = base.status === 'awaiting_outcome';
  // A single song is its Home's: this card sets up the Home (or, with the Home
  // ready, only leads there), and the hire is the Home manager's suggestion.
  const handoff = !run && handoffLineParts(offer.plan?.lines);
  const hire =
    hasPlan && !portfolio && !handoff && (continuing || !base.decided)
      ? hireView(offer.plan, subject, { needs: offer.needs })
      : null;
  const suggestedIn = handoff && !base.decided ? homeSuggestionLink(offer.plan) : null;
  if (suggestedIn)
    return {
      ...base,
      headline: segments([{ text: subject }, ' belongs in ', { text: suggestedIn.name }]),
      question: `${handoff.manager} there suggests opening it, with its own assistant. Nothing is set up here.`,
      recognitionLine: '',
      needsLine: '',
      capabilityDetail: '',
      reason: '',
      actions: [
        goToHomeAction(suggestedIn),
        { id: 'no', label: 'Not now', style: 'outline', decision: 'no' }
      ],
      resume: false,
      plan: null,
      hire: null,
      setup: null
    };
  const decline = {
    id: 'no',
    label: String(capability.decline_label || 'No thanks'),
    style: 'outline',
    decision: 'no'
  };
  const later = { id: 'later', label: 'Later', style: 'link', decision: 'later' };
  let actions;
  if (run) actions = run.actions;
  else if (continuing && hasPlan)
    // Adjust… was pressed earlier: the one-click plan stays, beside the journey.
    actions = [
      { id: 'setup', label: hire ? hire.confirmLabel : 'Set up', style: 'primary', oneCard: true },
      { id: 'resume', label: 'Continue setup', style: 'outline', journey: true }
    ];
  else if (continuing)
    actions = [{ id: 'resume', label: 'Continue setup', style: 'primary', journey: true }];
  else if (base.decided) actions = [];
  else if (hire) {
    actions = [
      { id: 'setup', label: hire.confirmLabel, style: 'primary', oneCard: true },
      { id: 'no', label: 'Not now', style: 'outline', decision: 'no' }
    ];
    hire.adjust = { id: 'adjust', label: 'Adjust', style: 'link', journey: true };
  } else if (hasPlan)
    actions = [
      {
        id: 'setup',
        // The plan above says what happens, so the button is the plain verb;
        // a single song's names the Home it sets up.
        label: handoffFirstPressLabel(offer.plan) || 'Set up',
        style: 'primary',
        oneCard: true
      },
      {
        id: 'adjust',
        label: 'Adjust…',
        style: 'outline',
        ...(portfolio && offer.structure ? { adjustStructure: true } : { journey: true })
      },
      decline,
      later
    ];
  else
    actions = [
      {
        id: 'setup',
        label: String(capability.accept_label || 'Set up'),
        style: 'primary',
        journey: true
      },
      decline,
      later
    ];
  const headline =
    offer.structure?.recommendation && !run
      ? segments([String(offer.structure.recommendation.evidence || '')])
      : hire
        ? hire.headline
        : portfolio
          ? segments([{ text: subject }, ` has ${portfolio.projects} music projects.`])
          : segments([{ text: subject }, ` looks like a ${capability.recognized} project.`]);
  let question = portfolio
    ? String(capability.question || `Set up a ${capability.workspace}?`)
    : handoff
      ? `Set up ${handoffNames(offer.plan).home || 'its Home'} for ${subject}?`
      : `Set up ${subject} as a ${capability.workspace}?`;
  if (hasPlan) question += ' Here is everything Set up will do:';
  // A hire asks its one question in its own field; this line says what the
  // folder was recognized as.
  if (hire) question = `${subject} looks like a ${capability.recognized} project.`;
  if (run) question = run.question;
  else if (capability.revived)
    question = `You said no before, but this is a whole collection now. ${question}`;
  const destination = folderSetupDestinationLabel(offer);
  if (destination) question += ` ${destination}`;
  // A collection listed in its Home can still be made a plain group with a
  // workspace per folder: the other choice of the same proposal. On Home it is
  // one click; in a conversation it opens that review's own Adjust sheet.
  if (
    !run &&
    base.status === 'pending' &&
    offer.structure?.version === 1 &&
    offer.structure.group?.type === 'library'
  )
    actions = [
      ...actions,
      {
        id: 'group',
        label: offer.conversation_id ? 'Make a group instead…' : 'Make a group instead',
        style: 'link',
        structureGroup: true
      }
    ];
  const lines = globalThis.OriFolderRecognitionLines;
  return {
    ...base,
    headline,
    question,
    // What Ori recognized, and what the plan needs, before the plan: the lines
    // a build that attached this folder says, in the same words.
    recognitionLine: run || !lines ? '' : lines.recognitionLine(offer.recognition),
    needsLine: hasPlan && lines ? lines.needsLine(offer.needs) : '',
    // The plan lists every consequence, so the pre-setup install promise would
    // only repeat it; a run shows its own progress instead.
    capabilityDetail: run
      ? ''
      : portfolio && offer.structure?.recommendation?.limitation
        ? String(offer.structure.recommendation.limitation)
        : hasPlan
          ? ''
          : String(capability.integration || ''),
    reason: run ? '' : String(capability.evidence || base.reason),
    actions,
    resume: continuing,
    plan: hasPlan
      ? {
          // A single song's lines here end at its hand-off: the rest is the
          // Home manager's suggestion.
          lines: handoff
            ? planLines.slice(0, planLines.findIndex(line => line.kind === 'handoff') + 1)
            : planLines,
          digest: String(offer.plan?.digest || '')
        }
      : null,
    hire,
    setup: run
  };
}

// offerStructure is the group an offer proposes for a folder of several
// projects, or null: for a single folder, and for a collection the user turned
// into the Home-plus-library listing in Adjust, which is the earlier card.
export function offerStructure(offer) {
  const structure = offer?.structure;
  return (structure?.version === 1 &&
    ['home', 'group'].includes(structure.group?.type) &&
    Array.isArray(structure.members)) ||
    arrangedStructure(offer)
    ? structure
    : null;
}

// arrangedStructure is a saved arrangement's exact selection (version 2): a new
// plain group of the folders that arrangement chose. It has no Adjust; a change
// is a revised arrangement, never an edit of this review.
export function arrangedStructure(offer) {
  const structure = offer?.structure;
  const binding = structure?.arrangement;
  return structure?.version === 2 &&
    structure.group?.type === 'group' &&
    Array.isArray(structure.members) &&
    structure.members.length > 0 &&
    binding &&
    typeof binding.record_id === 'string' &&
    binding.record_id &&
    Number.isSafeInteger(binding.record_revision) &&
    binding.record_revision >= 1 &&
    Number.isSafeInteger(binding.operation) &&
    binding.operation >= 0
    ? structure
    : null;
}

// structureCounts words what the folder holds from the host's own labels: the
// projects by their shared type label when they have one, then the rest.
export function structureCounts(structure) {
  const members = structure.members || [];
  const projects = members.filter(member => member.project);
  const others = members.length - projects.length;
  const labels = new Set(projects.map(member => String(member.type_label || '').trim()));
  const label = labels.size === 1 ? [...labels][0] : '';
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const parts = [];
  if (projects.length)
    parts.push(
      label
        ? count(projects.length, `${label} folder`, `${label} folders`)
        : count(projects.length, 'project folder', 'project folders')
    );
  if (others) parts.push(count(others, 'other folder', 'other folders'));
  return parts.join(' and ');
}

// capabilityHiddenView is the line a waiting card shows for the kind of work it
// does not lead with because the user said no to it: "<integration> setup
// hidden since Oct 6", with Show. Only the host's closed fields make one.
export function capabilityHiddenView(offer) {
  const hidden = offer?.capability_hidden;
  const domain = String(hidden?.domain || '');
  const label = String(hidden?.label || '').trim();
  if (!['pending', 'later'].includes(offer?.status) || !/^[a-z0-9_]{1,64}$/.test(domain) || !label)
    return { visible: false, text: '', domain: '' };
  return { visible: true, text: `${label} hidden since ${shortDate(hidden.at)}`, domain };
}

// A proposed group rides the same result card as every other offer: one
// question, the member workspaces, and the plan once the server has one. What
// the proposal goes without is said, and never removes Set up. An earlier No
// thanks on the folder stands where Set up would, with Ask again.
function structureOfferView(offer, base, subject) {
  const structure = offerStructure(offer);
  const proposal = proposalView(structureOption(structure));
  const count = proposal.members.length;
  const workspaces = `${count} workspace${count === 1 ? '' : 's'}`;
  const group = String(structure.group.name || '').trim();
  const run = offer.setup ? setupRunView(offer.setup, subject, { structure: true }) : null;
  const planLines = !run ? setupLinesView(offer.plan?.lines) : [];
  const hasPlan = planLines.length > 0;
  const arranged = Boolean(arrangedStructure(offer));
  const folder = String(structure.folder || subject).trim();
  let question = arranged
    ? `Set up the group ${group} with ${count} plain workspace${count === 1 ? '' : 's'} from your saved arrangement?`
    : structure.group.destination_state === 'existing'
      ? `Add ${workspaces} to your ${group}?`
      : structure.group.type === 'home'
        ? `Set up ${group} with ${workspaces}?`
        : `Set up ${folder} as a group?`;
  if (hasPlan) question += ' Here is everything Set up will do:';
  if (run) question = run.question;
  let actions = [];
  if (run) actions = run.actions;
  else if (!base.decided) {
    const key = String(offer.declined?.folder_key || '');
    if (/^[0-9a-f]{64}$/.test(key))
      actions.push({
        id: 'ask',
        label: declinedLine(offer.declined, folder),
        style: 'outline',
        forget: { folder_key: key }
      });
    else if (hasPlan)
      actions.push({ id: 'setup', label: 'Set up', style: 'primary', oneCard: true });
    if (!arranged)
      actions.push({ id: 'adjust', label: 'Adjust…', style: 'outline', adjustStructure: true });
    // On Home the proposal can be declined or put off; in a conversation its
    // review is closed with Keep chatting instead.
    actions.push(
      { id: 'no', label: 'No thanks', style: 'outline', decision: 'no' },
      { id: 'later', label: 'Later', style: 'link', decision: 'later' }
    );
  }
  return {
    ...base,
    headline: arranged
      ? segments([
          { text: String(structure.folder || subject) },
          `: ${count} selected folder${count === 1 ? '' : 's'} from a saved arrangement.`
        ])
      : segments([
          { text: String(structure.folder || subject) },
          ` has ${structureCounts(structure)}.`
        ]),
    question,
    // What the proposal goes without is said once: by the proposal card's own
    // notes, and by the plan's lines once there is a plan. A proposal with no
    // plan says the one thing that stops it.
    capabilityDetail:
      arranged && !run && !base.decided
        ? `Only these folders are set up; other folders here stay as they are. To change the selection or names, ask the assistant for a revised arrangement.${offer.setup_unavailable_reason ? ' Set up is not available for this group right now.' : ''}`
        : hasPlan || run || base.decided
          ? ''
          : offer.setup_unavailable_reason === 'name_taken'
            ? `The name ${group} is not one a group can have. Choose another in Adjust.`
            : offer.setup_unavailable_reason
              ? 'Set up is not available for this proposal right now. You can adjust it or keep chatting.'
              : '',
    reason: run ? '' : base.reason,
    actions,
    resume: base.status === 'awaiting_outcome',
    plan: hasPlan ? { lines: planLines, digest: String(offer.plan?.digest || '') } : null,
    setup: run,
    structured: true,
    // The plan names the group, every workspace and what is unavailable, so
    // with a plan (or a run of it) the proposal card would only repeat it.
    // Under the card's question it does not ask that question again.
    structure:
      hasPlan || run || base.decided
        ? null
        : arranged
          ? proposal
          : { ...proposal, ariaLabel: proposal.label, label: '' }
  };
}

// A missing Home may have a compiled guided continuation. Use only the
// host's matching capability and blocker; a marker/name is never a quest.
export function blockedFolderSetupAction(offer) {
  const capability = offer?.capability;
  const key = offer?.destination_blocker?.integration_key;
  if (
    offer?.status !== 'pending' ||
    offer.needs_pick ||
    offer.destination_status !== 'unavailable' ||
    !key ||
    capability?.setup_source !== 'host' ||
    capability.setup_quest_id !== `install_${key}`
  )
    return null;
  const href = setupQuestActionURL({
    type: 'open_setup_quest',
    arguments: { source: 'host', quest_id: capability.setup_quest_id }
  });
  return href
    ? { id: 'requirements', label: 'Open Guided Setup', style: 'primary', href, newTab: true }
    : null;
}

// folderOfferView is the whole render decision for one offer (FR22). Every
// string comes from the verdict and the server's counts and names.
// options.confirm ('project' or 'tidy') shows the plan card for a mixed or
// ambiguous offer instead of its question. The reason line remains present.
// folderOfferView is the card for an offer. A folder that holds a project beside
// loose files has two hires; the host chose which leads, so the leading card
// carries its reason under "Why this suggestion?" and every undecided card
// carries one link to the other hire (folder-inbox-hire FR12, FR13). Following
// the link reviews the other hire in place; nothing is created.
export function folderOfferView(offer, options = {}) {
  const view = folderOfferViewWithoutLead(offer, options);
  const homeTeam = offer?.home_staffing || offer?.plan?.home_staffing;
  if (homeTeam && !offer?.setup && homeTeam.state !== 'ready') {
    view.actions = (view.actions || []).map(action =>
      action.oneCard || action.id === 'setup'
        ? { ...action, disabled: true, label: 'Choose the Home team first' }
        : action
    );
  }
  const homeID = folderHomeMapTarget(offer);
  if (view.visible && homeID && offer.setup?.status !== 'running') {
    view.actions = [
      ...(view.actions || []),
      { id: 'show-home-map', label: 'Show on map', style: 'link', homeMap: 'show', homeID },
      { id: 'move-home-map', label: 'Move group', style: 'link', homeMap: 'move', homeID }
    ];
  }
  // Remove asked, and the card still offers it: the confirm replaces the actions.
  // A card that moved on (the run restarted) simply shows itself again.
  if (options?.confirm === 'remove' && view.visible && (view.actions || []).some(a => a.remove))
    return removeConfirmView(offer, view);
  const lead = offer?.lead;
  if (!view?.visible || !lead || view.decided || offer.status !== 'pending') return view;
  const id = String(lead.alternative_id || '').trim();
  const label = String(lead.alternative_label || '').trim();
  if (!id || !label) return view;
  return {
    ...view,
    leadReason: lead.leading === true ? String(lead.reason || '').trim() : '',
    actions: [
      ...(view.actions || []),
      { id: 'lead-swap', label: `Or: ${label}`, style: 'link', swapCandidate: id }
    ]
  };
}

function folderOfferViewWithoutLead(offer, options = {}) {
  if (!offer || typeof offer !== 'object') return { visible: false };
  const verdict = String(offer.verdict || '').trim();
  const folder = String(offer.folder || '').trim() || 'that folder';
  const subject = String(offer.subject?.name || '').trim() || folder;
  const status = String(offer.status || '').trim();
  const reason = String(offer.reason || '').trim();
  const remember = offer.remember === true;
  const decided = status !== 'pending' && status !== 'closed';
  // Which plan is being confirmed on the card: 'project' or 'tidy', or ''.
  const requested =
    options?.confirm === true || options?.confirmProject === true
      ? 'project'
      : String(options?.confirm || '');
  const confirm = decided ? '' : requested;
  const base = {
    visible: true,
    verdict,
    status,
    reason,
    decided,
    confirming: false,
    needsPick: offer.needs_pick === true,
    needsPickReason: offer.needs_pick_reason || 'lost'
  };
  const structured = Boolean(offerStructure(offer)) && verdict === 'project';
  const view = structured
    ? structureOfferView(offer, base, subject)
    : verdictView(offer, base, { verdict, folder, subject, remember, confirm });
  if (
    !structured &&
    status === 'awaiting_outcome' &&
    offer?.capability &&
    (!offer.portfolio || view.plan) &&
    !view.setup
  ) {
    if (view.plan) {
      view.question =
        'Project setup has not finished. Set up does what is left in one go, or continue step by step. Here is what is left:';
      view.capabilityDetail = '';
    } else {
      view.question = 'Project setup has not finished. Continue to review its current steps.';
      view.capabilityDetail =
        'Opening setup checks its current steps; it does not by itself create another workspace or enable live project control.';
    }
  }
  if (
    status === 'resolved' &&
    ['project', 'home', 'group'].includes(offer?.outcome?.kind) &&
    folderReceiptView(offer).visible
  ) {
    view.question = workspaceGoneView(offer)
      ? 'What the setup made, before it was deleted:'
      : "Here's what I set up:";
    view.reason = '';
    view.capabilityDetail = ''; // the pre-setup install promise is no longer true
  }
  // Only the server decides whether a review's folder can still be used.
  // Time passing or a restart alone does not invalidate a saved review.
  if (
    view.visible &&
    status === 'pending' &&
    !offer.setup &&
    offer.structure?.group?.type === 'library' &&
    /^[0-9a-f]{64}$/.test(offer.declined?.folder_key || '')
  ) {
    return {
      ...view,
      plan: null,
      readiness: null,
      prerequisites: [],
      question: declinedLine(offer.declined, subject),
      actions: [
        {
          id: 'ask',
          label: 'Ask again',
          style: 'outline',
          forget: { folder_key: offer.declined.folder_key }
        }
      ]
    };
  }
  if (view.visible && ['changed', 'unavailable'].includes(offer.destination_status)) {
    const destination = folderSetupDestinationLabel(offer);
    // A blocked Home must not strand the user's manual fallback. This action
    // requests a fresh, conversation-bound plain-group review; it cannot set up
    // the unavailable destination or execute the previous plan.
    const plainReview =
      offer.conversation_id &&
      status === 'pending' &&
      !view.needsPick &&
      offer.structure?.version === 1 &&
      offer.structure.group?.type === 'library';
    const guided = blockedFolderSetupAction(offer);
    const repairable =
      guided ||
      (plainReview &&
        offer.prerequisites_available &&
        offer.destination_blocker?.home_provider_key);
    if (view.needsPick)
      return { ...lostFolderSetupView(view, subject), resume: status === 'awaiting_outcome' };
    return {
      ...view,
      plan: null,
      actions: repairable
        ? [
            ...(offer.prerequisites_available ? [] : [guided]),
            ...(offer.candidate_id && offer.conversation_id && !offer.setup
              ? [{ id: 'recheck', label: 'Check again', style: 'outline', recheck: true }]
              : []),
            ...(plainReview
              ? [
                  {
                    id: 'group',
                    label: 'Review plain group instead…',
                    style: 'link',
                    structureGroup: true
                  }
                ]
              : [])
          ]
        : [
            ...(offer.candidate_id && offer.conversation_id && !offer.setup
              ? [
                  {
                    id: 'recheck',
                    label: 'Review changed destination',
                    style: 'primary',
                    recheck: true
                  }
                ]
              : []),
            ...(plainReview
              ? [
                  {
                    id: 'group',
                    label: 'Review plain group instead…',
                    style: 'link',
                    structureGroup: true
                  }
                ]
              : [])
          ],
      question: repairable
        ? offer.prerequisites_available
          ? 'Install the required Ori plugins below. Each has its own review and confirmation. This does not create a workspace or start an agent; your folder and draft stay here.'
          : 'The required Home is not ready. Open Guided Setup in a separate tab to review its prerequisites, then return and check again. Opening it does not confirm installation or folder setup. Your draft stays here.'
        : `${destination ? `${destination} ` : ''}${
            offer.destination_status === 'changed'
              ? 'The reviewed destination has changed.'
              : 'The reviewed destination is unavailable.'
          } Use Review workspace setup to refresh the review. Your draft is unchanged.`
    };
  }
  if (view.visible && view.needsPick && status === 'awaiting_outcome') {
    return {
      ...lostFolderSetupView(view, subject),
      // A confirmed setup whose folder was moved, replaced or no longer held
      // must still draw its way back; a decided card shows actions only then.
      resume: true
    };
  }
  if (view.visible && view.needsPick && !view.decided) return repickView(view, subject);
  if (view.visible && offer.software && (status === 'pending' || status === 'awaiting_outcome')) {
    const software = softwareOfferView(
      offer,
      { ...enclosingView(offer, view), softwareAdjusting: options?.softwareAdjusting === true },
      { subject, folder }
    );
    // A confirmed setup that has not finished still has something to press
    // (Continue, Try again, Review again): the card draws a decided offer's
    // actions only when it is marked as one to carry on with.
    return reviewedModelActions(
      offer,
      status === 'awaiting_outcome' ? { ...software, resume: true } : software
    );
  }
  if (view.visible && !view.decided) {
    enclosingView(offer, view);
    if (view.enclosing && !view.capabilityDetail) view.capabilityDetail = view.enclosing;
  }
  if (
    view.visible &&
    status === 'pending' &&
    !structured &&
    !view.setup &&
    !view.plan &&
    offer.setup_unavailable_reason === 'home_upgrade_required' &&
    offer.home_upgrade
  )
    return homeUpgradeFirstView(offer, view);
  if (view.visible && !structured && !view.setup && !view.plan && offer.setup_unavailable_reason) {
    const reasons = {
      integration_unavailable: 'integration readiness could not be verified',
      home_provider_unavailable: 'Home-provider readiness could not be verified',
      home_upgrade_required: 'a Home must be upgraded from its own page first',
      destination_unavailable: 'the destination could not be verified',
      setup_unavailable: 'its prerequisites could not be verified'
    };
    view.capabilityDetail = `One-click setup is unavailable: ${reasons[offer.setup_unavailable_reason] || reasons.setup_unavailable}. Step-by-step setup still requires its own review and confirmation.`;
  }
  if (view.visible && status === 'pending' && offer.operation === 'link_supporting_folder') {
    return {
      ...view,
      question: `Link ${subject} as a supporting folder? ${folderSetupDestinationLabel(offer)} This grants read access to this folder only. The primary project entry, blueprint, mode, agents and tickets stay unchanged.`,
      capabilityDetail: '',
      plan: null,
      actions: offer.create_available
        ? [
            {
              id: 'setup',
              label: 'Link supporting folder',
              style: 'primary',
              decision: 'yes',
              choice: 'project',
              create: true
            }
          ]
        : []
    };
  }
  if (view.plan && !view.setup)
    view.actions = view.actions.map(action =>
      action.oneCard
        ? {
            ...action,
            label: globalThis.OriFolderSetupVisual.requirementsActionLabel(offer.plan, action.label)
          }
        : action
    );
  return reviewedModelActions(offer, view);
}

function reviewedModelActions(offer, view) {
  const status = String(offer?.status || '');
  if (
    view.plan &&
    !view.setup &&
    !offer.setup &&
    (status === 'pending' || status === 'awaiting_outcome')
  ) {
    const model = globalThis.OriFolderSetupVisual.modelRequirementView(offer.plan?.visual?.model);
    if (model?.state === 'missing') {
      view.actions = view.actions.filter(action => !action.oneCard);
      if (model.settings)
        view.actions.unshift({
          id: 'model',
          label: 'Configure project model',
          style: 'primary',
          href: model.settings,
          newTab: true
        });
    }
    // A plan whose model is not needed has nothing to check again.
    if (
      model &&
      model.state !== 'not_needed' &&
      status === 'pending' &&
      offer.conversation_id &&
      offer.candidate_id
    )
      view.actions.push({ id: 'recheck', label: 'Check again', style: 'outline', recheck: true });
  }
  return view;
}

// enclosingView adds, to any undecided card, that the folder sits inside a
// larger repository. The server found that by checking for a marker's name
// above the selection; it read nothing there, and only the user choosing that
// folder lets Ori look at it.
function enclosingView(offer, view) {
  const name = String(offer?.enclosing?.name || '').trim();
  const levels = Number(offer?.enclosing?.levels) || 0;
  if (!name || levels < 1) return view;
  const where = levels === 1 ? 'the folder above it' : `${levels} folders up`;
  view.enclosing = `This folder is inside the repository ${name} (${where}). To set up the whole project, show me ${name} instead.`;
  if (!(view.actions || []).some(action => action.open))
    view.actions = [
      ...(view.actions || []),
      { id: 'enclosing', label: `Show me ${name} instead`, style: 'link', open: true }
    ];
  return view;
}

// softwareRecognizedNote says what marked a folder as a software project. The
// scan read names only, and the note says so.
function softwareRecognizedNote(software) {
  const marker = String(software?.marker || '').trim();
  const from = marker && marker.toLowerCase() !== 'git repository' ? `its ${marker}` : '';
  let note;
  switch (String(software?.repository || '')) {
    case 'directory':
      note = `Recognized from ${from ? `${from} and its` : 'its'} Git repository.`;
      break;
    case 'file':
      note = `Recognized from ${from || 'its Git marker'}. It is a linked Git checkout (a worktree or submodule).`;
      break;
    default:
      note = `Recognized from ${from || 'its project files'}. It is not under Git.`;
  }
  return `${note} Nothing in it was opened.`;
}

// softwareOfferView is the pending card for a recognized software project. It
// replaces the plan with a question when several projects were found and the
// user has not said which, and with the workspace to open when one already
// covers this exact folder. Ori never guesses among projects and never sets up
// a second workspace for the same folder.
export function softwareOfferView(offer, view, { subject, folder }) {
  // Only the server says a folder is a software project.
  if (!offer?.software || typeof offer.software !== 'object') return view;
  const software = offer.software;
  const enclosing = view.enclosing || '';
  // A setup that is running, or stopped, is shown as its run: the lines with a
  // state each, and what the user can do about a stop.
  if (offer.setup && typeof offer.setup === 'object') {
    const run = setupRunView(offer.setup, subject, { software: true });
    return {
      ...view,
      confirming: false,
      headline: segments(['Setting up ', { text: subject }, '.']),
      question: run.question,
      reason: '',
      capabilityDetail: '',
      evidence: [],
      prerequisites: [],
      plan: null,
      setup: run,
      actions: run.actions
    };
  }
  // The yes has been given once a setup was confirmed; a plan drawn again after
  // a stop is confirmed or left, not declined.
  const decline = view.decided
    ? []
    : [
        { id: 'no', label: 'Not this one', style: 'outline', decision: 'no' },
        { id: 'later', label: 'Later', style: 'link', decision: 'later' }
      ];
  const candidates = (Array.isArray(software.candidates) ? software.candidates : []).filter(
    candidate =>
      candidate && String(candidate.id || '').trim() && String(candidate.name || '').trim()
  );
  if (software.needs_candidate === true && candidates.length > 1) {
    return {
      ...view,
      confirming: false,
      plan: null,
      headline: segments([
        { text: folder },
        ` holds ${plural(candidates.length, 'software project')}.`
      ]),
      question:
        'Which one do you want to set up? Nothing is set up until you choose, and the others stay as they are.',
      capabilityDetail: enclosing,
      actions: [
        ...candidates.map((candidate, index) => ({
          id: `candidate-${index}`,
          label: candidate.marker
            ? `${String(candidate.name).trim()} · ${String(candidate.marker).trim()}`
            : String(candidate.name).trim(),
          style: 'outline',
          candidate: String(candidate.id).trim()
        })),
        { id: 'later', label: 'Later', style: 'link', decision: 'later' }
      ]
    };
  }
  if (software.needs_candidate === true) {
    // The server says a choice is owed but sent nothing usable to choose from.
    // No setup is offered on a guess; showing the folder again lists them.
    return {
      ...view,
      confirming: false,
      plan: null,
      headline: segments([{ text: folder }, ' holds more than one software project.']),
      question:
        'I could not list them here. Show me the folder again, or show me the one project you want.',
      capabilityDetail: enclosing,
      actions: [
        { id: 'another', label: 'Show another folder', style: 'outline', open: true },
        { id: 'later', label: 'Later', style: 'link', decision: 'later' }
      ]
    };
  }
  const listed = Array.isArray(software.existing) ? software.existing : [];
  const existing = listed.filter(
    project =>
      project &&
      String(project.name || '').trim() &&
      String(project.route || '').startsWith('/workspaces/')
  );
  // One workspace linked to the folder some other way can be completed by a
  // review. One already set up for it, one made for a folder since replaced,
  // or several, are only ever opened.
  const completable =
    existing.length === 1 &&
    listed.length === 1 &&
    existing[0].software !== true &&
    existing[0].replaced !== true
      ? existing[0]
      : null;
  if (existing.length && !completable) {
    const first = existing[0];
    const name = String(first.name).trim();
    let question;
    if (existing.length > 1)
      question = 'Open the one you want. I will not set up another for the same folder.';
    else if (first.replaced === true)
      question = `${name} was set up for a folder that used to be at this place. The folder here now is a different one, so I have not connected them. Open ${name} to look at it.`;
    else question = `It is set up as ${name}. Open it instead of setting up another.`;
    return {
      ...view,
      confirming: false,
      plan: null,
      headline:
        existing.length > 1
          ? segments([{ text: subject }, ` already has ${existing.length} workspaces.`])
          : segments([{ text: subject }, ' already has a workspace.']),
      question,
      capabilityDetail: enclosing,
      actions: [
        ...existing.map((project, index) => ({
          id: `open-existing-${index}`,
          label: `Open ${String(project.name).trim()}`,
          style: index === 0 ? 'primary' : 'outline',
          href: String(project.route)
        })),
        ...decline
      ]
    };
  }
  // A workspace the server reported but this page cannot link to is still a
  // workspace: no second one is offered.
  if (software.existing_unavailable === true || (listed.length && !completable)) {
    return {
      ...view,
      confirming: false,
      plan: null,
      question:
        'I could not check whether this folder already has a workspace, so I will not set up another. Try again in a moment.',
      capabilityDetail: enclosing,
      actions: decline
    };
  }

  // The reviewed setup. A software project is never set up by a bare yes: the
  // card first offers to look at it, then shows what it read and everything
  // Set up will do, and only that plan is confirmed.
  const recognized = softwareRecognizedNote(software);
  const openExisting = completable
    ? [
        {
          id: 'open-existing-0',
          label: `Open ${String(completable.name).trim()}`,
          style: 'outline',
          href: String(completable.route)
        }
      ]
    : [];
  // The way to the enclosing repository, when the card found one, stays on
  // offer through the review.
  const elsewhere = (view.actions || []).filter(action => action.id === 'enclosing');
  const reviewAction = (label, style) => ({ id: 'review', label, style, softwareReview: true });
  const review = software.review && typeof software.review === 'object' ? software.review : null;
  if (!review || !String(review.evidence_revision || '').trim()) {
    const already = completable
      ? `${subject} is already linked to your workspace ${String(completable.name).trim()}. A review can complete that workspace for software work instead of making another. `
      : '';
    // The headline names the one project the card is about, whatever kind of
    // folder it was found in.
    const marker = String(software.marker || '').trim();
    return {
      ...view,
      confirming: false,
      plan: null,
      headline: segments([
        { text: subject },
        marker ? ` looks like a ${marker}.` : ' looks like a software project.'
      ]),
      question: `${already}Want me to look at how ${subject} is set up? Review setup reads its README, instructions and build files to suggest a setup. Nothing is run, and nothing in the folder is changed.`,
      capabilityDetail: enclosing ? `${recognized} ${enclosing}` : recognized,
      actions: [reviewAction('Review setup', 'primary'), ...openExisting, ...elsewhere, ...decline]
    };
  }
  const evidence = softwareEvidenceLines(review);
  const planLines = setupLinesView(offer.plan?.lines);
  const prerequisites = softwarePrerequisiteRows(offer.plan?.prerequisites);
  const reviewed = {
    ...view,
    confirming: false,
    headline: segments(['Here is what I found in ', { text: subject }, '.']),
    capabilityDetail: enclosing,
    evidence,
    prerequisites: planLines.length ? prerequisites : [],
    plan: planLines.length ? { lines: planLines, digest: String(offer.plan?.digest || '') } : null
  };
  if (!planLines.length) {
    const reasons = {
      project_exists:
        'This folder already has a workspace that I cannot complete from here. Open it instead.',
      assistant_unavailable:
        'The Code project blueprint or its assistant is not available, so I cannot plan this setup.'
    };
    return {
      ...reviewed,
      question:
        reasons[offer.setup_unavailable_reason] ||
        'I could not plan this setup just now. Review again in a moment.',
      actions: [reviewAction('Review again', 'outline'), ...openExisting, ...decline]
    };
  }
  if (view.softwareAdjusting === true) {
    return {
      ...reviewed,
      adjusting: true,
      question: 'Change the names this setup will use. Nothing is created until you press Set up.',
      actions: [
        { id: 'save-names', label: 'Save names', style: 'primary', softwareSave: true },
        { id: 'cancel-names', label: 'Cancel', style: 'link', softwareCancel: true }
      ]
    };
  }
  const workspace = `${String(offer.blueprint_label || 'Code project').trim()} workspace`;
  const available = software.setup_available === true;
  const hire = available ? hireView(offer.plan, subject) : null;
  if (hire) {
    // The reviewed plan as a hire: who is hired, the one question, what was
    // read, and the plan's lines under their heading with Adjust beside it.
    hire.adjust = { id: 'adjust', label: 'Adjust', style: 'link', softwareAdjust: true };
    return {
      ...reviewed,
      headline: hire.headline,
      question: completable
        ? `This completes your workspace ${String(completable.name).trim()}. What I read in ${subject}:`
        : `What I read in ${subject}:`,
      hire,
      actions: [
        { id: 'setup', label: hire.confirmLabel, style: 'primary', oneCard: true },
        ...(view.decided ? [] : [{ id: 'no', label: 'Not now', style: 'outline', decision: 'no' }]),
        reviewAction('Review again', 'link'),
        ...openExisting,
        ...elsewhere
      ]
    };
  }
  let question = completable
    ? `Complete your workspace ${String(completable.name).trim()} for ${subject}? Here is everything Set up will do:`
    : `Set up ${subject} as a ${workspace}? Here is everything Set up will do:`;
  if (!available) {
    const doing = completable
      ? `completing your workspace ${String(completable.name).trim()} for ${subject}`
      : `setting up ${subject} as a ${workspace}`;
    question = `Here is what ${doing} would do. Setting it up from this review is not available here yet; nothing below has been done.`;
  }
  return {
    ...reviewed,
    question,
    actions: [
      ...(available ? [{ id: 'setup', label: 'Set up', style: 'primary', oneCard: true }] : []),
      { id: 'adjust', label: 'Adjust names…', style: 'outline', softwareAdjust: true },
      reviewAction('Review again', 'link'),
      ...openExisting,
      ...elsewhere,
      ...decline
    ]
  };
}

// What an inspection could not establish, said in a few plain words each.
const SOFTWARE_GAPS = {
  no_readme: () => 'no README',
  no_instructions: () => 'no instructions file for contributors or agents',
  no_declared_commands: () => 'no declared build or test command',
  several_instruction_files: source =>
    `more than one instruction file (${source}), which may not agree`,
  truncated: source => `${source} was cut short`,
  withheld_lines: source => `lines in ${source} that looked like credentials were withheld`,
  skipped_link: source => `${source} is a link and was not followed`,
  skipped_binary: source => `${source} is not text`,
  unreadable: source => `${source} could not be opened`,
  unsupported_format: source => `${source} is not in a format I can read`,
  git_layout_unverified: () => 'its Git marker points somewhere I did not follow',
  remote_unreadable: () => 'its Git remote could not be read',
  more_workflows: () => 'only its first few CI workflow files were read'
};

// How many commands a line names before it counts the rest. The server sends
// the plainly named ones first.
const COMMANDS_SHOWN = 8;

function commandList(commands) {
  const names = commands.map(command => String(command.command).trim());
  const shown = names.slice(0, COMMANDS_SHOWN).join(', ');
  return names.length > COMMANDS_SHOWN
    ? `${shown}, and ${names.length - COMMANDS_SHOWN} more`
    : shown;
}

const SOFTWARE_PARTIAL = {
  files: 'there were more files than I read',
  bytes: 'there was more text than I read',
  time: 'I ran out of time'
};

const textList = value =>
  (Array.isArray(value) ? value : []).map(item => String(item || '').trim()).filter(Boolean);

// softwareEvidenceLines turns a review into the short lines the card shows:
// what the project says it is, what it is built with, the commands it declares
// (none of which was run), what was read, and what was not established. Every
// string is the server's; nothing here is inferred by the page.
export function softwareEvidenceLines(review) {
  if (!review || typeof review !== 'object') return [];
  const lines = [];
  const files = textList(review.files);
  if (review.evidence_held === true) {
    const purpose = String(review.purpose || '').trim();
    if (purpose) {
      const source = String(review.purpose_source || '').trim();
      lines.push({ label: 'It says', text: source ? `${purpose} (${source})` : purpose });
    }
  } else {
    lines.push({
      label: 'Read earlier',
      text: `${plural(files.length, 'file')}. Press Review again to see what they say.`
    });
  }
  const stack = textList(review.stack);
  if (stack.length) lines.push({ label: 'Built with', text: stack.join(', ') });
  const commands = (Array.isArray(review.commands) ? review.commands : []).filter(
    command => command && String(command.command || '').trim()
  );
  const declared = commands.filter(command => command.declared === true);
  const inferred = commands.filter(command => command.declared !== true);
  if (declared.length)
    lines.push({
      label: 'It declares',
      text: `${commandList(declared)}. None of these was run.`
    });
  if (inferred.length)
    lines.push({
      label: 'Usual for its files',
      text: `${commandList(inferred)}. Not declared by the project, and not run.`
    });
  const guides = textList(review.guides);
  if (guides.length) lines.push({ label: 'Its instructions', text: guides.join(', ') });
  if (files.length && review.evidence_held === true)
    lines.push({ label: 'I read', text: files.join(', ') });
  const git = review.git && typeof review.git === 'object' ? review.git : null;
  if (git) {
    const branch = String(git.branch || '').trim();
    const remote = String(git.remote || '').trim();
    const on = branch ? ` on branch ${branch}` : '';
    const from = remote ? `, with origin ${remote}` : '';
    const layouts = {
      repository: `A Git repository${on}${from}.`,
      worktree: `A linked Git worktree${on}${from}. Other worktrees of the same repository are separate folders.`,
      unverified: 'A Git marker that points somewhere I did not follow.',
      none: 'Not under Git.'
    };
    if (layouts[git.layout]) lines.push({ label: 'Version control', text: layouts[git.layout] });
  }
  const tools = (Array.isArray(review.tools) ? review.tools : []).filter(
    tool => tool && String(tool.name || '').trim()
  );
  if (tools.length)
    lines.push({
      label: 'Tool configuration',
      text: `${tools
        .map(tool => `${String(tool.name).trim()} (${String(tool.source || '').trim()})`)
        .join(', ')}. Not checked to be installed or working.`
    });
  const gaps = (Array.isArray(review.gaps) ? review.gaps : [])
    .map(gap => {
      const describe = gap && SOFTWARE_GAPS[gap.code];
      return describe ? describe(String(gap.source || '').trim() || 'a file') : '';
    })
    .filter(Boolean);
  if (gaps.length) lines.push({ label: 'Not found or not read', text: `${gaps.join('; ')}.` });
  if (review.partial === true)
    lines.push({
      label: 'A partial look',
      text: `${SOFTWARE_PARTIAL[review.partial_reason] || 'I stopped early'}, so some project files were not read.`
    });
  return lines;
}

// The words for a prerequisite's state. They are kept apart on purpose: set is
// not checked, and could-not-check is not missing.
const PREREQUISITE_STATES = {
  verified: () => 'Ready',
  configured: () => 'Set, not checked',
  absent: required => (required ? 'Needed' : 'Not set (optional)'),
  unknown: () => 'Could not check'
};

const PREREQUISITE_LINKS = { model: 'Set up a model', github: 'Connect GitHub' };
// What an assessment needs is repaired elsewhere than a setup's prerequisites:
// its assistant's own model is chosen on the Agents page, and its folder is
// shown again.
const READINESS_LINKS = {
  model: 'Choose a model',
  folder: 'Show the folder',
  github: 'Connect GitHub'
};

// softwarePrerequisiteRows normalizes the server's prerequisite rows. A link is
// offered only to one of Ori's own pages, and only when there is something to
// do there. links names the link for each row id; rows without a name get none.
export function softwarePrerequisiteRows(rows, links = PREREQUISITE_LINKS) {
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row && String(row.label || '').trim() && PREREQUISITE_STATES[row.state])
    .map(row => {
      const id = String(row.id || '').trim();
      const required = row.required === true;
      const route = String(row.route || '').trim();
      const actionable = row.state === 'absent' || row.state === 'unknown';
      // One of Ori's own pages, or Home with the folder chooser open.
      const ownPage = /^\/[a-z]/.test(route) || route === '/?panel=today&folder=show';
      const linked = Boolean(actionable && links[id] && ownPage);
      return {
        id,
        label: String(row.label).trim(),
        state: row.state,
        stateWord: PREREQUISITE_STATES[row.state](required),
        text: String(row.detail || '').trim(),
        source: String(row.source || '').trim(),
        required,
        href: linked ? route : '',
        linkLabel: linked ? links[id] : ''
      };
    });
}

// repickView keeps what the scan said and swaps the yes for "Pick it again".
function repickView(view, subject) {
  return {
    ...view,
    confirming: false,
    question: folderPickCopy(subject, view.needsPickReason),
    actions: [{ id: 'repick', label: 'Pick it again', style: 'primary', repick: true }]
  };
}

// lostFolderSetupView is a confirmed setup whose folder Ori no longer has: it
// asks for the folder again, and the headline asks the same. One that stopped
// keeps Remove, which needs no folder, so dropping it never means a pick first.
function lostFolderSetupView(view, subject) {
  const stopped = view.status === 'awaiting_outcome' && view.setup?.status === 'stopped';
  return {
    ...repickView(view, subject),
    ...(stopped ? { setup: { ...view.setup, ask: SETUP_STOP_ASK.needs_pick } } : {}),
    actions: [
      { id: 'repick', label: 'Pick it again', style: 'primary', repick: true },
      ...(stopped ? [REMOVE_SETUP] : [])
    ]
  };
}

// tidyConfirmView is the plan for a tidy: what Ori will set up and how it
// keeps its hands off the files. Set up runs it and then shows the setup as
// it happened (the assistant-led setup card's walkthrough); Adjust… opens the
// ordinary File Janitor creator, whose own wizard asks for the folder.
function tidyConfirmView(offer, base, folder) {
  return {
    ...base,
    confirming: true,
    headline: segments(['Set up filing for ', { text: folder }, '?']),
    question:
      'Ori will create a Filing workspace with a File Curator, watch the folder while paused, scan it once and propose moves — nothing moves until you approve a batch.',
    actions: [
      {
        id: 'setup',
        label: 'Set up',
        style: 'primary',
        decision: 'yes',
        choice: 'tidy',
        walkthrough: true
      },
      { id: 'adjust', label: 'Adjust…', style: 'outline', manual: 'file-janitor' },
      { id: 'back', label: 'Back', style: 'link', back: true }
    ]
  };
}

function verdictView(offer, base, { verdict, folder, subject, remember, confirm }) {
  if (confirm === 'tidy' && ['dump', 'mixed', 'ambiguous'].includes(verdict)) {
    return tidyConfirmView(offer, base, folder);
  }
  switch (verdict) {
    case 'project':
      return projectConfirmView(offer, base, subject, remember);
    case 'dump':
      return {
        ...base,
        headline: segments([
          { text: folder },
          ` has ${plural(offer.loose_files, 'loose file')} of ${plural(offer.loose_kinds, 'kind')}.`
        ]),
        question: 'Want me to tidy it? I will propose moves and you approve each batch.',
        actions: [
          // The tidy's plan is confirmed on its own card first.
          { id: 'yes', label: 'Tidy it', style: 'primary', confirm: 'tidy' },
          { id: 'no', label: 'Not this one', style: 'outline', decision: 'no' },
          { id: 'later', label: 'Later', style: 'link', decision: 'later' }
        ]
      };
    case 'mixed':
      if (confirm === 'project')
        return projectConfirmView(offer, base, subject, remember, { back: true });
      return {
        ...base,
        headline: segments([
          'I see ',
          { text: plural(offer.projects_count, 'project') },
          ' and ',
          { text: plural(offer.loose_files, 'loose file') },
          ` in ${folder}.`
        ]),
        question: 'Start with a project, or a tidy?',
        actions: [
          // Each plan is confirmed on its own card first.
          { id: 'project', label: `Start with ${subject}`, style: 'primary', confirm: 'project' },
          { id: 'tidy', label: 'Tidy the loose files', style: 'outline', confirm: 'tidy' },
          { id: 'later', label: 'Later', style: 'link', decision: 'later' }
        ]
      };
    case 'ambiguous':
      if (confirm === 'project')
        return projectConfirmView(offer, base, subject, remember, { back: true });
      return {
        ...base,
        headline: segments(['I am not sure what ', { text: subject }, ' is.']),
        question: 'Is this a project you work in, or a folder to file?',
        actions: [
          { id: 'project', label: "It's a project", style: 'primary', confirm: 'project' },
          { id: 'tidy', label: 'Tidy it', style: 'outline', confirm: 'tidy' },
          { id: 'no', label: 'Neither', style: 'link', decision: 'no' }
        ]
      };
    case 'empty':
      return {
        ...base,
        headline: segments(['Nothing in ', { text: folder }, ' needs me yet.']),
        question: 'Try Downloads, or pick another folder.',
        actions: [{ id: 'another', label: 'Show another folder', style: 'outline', open: true }]
      };
    case 'declined':
      return {
        ...base,
        headline: segments(['You asked me not to ask about ', { text: folder }, '.']),
        question: 'Pick another folder whenever you like.',
        actions: [{ id: 'another', label: 'Show another folder', style: 'outline', open: true }]
      };
    default:
      return { visible: false };
  }
}

// A receipt is read only from the resolved server outcome; the workspace name
// and route are never reconstructed from the folder name or blueprint plan.
// options.busy and options.message are a first-look click of ours in flight and
// what it was told; they only change the first look's part of the view.
// A workspace's own page, as a receipt row may link it.
const WORKSPACE_ROUTE = /^\/workspaces\/[a-z0-9][a-z0-9-]*\/?$/;

// groupReceiptView is the receipt of a folder set up as a group: the group
// first, then every workspace it made, each with the page to open.
function groupReceiptView(offer) {
  const rows = Array.isArray(offer?.outcome?.receipt) ? offer.outcome.receipt : [];
  const workspaces = rows.filter(row => row?.kind === 'workspace' && String(row.name || '').trim());
  const route = resolvedRouteFor(offer);
  if (workspaces.length < 2 || !WORKSPACE_ROUTE.test(route)) return { visible: false };
  return {
    visible: true,
    group: true,
    rows: rows.map(row => {
      const link = String(row.route || '').trim();
      return {
        kind: String(row.kind || ''),
        name: String(row.name || ''),
        detail: String(row.detail || ''),
        route: WORKSPACE_ROUTE.test(link) ? link : ''
      };
    }),
    route,
    homeRoute: '',
    openLabel: `Open ${String(workspaces[0].name).trim()}`
  };
}

// Where a finished Home setup sends the person (folder-to-map-handoff FR-1,
// FR-2): the Home map with the district in view and the project setup sheet
// open when the scan found projects to set up, else the route the receipt
// already had (the Home's library panel). Pure. The Home id is the server's
// workspace id; anything that does not look like one keeps the fallback.
export function folderLandingRoute(homeID, fallbackRoute, toSetUp) {
  const id = String(homeID || '').trim();
  const count = typeof toSetUp === 'number' ? toSetUp : NaN;
  const safe = id.length > 0 && id.length <= 160 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id);
  if (!safe || !Number.isInteger(count) || count <= 0) return String(fallbackRoute || '');
  return `/?view=map&show_on_map=${encodeURIComponent(id)}&setup_projects=1`;
}

// The one line a finished Home setup says while projects wait to be put on
// the map (folder-to-map-handoff FR-5). '' when nothing waits. Pure.
export function homeWaitingNote(homeName, toSetUp) {
  const count = typeof toSetUp === 'number' && Number.isInteger(toSetUp) ? toSetUp : 0;
  if (count < 1) return '';
  const name = String(homeName || '').trim() || 'your Home';
  return `${plural(count, 'project')} to set up. Put them on the map and each becomes its own workspace in ${name}; nothing in the folder changes.`;
}

export function folderReceiptView(offer, options = {}) {
  if (offer?.status === 'resolved' && ['home', 'group'].includes(offer?.outcome?.kind)) {
    const gone = workspaceGoneView(offer);
    if (gone) {
      const receipt =
        offer.outcome.kind === 'home' ? homeReceiptView(offer) : groupReceiptView(offer);
      return {
        ...receipt,
        rows: (receipt.rows || []).map(({ kind, name, detail }) => ({ kind, name, detail })),
        route: '',
        homeRoute: '',
        homeID: '',
        profile: null,
        openLabel: '',
        gone
      };
    }
  }
  if (offer?.status === 'resolved' && offer?.outcome?.kind === 'home')
    return homeReceiptView(offer);
  if (offer?.status === 'resolved' && offer?.outcome?.kind === 'group')
    return groupReceiptView(offer);
  if (offer?.status !== 'resolved' || offer?.outcome?.kind !== 'project') return { visible: false };
  const rows = Array.isArray(offer?.outcome?.receipt) ? offer.outcome.receipt : [];
  const workspace = rows.find(row => row.kind === 'workspace');
  const route = resolvedRouteFor(offer);
  const homeRoute = String(offer?.outcome?.home_route || '').trim();
  const verifiedHomeRoute =
    /^\/workspaces\/[a-z0-9][a-z0-9-]*\/assistant#projectLibraryPanel$/.test(homeRoute)
      ? homeRoute
      : '';
  // A reviewed plugin quest records its exact child/Home route but does not
  // create the older folder-link receipt rows. Route-only follow-up is inert.
  if (
    !rows.length &&
    !(
      offer?.capability?.setup_source === 'plugin' &&
      /^\/workspaces\/[a-z0-9][a-z0-9-]*\/?$/.test(route) &&
      verifiedHomeRoute
    )
  )
    return { visible: false };
  // A workspace deleted since its setup has nothing to open: the receipt stays
  // as a record and the card says so, with Restore while it is in the Trash.
  const gone = workspaceGoneView(offer);
  if (gone)
    return {
      visible: true,
      rows: rows.map(row => ({
        kind: String(row.kind || ''),
        name: String(row.name || ''),
        detail: String(row.detail || '')
      })),
      route: '',
      homeRoute: '',
      openLabel: '',
      gone
    };
  // An inbox hire's first look is its first batch: the card leads to the review
  // of that batch (or File Janitor, when there was nothing to file). No model
  // task exists for it, so Start first look never appears.
  const batch = firstBatchView(offer);
  if (batch)
    return {
      visible: true,
      rows: rows.map(row => ({
        kind: String(row.kind || ''),
        name: String(row.name || ''),
        detail: String(row.detail || '')
      })),
      route: batch.route,
      homeRoute: '',
      openLabel: batch.label,
      batch
    };
  const openLabel = `Open ${String(workspace?.name || offer?.subject?.name || 'workspace').trim()}`;
  // The stored receipt is from the moment of setup. Where the first look stands
  // now is read live, so its row and the card's buttons follow it.
  const firstLook = folderFirstLookView(offer?.first_task, {
    openLabel,
    route,
    busy: options.busy,
    message: options.message
  });
  const liveDetail = firstLook.visible ? String(offer.first_task.detail || '').trim() : '';
  const hireLook = hireLookView(offer);
  // A look the hire started can be stopped from the card while it runs.
  if (firstLook.visible && (hireLook.stoppable || offer?.first_task?.state === 'running'))
    firstLook.actions = [
      {
        id: 'stop-first-look',
        label: 'Stop',
        style: 'outline',
        stop: true,
        busy: options.busy === true
      },
      ...firstLook.actions
    ];
  // The automatic layout placed the workspace; the receipt says where, with
  // Move (FR23).
  const parent = offer.outcome.parent;
  const map = mapPlacementView({
    agent: rows.find(row => row.kind === 'agent' && row.assigned === true)?.name,
    home: parent && parent.status !== 'standalone' ? parent.name : '',
    workspaceId: offer.outcome.workspace_id
  });
  return {
    visible: true,
    rows: rows.map(row => ({
      kind: String(row.kind || ''),
      name: String(row.name || ''),
      detail: row.kind === 'task' && liveDetail ? liveDetail : String(row.detail || '')
    })),
    route,
    homeRoute: verifiedHomeRoute,
    openLabel,
    ...(map ? { map } : {}),
    ...(hireLook.visible ? { hireLook } : {}),
    ...(firstLook.visible ? { firstLook } : {})
  };
}

// workspaceGoneView is a resolved offer whose workspace was deleted after its
// setup (the server reads that live and drops the receipt's links): what the
// card says instead of opening it, and the workspace Restore brings back from
// the Trash. Null while the workspace is there.
export function workspaceGoneView(offer) {
  const gone = String(offer?.workspace_gone || '');
  if (offer?.status !== 'resolved' || !['trashed', 'removed'].includes(gone)) return null;
  const receipt = Array.isArray(offer?.outcome?.receipt) ? offer.outcome.receipt : [];
  const name =
    String(
      receipt.find(row => row?.kind === 'workspace')?.name || offer?.subject?.name || ''
    ).trim() || 'This workspace';
  const workspaceId = gone === 'trashed' ? String(offer?.outcome?.workspace_id || '').trim() : '';
  return {
    name,
    workspaceId,
    restoreLabel: workspaceId ? `Restore ${name}` : '',
    message: workspaceId
      ? `${name} was deleted, so there is nothing to open. Restore it from the Trash to pick up where you left off, or show me the folder again to set it up afresh.`
      : `${name} was deleted, so there is nothing to open. Show me the folder again to set it up afresh.`
  };
}

// firstBatchView is an inbox hire's first batch, as its outcome recorded it:
// where Review batch (or Open File Janitor) leads, and the counts. Null for
// any other outcome, or a route that is not a File Janitor review.
export function firstBatchView(offer) {
  const batch = offer?.outcome?.first_look?.batch;
  if (!batch || typeof batch !== 'object') return null;
  const route = String(batch.route || '').trim();
  if (!isFileJanitorReviewRoute(route)) return null;
  const count = value => (Number.isInteger(value) && value >= 0 ? value : 0);
  const outcome = ['batch', 'no_eligible', 'failed'].includes(batch.outcome) ? batch.outcome : '';
  if (!outcome) return null;
  return {
    outcome,
    route,
    label: outcome === 'batch' ? 'Review batch' : 'Open Filing',
    eligible: count(batch.eligible),
    needsReview: count(batch.needs_review)
  };
}

// The footnote under a hired agent's first look while it reads.
export const FIRST_LOOK_FOOTNOTE =
  'Reads only. Nothing in the folder is run or changed. Stop at any time.';

// hireLookView is a hired agent's first look as two more lines under the
// hire's receipt: reading the project, then writing its first suggestion. It
// is shown only for a setup that hired someone (the outcome records what the
// hire did about the look), and every state is read from where the look stands
// now: running, waiting on the user with its question, finished, did not
// finish with its reason, or not started (stopped, or waiting on a repair).
export function hireLookView(offer) {
  const record = offer?.outcome?.first_look;
  const look = offer?.first_task;
  const state = String(look?.state || '');
  if (!record || typeof record !== 'object' || !look || !FIRST_LOOK_STATES.includes(state))
    return { visible: false, lines: [], footnote: '', stoppable: false };
  const said = String(look.message || '').trim();
  const read = {
    kind: 'first_look_read',
    name: 'Reading the project, read-only',
    detail: '',
    state: 'waiting'
  };
  const suggest = {
    kind: 'first_look_suggest',
    name: 'Writes its first suggestion',
    detail: '',
    state: 'waiting'
  };
  switch (state) {
    case 'running':
      read.state = 'working';
      break;
    case 'waiting':
      read.detail = said || 'Waiting for your answer.';
      break;
    case 'finished': {
      read.state = 'done';
      suggest.state = 'done';
      const next = String(look.next_request || '').trim();
      suggest.detail = next ? `Suggests: ${next}` : 'It did not name one next ticket.';
      break;
    }
    case 'failed':
      read.state = 'failed';
      read.detail = said;
      break;
    default:
      // Not started: put back by Stop, or waiting on what its reason names.
      read.detail =
        said || (record.started === true ? 'Stopped. Nothing in the folder was changed.' : '');
  }
  return {
    visible: true,
    lines: [read, suggest],
    footnote: state === 'running' ? FIRST_LOOK_FOOTNOTE : '',
    stoppable: state === 'running'
  };
}

// The states a folder's first look can be in, as the server reports them.
const FIRST_LOOK_STATES = ['seeded', 'running', 'waiting', 'finished', 'failed'];
// Legacy offers may have only a ticket link, which is not the report body.
const FIRST_LOOK_TICKET = /^\/workspaces\/[a-z0-9][a-z0-9-]*\?ticket=[A-Za-z0-9_-]+$/;
const FIRST_LOOK_NOT_STARTED = 'The first look could not start. Try again.';

// What Start first look costs, said beside the button before it is pressed.
export const FIRST_LOOK_HINT = 'Spends model tokens for one read-only look at the folder.';

// folderFirstLookOpen reports whether a set-up folder's first look still has
// something to show on Home: it is waiting for its click, running, waiting on
// the user, did not finish, or has a result. The server only sends the block
// while that is so.
// Availability on the completed card is distinct from Home urgency. This is
// only record ownership/shape, not permission to execute (can_start gates that).
export function folderFirstLookAvailable(offer) {
  return (
    String(offer?.status || '') === 'resolved' &&
    Boolean(offer?.id) &&
    FIRST_LOOK_STATES.includes(String(offer?.first_task?.state || ''))
  );
}

export function folderFirstLookOpen(offer) {
  return (
    folderFirstLookAvailable(offer) &&
    !(offer?.first_task?.optional === true && offer.first_task.state === 'seeded')
  );
}

// firstLookStartMessage is the sentence for a start the server refused (FR15).
// The codes are the start endpoint's own. One that only means "it is already
// going" has no sentence: the card is refreshed instead.
export function firstLookStartMessage(reason, workspaceName) {
  const name = String(workspaceName || '').trim() || 'the workspace';
  switch (String(reason || '').trim()) {
    case 'setup_wizard_opening':
      return `Open ${name} to finish its setup first.`;
    case 'unassigned':
      return `The first ticket has no agent yet. Open ${name} to assign one.`;
    case 'no_model':
      return 'Add a model in Settings to run the first look.';
    case 'local_activation_required':
      return `Open ${name} and activate it on this computer.`;
    case 'already_consumed':
    case 'not_pending':
      return '';
    default:
      return FIRST_LOOK_NOT_STARTED;
  }
}

// What Start assessment costs and does not do, said beside the button.
export const ASSESSMENT_HINT =
  'Spends model tokens once. The model gets what Ori read from the project and no tools; nothing in the project is run or changed.';
const ASSESSMENT_NOT_STARTED = 'The assessment could not start. Try again.';

// assessmentStartMessage is what a refused start of an assessment says at
// once. A reason the server can explain has no sentence here: the card is
// read again, and the server's own sentence and repair are shown instead.
export function assessmentStartMessage(reason) {
  switch (String(reason || '').trim()) {
    case 'start_failed':
    case 'execution_unavailable':
    case 'workspace_unavailable':
    case 'admission_unavailable':
    case 'no_task_store':
      return ASSESSMENT_NOT_STARTED;
    default:
      return '';
  }
}

// assessmentLookView is the first look of a software project: a read-only
// assessment run under Ori's own recipe. Whether it can start or be tried
// again, why not, where that is repaired, and what it suggests next all come
// from the server; nothing is worked out here.
function assessmentLookView(look, { state, base, open, busy, said, local }) {
  const repairRoute = local(look.repair_route);
  const repairLabel = String(look.repair_label || '').trim();
  const repair =
    repairRoute && repairLabel
      ? [{ id: 'repair', label: repairLabel, style: 'primary', href: repairRoute }]
      : [];
  const readiness = softwarePrerequisiteRows(look.readiness, READINESS_LINKS);
  switch (state) {
    case 'seeded':
      if (look.can_start === true)
        return {
          ...base,
          assessment: true,
          readiness,
          message: '',
          hint: ASSESSMENT_HINT,
          actions: [
            {
              id: 'start-first-look',
              label: busy ? 'Starting…' : 'Start assessment',
              style: 'primary',
              start: true,
              busy
            },
            ...open('outline')
          ]
        };
      return {
        ...base,
        assessment: true,
        readiness,
        message: said || 'The assessment cannot start yet.',
        actions: [...repair, ...open(repair.length ? 'outline' : 'primary')]
      };
    case 'running':
      return {
        ...base,
        assessment: true,
        status: 'Assessing… the model is reading what Ori gathered. Nothing is being run.',
        actions: open('primary')
      };
    case 'waiting':
      return {
        ...base,
        assessment: true,
        message: said || 'The assessment is paused.',
        actions: open('primary')
      };
    case 'finished': {
      // The assessment is read on its task's own page, which shows what the
      // run wrote. A ticket's detail lists the work and its runs, not that.
      const report = String(look.report_route || '').trim();
      const link = ASSESSMENT_REPORT_ROUTE.test(report)
        ? [{ id: 'report', label: 'Open the assessment', style: 'primary', href: report }]
        : [];
      // The one next request the assessment suggested. The link opens this
      // workspace with Give work already holding it, unsent and unassigned, for
      // the user to edit or discard. Only this workspace's own link is accepted.
      const nextRequest = String(look.next_request || '').trim();
      const nextRoute = local(look.next_route);
      const next =
        nextRequest && isSuggestedTicketRoute(nextRoute, local(look.workspace_route))
          ? [
              {
                id: 'next',
                label: 'Review suggested ticket',
                style: 'outline',
                href: nextRoute
              }
            ]
          : [];
      return {
        ...base,
        assessment: true,
        excerpt: String(look.result_excerpt || '').trim(),
        next: next.length ? nextRequest : '',
        actions: [...link, ...next, ...open(link.length || next.length ? 'outline' : 'primary')]
      };
    }
    default: {
      const message = said || 'The assessment did not finish.';
      if (look.can_retry === true)
        return {
          ...base,
          assessment: true,
          readiness,
          message,
          actions: [
            {
              id: 'retry-first-look',
              label: busy ? 'Starting…' : 'Try again',
              style: 'primary',
              retry: true,
              busy
            },
            ...repair.map(action => ({ ...action, style: 'outline' })),
            ...open('outline')
          ]
        };
      return {
        ...base,
        assessment: true,
        readiness,
        message,
        actions: [...repair, ...open(repair.length ? 'outline' : 'primary')]
      };
    }
  }
}

// The page of the assessment's own task in its workspace, and nothing else.
const ASSESSMENT_REPORT_ROUTE = /^\/workspaces\/[a-z0-9][a-z0-9-]*\/task\/[A-Za-z0-9_-]+$/;

// folderFirstLookView is the render decision for a folder's first look on its
// receipt (FR13, FR15, FR18): one primary action, the workspace as the other,
// and one line of status. Nothing is inferred: the state, whether a click would
// start it, the sentence, the excerpt and the report link all come from the
// server. `busy` is a click of ours that is still in flight; `message` is what
// that click was told.
export function folderFirstLookView(look, options = {}) {
  const state = String(look?.state || '');
  if (!look || typeof look !== 'object' || !FIRST_LOOK_STATES.includes(state)) {
    return { visible: false };
  }
  const openLabel = String(options.openLabel || '').trim() || 'Open workspace';
  // A path on this site and nothing else. A browser reads a backslash in a URL
  // as a slash, so "/\host" is another site just as "//host" is.
  const local = value => {
    const target = String(value || '').trim();
    if (!target.startsWith('/') || target.startsWith('//')) return '';
    for (const char of target) {
      if (char === '\\' || char.charCodeAt(0) < 0x20) return '';
    }
    return target;
  };
  const route = local(options.route) || local(look.workspace_route);
  const open = style => (route ? [{ id: 'open', label: openLabel, style, href: route }] : []);
  const busy = options.busy === true;
  const said = String(options.message || '').trim() || String(look.message || '').trim();
  const base = {
    visible: true,
    state,
    status: '',
    message: '',
    hint: '',
    excerpt: '',
    actions: []
  };
  // A first task under a host recipe is an assessment, with its own wording,
  // its own repairs, and no retry while something must be repaired first.
  if (String(look.recipe || '').trim()) {
    const view = assessmentLookView(look, { state, base, open, busy, said, local });
    if (look.recipe === 'folder_summary') {
      view.status = view.status.replace('Assessing', 'Summarizing');
      view.message = view.message.replaceAll('assessment', 'summary');
      view.actions = view.actions.map(action => ({
        ...action,
        label: action.label
          .replace('Start assessment', 'Start summary')
          .replace('Open the assessment', 'Open summary')
      }));
    }
    if (look.optional === true && ['seeded', 'failed'].includes(state))
      view.hint = folderTaskDisclosure(look);
    return view;
  }

  switch (state) {
    case 'seeded': {
      if (look.can_start === true) {
        return {
          ...base,
          message: String(options.message || '').trim(),
          hint: FIRST_LOOK_HINT,
          actions: [
            {
              id: 'start-first-look',
              label: busy ? 'Starting…' : 'Start first look',
              style: 'primary',
              start: true,
              busy
            },
            ...open('outline')
          ]
        };
      }
      // It cannot start yet. The fix is in the workspace, except for a missing
      // model, which is fixed in Settings.
      const fix =
        look.reason === 'no_model'
          ? [{ id: 'model', label: 'Open Settings', style: 'primary', href: MODEL_SETTINGS_URL }]
          : [];
      return {
        ...base,
        message: said || firstLookStartMessage(look.reason, look.workspace_name),
        actions: [...fix, ...open(fix.length ? 'outline' : 'primary')]
      };
    }
    case 'running':
      return { ...base, status: 'Running…', actions: open('primary') };
    case 'waiting':
      return {
        ...base,
        message: said || 'The first look is waiting for your answer.',
        actions: open('primary')
      };
    case 'finished': {
      const report = String(look.report_route || '').trim();
      const ticket = String(look.ticket_route || '').trim();
      const link = ASSESSMENT_REPORT_ROUTE.test(report)
        ? [{ id: 'report', label: 'Open the full report', style: 'primary', href: report }]
        : FIRST_LOOK_TICKET.test(ticket)
          ? [{ id: 'report', label: 'Open ticket', style: 'primary', href: ticket }]
          : [];
      return {
        ...base,
        excerpt: String(look.result_excerpt || '').trim(),
        actions: [...link, ...open(link.length ? 'outline' : 'primary')]
      };
    }
    default:
      return {
        ...base,
        message: said || 'The first look did not finish. Try again.',
        actions: [
          {
            id: 'retry-first-look',
            label: busy ? 'Starting…' : 'Try again',
            style: 'primary',
            retry: true,
            busy
          },
          ...open('outline')
        ]
      };
  }
}

// homeReceiptView is a one-card collection setup's receipt: the Home, the
// agents it added, the listing and the shared assistant. Open lands on the
// Home's library (no folder handoff: the run already connected and listed it).
// A collection resolved step by step carries no rows and shows the old note.
// profileReceiptLine is the one quiet line a finished Home setup shows about
// the Home's profile: the package's own title, what the profile holds, and a
// Review link to its card on the Home. The words and the route are the
// server's; a route that is not that card is dropped. It blocks nothing.
export function profileReceiptLine(rows) {
  const row = (Array.isArray(rows) ? rows : []).find(entry => entry?.kind === 'profile');
  const name = String(row?.name || '').trim();
  const detail = String(row?.detail || '').trim();
  if (!name || !detail) return null;
  const route = String(row.route || '').trim();
  return {
    text: `${name}: ${detail}`,
    route: /^\/workspaces\/[a-z0-9][a-z0-9-]*\/assistant#homeProfilePanel$/.test(route)
      ? route
      : '',
    linkLabel: 'Review'
  };
}

function homeReceiptView(offer) {
  const rows = Array.isArray(offer?.outcome?.receipt) ? offer.outcome.receipt : [];
  const home = rows.find(row => row?.kind === 'home');
  const route = String(home?.route || '').trim();
  if (!home || !HOME_RECEIPT_ROUTE.test(route)) return { visible: false };
  const homeName = String(home.name || '').trim() || 'your Home';
  // The Home's workspace ID, read from the server's outcome, never from the route.
  const homeID = String(offer?.outcome?.workspace_id || '').trim();
  return {
    visible: true,
    home: true,
    homeName,
    profile: profileReceiptLine(rows),
    homeID: homeID.length <= 160 ? homeID : '',
    rows: rows.map(row => ({
      kind: String(row.kind || ''),
      name: String(row.name || ''),
      detail: String(row.detail || '')
    })),
    route,
    homeRoute: '',
    openLabel: `Open ${homeName}`
  };
}

// folderOutcomeNote is the line shown under a decided offer.
export function folderOutcomeNote(offer) {
  const status = String(offer?.status || '').trim();
  const subject = String(offer?.subject?.name || '').trim() || 'that folder';
  switch (status) {
    case 'awaiting_outcome':
      if (offer?.setup) return setupRunView(offer.setup, subject)?.statusLine || '';
      if (offer?.capability)
        return `Continue reviewed setup for ${subject}; no folder was changed.`;
      return offer?.choice === 'tidy'
        ? `Setting up a tidy of ${subject}…`
        : `Setting up a workspace for ${subject}…`;
    case 'later':
      return 'I will ask again in a week.';
    case 'declined':
      return `I will not ask about ${subject} again.`;
    case 'resolved':
      if (offer?.outcome?.kind === 'group')
        return 'Your group and its workspaces are ready. Nothing in the folder was moved or changed.';
      if (offer?.outcome?.kind === 'home') {
        return offer.outcome.existing
          ? 'Your Music Production Home has this collection waiting in its library. Nothing was moved, linked, or scanned.'
          : 'Music Production Home is ready. Your project folders were not moved or linked.';
      }
      if (offer?.outcome?.kind === 'tidy') {
        return (
          String(offer?.outcome?.note || '').trim() ||
          `Filing is set up for ${subject}; its first proposals are ready to review.`
        );
      }
      if (offer?.outcome?.blueprint && String(offer?.blueprint_label || '').trim()) {
        return `${subject} is set up as a ${String(offer.blueprint_label).trim()} workspace.`;
      }
      return `The workspace for ${subject} is ready.`;
    default:
      return '';
  }
}

// folderProjectModalOptions is what a project yes hands the Create Workspace
// modal (FR28): the folder's name, its preferred blueprint (empty means the
// blank workspace), the fallback note, and the offer identifier the server
// needs to attach the folder afterwards. The folder's path is not here.
export function folderProjectModalOptions(offer) {
  return {
    entryPoint: 'folder_digest',
    name: String(offer?.subject?.name || '').trim(),
    blueprint: String(offer?.blueprint || '').trim(),
    blueprintNote: String(offer?.blueprint_note || '').trim(),
    folderOfferId: String(offer?.id || '').trim()
  };
}

const state = {
  // Hire an agent for <folder>: the chosen folder's card, then the folder
  // agent's view (receipt, report) once Start went through.
  agent: { card: null, view: null, error: '', busy: false, poll: 0 },
  reviewSlot: null,
  reviewGeneration: 0,
  workspaceName: '',
  editingName: false,
  // A software review's names being changed on the card: which offer, and the
  // assistant's name as typed. The workspace name shares workspaceName above.
  softwareAdjusting: '',
  assistantName: '',
  // The brief typed on a hire card: which offer, and the text. Untouched, the
  // card shows the plan's default and sends nothing, so the server's applies.
  brief: { offerId: '', value: '', typed: false },
  monitoring: { offerId: '', checked: false },
  digest: null,
  offer: null,
  busy: false,
  scanning: false,
  contextProgress: null,
  scanFailed: false,
  freshScan: false,
  scanName: '',
  chooserOpen: false,
  available: false,
  handOver: false,
  prompting: false,
  // The flow is running in the conversation: the user asked for it, or the
  // assistant opened it with its one first-folder prompt.
  inThread: false,
  // The user asked, so their request is shown above the assistant's replies.
  userAsked: false,
  // The offer placed in Needs you because it was waiting when the page loaded.
  pinned: '',
  // The plan being confirmed on the card before anything is decided:
  // 'project', 'tidy', or ''.
  confirm: '',
  // What the assistant is doing right now, shown under the card while a
  // setup runs.
  progress: '',
  // A Start first look (or Try again) click that is still in flight, and what
  // the last one was told when it did not start.
  firstLookBusy: false,
  firstLookMessage: '',
  // A Restore of a receipt's deleted workspace still in flight, and what the
  // last one was told when the workspace did not come back.
  restoreBusy: false,
  restoreMessage: '',
  // A placement refused because another draft holds the one slot: which
  // offer, how it was placed, and the draft it yielded to
  // (inboxPlacementConflict). Cleared once that offer places or cancels it.
  buildConflict: null
};

const prerequisites = createFolderPrerequisites({
  key: () => `${state.reviewGeneration}:${state.offer?.id || ''}`,
  id: requestId,
  request: async body => {
    const response = await fetch(
      `${DIGEST_ENDPOINT}/offers/${encodeURIComponent(state.offer.id)}/prerequisites`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body)
      }
    );
    return { ok: response.ok, status: response.status, data: await readJSON(response) };
  },
  changed: () => render(),
  refreshed: message => {
    showError(message || '');
    // Explicit package repair refreshes only this still-unaccepted canonical
    // review. It never confirms the newly available workspace/model plan.
    return window.PersonalAssistantFolderSetup?.recheckReview?.(
      state.offer,
      document.activeElement
    );
  }
});

// The wizard opens only from the card's own buttons, never from a folder attach.
const pluginSetupRows = () =>
  globalThis.OriFolderSetupVisual.requirementsView({ offer: state.offer }).rows;
const pluginSetupWizard = createPluginSetupWizard({
  doc: globalThis.document,
  controller: prerequisites,
  readRows: pluginSetupRows,
  blocked: () => state.busy || conversationReviewLoading(),
  trust: {
    render: (report, options) => window.PluginLifecycle?.renderTrustReport?.(report, options),
    summary: report => {
      const lifecycle = window.PluginLifecycle;
      return lifecycle?.trustSummary?.(lifecycle.trustModel(report)) || '';
    }
  },
  onClose: async ({ changed }) => {
    const returning = musicPrerequisiteReturn;
    musicPrerequisiteReturn = null;
    if (changed && (!returning || musicDialogCurrent(returning)))
      await window.PersonalAssistantFolderSetup?.recheckReview?.(
        state.offer,
        document.activeElement
      );
    // The sibling finishes its own focus restoration before we reacquire.
    await Promise.resolve();
    render();
    if (returning && musicDialogCurrent(returning)) musicSetupDialog().open(returning);
  }
});

// announceOffer tells the mission card (progression-widget.js) what the
// chooser shows, so the two render the same offer in the same state. It also
// carries the first look being followed, which may belong to another folder
// than the offer on the card.
function announceOffer() {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(
    new CustomEvent('personal-assistant:folder-offer', {
      detail: {
        offer: state.offer,
        confirm: state.confirm,
        firstLook: currentFirstLook(),
        firstLookBusy: state.firstLookBusy,
        firstLookMessage: state.firstLookMessage
      }
    })
  );
}

const RECEIPT_LABELS = {
  workspace: ['Workspace', '◈'],
  folder: ['Folder', '▤'],
  blueprint: ['Blueprint', '✦'],
  agent: ['Agent', '●'],
  task: ['First ticket', '✓'],
  batch: ['First batch', '▦'],
  home: ['Home', '⌂'],
  library: ['Library', '☰'],
  assistant: ['Shared assistant', '●'],
  profile: ['Profile', '◎']
};

// renderProfileLine draws the done screen's line about the Home's profile.
function renderProfileLine(node, line, doc = document) {
  if (!node) return;
  node.replaceChildren();
  node.hidden = !line;
  if (!line) return;
  node.append(doc.createTextNode(line.text));
  if (line.route) {
    const link = doc.createElement('a');
    link.href = line.route;
    link.textContent = line.linkLabel;
    node.append(doc.createTextNode(' '), link);
  }
}

// renderReceiptRows draws the receipt's rows (what Set up made) into a list.
// Shared by the card and the run pop-up so both say the same thing.
// renderMapRow draws a receipt's "On the Map" row (mapPlacementView) into its
// host, or empties and hides it.
export function renderMapRow(host, view) {
  if (!host) return;
  host.hidden = !view;
  if (view) host.replaceChildren(renderMapPlacement(view, document, 'pa-folder__map'));
  else host.replaceChildren();
}

export function renderReceiptRows(list, rows, doc = document) {
  if (!list) return;
  list.replaceChildren();
  rows.forEach(row => {
    const li = doc.createElement('li');
    const [label, glyph] = RECEIPT_LABELS[row.kind] || ['Set up', '•'];
    li.dataset.kind = RECEIPT_LABELS[row.kind] ? row.kind : 'other';
    const icon = doc.createElement('span');
    icon.className = 'pa-folder__receipt-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = glyph;
    if (row.route) {
      // A group's receipt names every workspace it made, each one to open. The
      // text is one item beside the icon, so it wraps as a sentence.
      const link = doc.createElement('a');
      link.href = row.route;
      link.textContent = row.name;
      const text = doc.createElement('span');
      text.append(
        doc.createTextNode(`${label} · `),
        link,
        doc.createTextNode(row.detail ? ` (${row.detail})` : '')
      );
      li.append(icon, text);
    } else
      li.append(
        icon,
        doc.createTextNode(`${label} · ${row.name}${row.detail ? ` (${row.detail})` : ''}`)
      );
    list.append(li);
  });
}

function elements() {
  const root = document.getElementById('personalAssistantFolder');
  if (!root) return null;
  return {
    root,
    thread: document.getElementById('personalAssistantThread'),
    activity: document.getElementById('personalAssistantActivityMount'),
    needs: document.getElementById('personalAssistantNeedsYouCards'),
    request: document.getElementById('personalAssistantFolderRequest'),
    chooser: document.getElementById('personalAssistantFolderChooser'),
    scene: document.getElementById('personalAssistantFolderScene'),
    sceneAvatar: document.getElementById('personalAssistantFolderSceneAvatar'),
    sceneLabel: document.getElementById('personalAssistantFolderSceneLabel'),
    sceneFinds: document.getElementById('personalAssistantFolderSceneFinds'),
    chips: document.getElementById('personalAssistantFolderChips'),
    title: document.getElementById('personalAssistantFolderTitle'),
    note: document.getElementById('personalAssistantFolderNote'),
    typedFolder: document.getElementById('personalAssistantFolderPathEntry'),
    status: document.getElementById('personalAssistantFolderStatus'),
    offer: document.getElementById('personalAssistantFolderOffer'),
    headline: document.getElementById('personalAssistantFolderOfferHeadline'),
    hire: document.getElementById('personalAssistantFolderHire'),
    hireInitials: document.getElementById('personalAssistantFolderHireInitials'),
    hireDetail: document.getElementById('personalAssistantFolderHireDetail'),
    briefField: document.getElementById('personalAssistantFolderBriefField'),
    brief: document.getElementById('personalAssistantFolderBrief'),
    monitoringField: document.getElementById('personalAssistantFolderMonitoringField'),
    monitoring: document.getElementById('personalAssistantFolderMonitoring'),
    monitoringLabel: document.getElementById('personalAssistantFolderMonitoringLabel'),
    monitoringHint: document.getElementById('personalAssistantFolderMonitoringHint'),
    planHeading: document.getElementById('personalAssistantFolderPlanHeading'),
    planHeadingText: document.getElementById('personalAssistantFolderPlanHeadingText'),
    question: document.getElementById('personalAssistantFolderOfferQuestion'),
    structure: document.getElementById('personalAssistantFolderOfferStructure'),
    nameLabel: document.getElementById('personalAssistantFolderWorkspaceNameLabel'),
    workspaceName: document.getElementById('personalAssistantFolderWorkspaceName'),
    assistantLabel: document.getElementById('personalAssistantFolderAssistantNameLabel'),
    assistantName: document.getElementById('personalAssistantFolderAssistantName'),
    evidence: document.getElementById('personalAssistantFolderEvidence'),
    prerequisites: document.getElementById('personalAssistantFolderPrerequisites'),
    reason: document.getElementById('personalAssistantFolderOfferReason'),
    capability: document.getElementById('personalAssistantFolderOfferCapability'),
    recognitionLine: document.getElementById('personalAssistantFolderOfferRecognition'),
    needsLine: document.getElementById('personalAssistantFolderOfferNeeds'),
    hidden: document.getElementById('personalAssistantFolderOfferHidden'),
    why: document.querySelector('#personalAssistantFolderOffer .pa-folder__why'),
    receipt: document.getElementById('personalAssistantFolderReceipt'),
    map: document.getElementById('personalAssistantFolderMap'),
    result: document.getElementById('personalAssistantFolderFirstLookResult'),
    plan: document.getElementById('personalAssistantFolderPlan'),
    homeStaffing: document.getElementById('personalAssistantFolderHomeStaffing'),
    lookNote: document.getElementById('personalAssistantFolderLookNote'),
    actions: document.getElementById('personalAssistantFolderOfferActions'),
    offerNote: document.getElementById('personalAssistantFolderOfferNote'),
    error: document.getElementById('personalAssistantFolderOfferError')
  };
}

function setText(el, text, hideWhenEmpty = true) {
  if (!el) return;
  if (el.textContent !== (text || '')) el.textContent = text || '';
  if (hideWhenEmpty) el.hidden = !text;
}

function showStatus(message) {
  const els = elements();
  setText(els?.status, message);
}

function showError(message) {
  const els = elements();
  setText(els?.error, message);
}

// The Home result's bounded song shortcuts, read once for its active card.
// This is an observational library read, not another setup or polling owner.
const runSongs = {
  offerID: '',
  homeID: '',
  status: '', // '' | 'loading' | 'ready' | 'failed'
  rows: [],
  total: 0,
  toSetUp: 0, // projects the last scan found that are not on the map yet
  words: null, // the Home's project words from the same summary read
  opening: '', // the song being opened; every Open waits for it
  message: '', // what the status line says while opening or choosing a file
  error: '',
  choices: null, // { id, files } when a song folder holds several project files
  requests: new Map(), // song → request ID, reused when the same song is retried
  navigationGeneration: 0, // closure invalidates navigation, not the saved library operation
  drawn: '' // the list the DOM was last drawn from
};

async function loadRecentSongs(offerID, homeID) {
  Object.assign(runSongs, {
    offerID,
    homeID,
    status: 'loading',
    rows: [],
    total: 0,
    opening: '',
    message: '',
    error: '',
    choices: null,
    requests: new Map()
  });
  try {
    const response = await fetch(
      `/api/workspaces/${encodeURIComponent(homeID)}/assistant-program/library/projects?${RECENT_SONGS_QUERY}`,
      { headers: { Accept: 'application/json' } }
    );
    const page = response.ok ? await readJSON(response) : null;
    if (runSongs.offerID !== offerID) return;
    if (!page || !Array.isArray(page.rows)) throw new Error('no library page');
    runSongs.rows = recentSongs(page.rows);
    runSongs.total = Number(page.total) || 0;
    const summary = await librarySummaryForRun(homeID);
    runSongs.toSetUp = summary.toSetUp;
    runSongs.words = summary.words;
    if (runSongs.offerID !== offerID) return;
    runSongs.status = 'ready';
  } catch (_) {
    // The list is a shortcut; without it the done screen is the one it always was.
    if (runSongs.offerID === offerID) runSongs.status = 'failed';
  }
  renderHomeSongs();
}

// openRecentSong is the Home result's Open: the library's one-click open, then the
// song's workspace. A folder with several project files comes back as file
// chips under the song; any other failure is the server's own message, and
// the buttons come back so another song can be tried.
async function openRecentSong(song, selectedFile = '') {
  if (
    runSongs.opening ||
    !runSongs.homeID ||
    state.busy ||
    runSongs.offerID !== state.offer?.id ||
    document.getElementById('personalAssistantPanel')?.hidden
  )
    return;
  const reviewGeneration = state.reviewGeneration;
  const offerID = runSongs.offerID;
  const generation = runSongs.navigationGeneration;
  const ownsRequest = () =>
    runSongs.offerID === offerID && runSongs.navigationGeneration === generation;
  const active = () =>
    ownsRequest() &&
    reviewGeneration === state.reviewGeneration &&
    state.offer?.id === offerID &&
    !document.getElementById('personalAssistantPanel')?.hidden;
  let navigating = false;
  const requestID = runSongs.requests.get(song.id) || `open-${requestId()}`;
  runSongs.requests.set(song.id, requestID);
  runSongs.opening = song.id;
  runSongs.message = `Opening ${song.name}…`;
  runSongs.error = '';
  renderHomeSongs();
  try {
    const result = await openLibrarySong(runSongs.homeID, song.id, { requestID, selectedFile });
    if (!active()) return;
    runSongs.requests.delete(song.id);
    const route = libraryOpenRoute(result);
    if (route) {
      navigating = true;
      window.location.assign(route); // Stay "Opening…" while the page changes.
      return;
    }
    runSongs.choices = null;
    runSongs.message = '';
    runSongs.error = `${song.name} is ready. Open the Home library to open it.`;
  } catch (error) {
    if (!active()) return;
    const files = libraryOpenChoices(error);
    if (files.length) {
      runSongs.choices = { id: song.id, files };
      runSongs.message = `${song.name} has more than one project file. Choose the one to open.`;
    } else {
      runSongs.message = '';
      runSongs.error = `${song.name} could not be opened. Review it in the Home library.`;
    }
  } finally {
    if (!navigating && ownsRequest()) {
      runSongs.opening = '';
      if (!active()) runSongs.message = '';
      renderHomeSongs();
    }
  }
  if (active() && runSongs.choices?.id === song.id) {
    document
      .querySelector(`#personalAssistantFolderSongs [data-folder-run-choice] button`)
      ?.focus();
  }
}

function songRow(song) {
  const item = document.createElement('li');
  item.className = 'folder-run__song';
  item.dataset.songId = song.id;
  const text = document.createElement('span');
  text.className = 'folder-run__song-text';
  const name = document.createElement('strong');
  name.textContent = song.name;
  text.append(name);
  if (song.saved || song.facts) {
    // One muted line: "Saved 3 days ago · 14 tracks · 92 BPM · 3:41".
    const saved = document.createElement('small');
    saved.textContent = songLineText(song.saved, song.facts);
    if (song.facts) saved.dataset.songFacts = song.facts;
    text.append(saved);
  }
  const open = document.createElement('button');
  open.type = 'button';
  // Not .btn-outline-primary: components.css makes that a white glass button.
  open.className = 'btn btn-sm folder-run__song-open';
  open.dataset.folderRunOpen = song.id;
  open.setAttribute('aria-label', song.ariaLabel);
  open.addEventListener('click', () => void openRecentSong(song));
  item.append(text, open);
  return item;
}

function fileChoices(song, files) {
  const group = document.createElement('div');
  group.className = 'folder-run__choices';
  group.dataset.folderRunChoice = song.id;
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', `Project file to open for ${song.name}`);
  files.forEach(file => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'btn btn-sm btn-outline-secondary';
    chip.textContent = file;
    chip.addEventListener('click', () => void openRecentSong(song, file));
    group.append(chip);
  });
  return group;
}

// renderRunSongs draws the song list once per list and keeps each row's state
// (Opening…, disabled, file chips) in step on every render, so a re-render
// never takes focus away from the button the user is on.
function renderRunSongs(els, view) {
  if (!els.songs) return;
  const songs = view.songs || [];
  els.songs.hidden = !songs.length;
  const drawn = JSON.stringify(songs);
  if (drawn !== runSongs.drawn) {
    runSongs.drawn = drawn;
    els.songs.replaceChildren(...songs.map(songRow));
  }
  songs.forEach(song => {
    const item = els.songs.querySelector(`[data-song-id="${CSS.escape(song.id)}"]`);
    if (!item) return;
    const open = item.querySelector('[data-folder-run-open]');
    open.disabled = Boolean(runSongs.opening) || state.busy;
    open.textContent = runSongs.opening === song.id ? 'Opening…' : 'Open';
    const chosen = runSongs.choices?.id === song.id ? runSongs.choices.files : null;
    let group = item.querySelector('[data-folder-run-choice]');
    if (!chosen) group?.remove();
    else if (!group) {
      group = fileChoices(song, chosen);
      item.append(group);
    }
    group?.querySelectorAll('button').forEach(chip => {
      chip.disabled = Boolean(runSongs.opening);
    });
  });
}

// The run this page saw going, and the runs already handed to the Map.
const finishedRuns = { followed: '', announced: [] };

// announceFinishedRun tells the Map once that a run made its workspace
// (finishedRunWorkspace), so it is drawn where the automatic layout puts it.
function announceFinishedRun() {
  const offer = state.offer;
  if (offer?.setup && offer.status !== 'resolved') finishedRuns.followed = String(offer.id || '');
  const workspaceId = finishedRunWorkspace(offer, finishedRuns);
  if (!workspaceId) return;
  finishedRuns.announced.push(String(offer.id));
  window.sessionManager?.notifyWorkspacesChanged?.({ workspaceId });
}

function revealRunSurface() {
  const card = elements()?.offer;
  // A reply arriving after closure must not reopen the drawer.
  if (!card || card.hidden || document.getElementById('personalAssistantPanel')?.hidden) return;
  window.PersonalAssistantTranscript?.revealControl?.(card, true);
}

// How many projects a Home's last scan found that are not on the map yet,
// from the library summary (which already counts projects set up since the
// scan as connected), and the Home's project words for the facts line (PRD
// #792 FR7). 0 and no words when the summary cannot be read: the done screen
// then stays the one it always was, with neutral facts.
async function librarySummaryForRun(homeID) {
  try {
    const response = await fetch(
      `/api/workspaces/${encodeURIComponent(homeID)}/assistant-program/library/summary`,
      { headers: { Accept: 'application/json' }, cache: 'no-store' }
    );
    if (!response.ok) return { toSetUp: 0, words: null };
    const summary = await readJSON(response);
    const words = summary?.words || null;
    const digest = summary?.digest;
    if (!digest || digest.setup_note) return { toSetUp: 0, words };
    const count = Number(digest.activatable);
    return { toSetUp: Number.isInteger(count) && count > 0 ? count : 0, words };
  } catch (_) {
    return { toSetUp: 0, words: null };
  }
}

// libraryToSetUp is the count alone, for callers that only route on it.
async function libraryToSetUp(homeID) {
  return (await librarySummaryForRun(homeID)).toSetUp;
}

function renderHomeSongs() {
  const songs = document.getElementById('personalAssistantFolderSongs');
  const note = document.getElementById('personalAssistantFolderSongsNote');
  if (!songs) return;
  if (document.getElementById('personalAssistantPanel')?.hidden || elements()?.offer?.hidden)
    return;
  const receipt = folderReceiptView(state.offer);
  const offerID = String(state.offer?.id || '');
  if (!receipt.home || !receipt.homeID || !offerID) {
    songs.hidden = true;
    setText(note, '');
    return;
  }
  if (runSongs.offerID !== offerID) void loadRecentSongs(offerID, receipt.homeID);
  const listed = runSongs.offerID === offerID && runSongs.status === 'ready';
  const view = setupResultView(
    state.offer,
    listed
      ? {
          songs: runSongs.rows,
          total: runSongs.total,
          toSetUp: runSongs.toSetUp,
          words: runSongs.words
        }
      : {}
  );
  renderRunSongs({ songs }, view);
  // Reuse the canonical Home link instead of adding a duplicate library CTA.
  // With projects to set up it becomes the map landing (the receipt drew it
  // with the library route before the summary was read).
  const browse = [...(elements()?.actions?.querySelectorAll('a') || [])].find(
    link =>
      link.getAttribute('href') === view.route ||
      (view.libraryRoute && link.getAttribute('href') === view.libraryRoute)
  );
  if (browse) {
    browse.textContent = view.openLabel;
    if (view.route) browse.href = view.route;
    // The map landing must not reopen this drawer over the district it frames;
    // the drawer persists its open state across the page change.
    if (view.libraryRoute && !browse.dataset.closesDrawer) {
      browse.dataset.closesDrawer = '1';
      browse.addEventListener('click', () =>
        window.PersonalAssistantPanel?.close?.({ restoreFocus: false })
      );
    }
  }
  // The note above the actions was drawn before the summary was read.
  if (runSongs.toSetUp > 0 && runSongs.offerID === offerID) {
    const offerNote = elements()?.offerNote;
    const line = homeWaitingNote(receipt.homeName, runSongs.toSetUp);
    if (offerNote && line && offerNote.textContent !== line) {
      offerNote.replaceChildren(line);
      offerNote.hidden = false;
    }
  }
  setText(
    note,
    runSongs.error || runSongs.message || (view.songs?.length ? 'Projects saved most recently' : '')
  );
}

function requestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function readJSON(response) {
  try {
    return await response.json();
  } catch (_) {
    return null;
  }
}

// The HQ guide only points at controls. The normal chooser and hire handlers
// remain the sole owners of selection and approval.
let folderGuide = null;
function paintFolderGuide() {
  const banner = document.getElementById('hqFolderGuide');
  if (!banner) return;
  const panel = document.getElementById('personalAssistantPanel');
  const step = folderGuide?.tips ? folderGuide.step : '';
  banner.hidden = !step;
  if (!step) {
    delete panel.dataset.folderGuide;
    return;
  }
  panel.dataset.folderGuide = step;
  const item = document.getElementById('personalAssistantFolderChip');
  const hasDocs = panel.querySelector('#personalAssistantFolderChips [data-chip="documents"]');
  const message =
    step === 'attach'
      ? `Open + (Attach) beside the message box, then choose ${item?.getAttribute('aria-label') || 'Add folder'}.`
      : hasDocs
        ? 'Select Documents to review the hire, or choose a different folder.'
        : 'Choose an available folder or enter a folder path to review the hire.';
  setText(document.getElementById('hqFolderGuideHint'), message);
}
function guideFromAttach(hint) {
  folderGuide = { hint, tips: true, step: 'attach' };
  paintFolderGuide();
  document.getElementById('personalAssistantAttachMenu')?.focus();
}
function endFolderGuide() {
  if (!folderGuide) return;
  folderGuide = null;
  paintFolderGuide();
}
function renderChooser() {
  const els = elements();
  if (!els?.chooser) return;
  const view = folderChooserView(state.digest);
  if (els.title)
    els.title.textContent = state.offer
      ? 'Or explore another folder'
      : state.handOver
        ? firstFolderPromptView(state.digest, true).line
        : 'Which folder should I explore?';
  els.chooser.hidden = !state.chooserOpen;
  if (els.chips) {
    els.chips.replaceChildren();
    view.chips.forEach(chip => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pa-folder__chip';
      button.dataset.chip = chip.id;
      button.textContent = chip.label;
      button.disabled = state.busy;
      button.addEventListener('click', () => scan({ chip: chip.id }));
      els.chips.appendChild(button);
    });
    if (view.pickerVisible) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pa-folder__chip';
      button.dataset.picker = 'true';
      button.textContent = `${FOLDER_CHIP_ICON} ${view.pickerLabel}`;
      button.disabled = state.busy;
      button.addEventListener('click', () => scan({ picker: true }));
      els.chips.appendChild(button);
    }
    if (view.filePickerVisible) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pa-folder__chip';
      button.dataset.filePicker = 'true';
      button.textContent = view.filePickerLabel;
      button.disabled = state.busy;
      button.addEventListener('click', () => scan({ file: true }));
      els.chips.appendChild(button);
    }
  }
  setText(els.note, view.note);
  mountTypedFolder(els)?.setDisabled(state.busy);
  if (folderGuide) paintFolderGuide();
}

// The typed alternative to the chips, mounted once so what the user typed
// survives a repaint. The folder-picker endpoint checks the text and answers
// with a selection token; the scan is sent that token, like a chip identifier.
let typedFolder = null;
function mountTypedFolder(els) {
  if (!els.typedFolder) return null;
  if (!typedFolder || typedFolder.element.parentNode !== els.typedFolder) {
    typedFolder = createFolderPathEntry({
      onSelect: selection => scan({ selection_token: selection.selectionToken })
    });
    els.typedFolder.replaceChildren(typedFolder.element);
  }
  return typedFolder;
}

function renderScene() {
  const els = elements();
  if (!els?.scene) return;
  const view = folderSceneView(
    state.contextProgress || {
      scanning: state.scanning,
      failed: state.scanFailed,
      scanName: state.scanName,
      offer: state.offer
    }
  );
  els.scene.hidden = !view.visible;
  if (!view.visible) return;
  els.scene.dataset.phase = view.phase;
  els.scene.dataset.freshScan = String(state.freshScan);
  setText(els.sceneLabel, view.label, false);
  if (els.sceneFinds) {
    els.sceneFinds.replaceChildren();
    view.finds.forEach(find => {
      const badge = document.createElement('span');
      badge.textContent = find;
      els.sceneFinds.appendChild(badge);
    });
  }
  // Clone the already rendered identity, including custom portraits. No new
  // asset lookup, assistant name interpolation, or second appearance pipeline.
  const portrait = document.getElementById('personalAssistantPanelAvatar');
  if (els.sceneAvatar && portrait && els.sceneAvatar.innerHTML !== portrait.innerHTML) {
    els.sceneAvatar.replaceChildren(
      ...Array.from(portrait.childNodes, node => node.cloneNode(true))
    );
  }
}

// renderFacts draws a software review's rows: a label, a sentence, and, for a
// prerequisite, its state in words and a link to the page that fixes it. Every
// string is set as text, never as markup.
function renderFacts(list, rows) {
  if (!list) return;
  const items = Array.isArray(rows) ? rows : [];
  list.replaceChildren();
  list.hidden = items.length === 0;
  items.forEach(row => {
    const item = document.createElement('li');
    if (row.state) item.dataset.state = row.state;
    if (row.state) item.dataset.required = row.required ? 'true' : 'false';
    const label = document.createElement('strong');
    label.textContent = row.stateWord ? `${row.label} · ${row.stateWord}` : row.label;
    item.append(label, ` ${row.text}`);
    if (row.source) item.append(` Source: ${row.source}.`);
    if (row.href) {
      const link = document.createElement('a');
      link.href = row.href;
      link.textContent = row.linkLabel;
      item.append(link);
    }
    list.append(item);
  });
}

export function conversationFolderOfferView(offer, options = {}) {
  const view = folderOfferView(offer, options);
  if (offer?.conversation_id && offer.status === 'closed' && !offer.placement_handoff)
    return {
      ...view,
      question: 'This setup review is closed. It created no workspace.',
      reason: '',
      actions: []
    };
  if (!offer?.conversation_id || offer.status !== 'pending') return view;
  // A proposed group keeps its own controls. In a conversation the review is
  // closed with Keep chatting, never declined or postponed.
  if (view.structured)
    return {
      ...view,
      actions: [
        ...(view.actions || []).filter(
          action => action.decision !== 'no' && action.decision !== 'later'
        ),
        { id: 'keep-chatting', label: 'Keep chatting', style: 'link', closeReview: true }
      ]
    };
  const actions = (view.actions || []).filter(
    action =>
      action.decision !== 'no' &&
      action.decision !== 'later' &&
      (offer.needs_pick ||
        offer.capability ||
        offer.create_available ||
        (!action.modal && !action.create))
  );
  // A folder that already has a workspace, or whose workspaces could not be
  // read, has said why no setup is offered; that is not "unavailable here".
  // A software project's card always says what it offers and why: a review, a
  // workspace to open, or the reason neither is possible.
  // An inbox folder's card says the same of its own File Janitor setup.
  const softwareExplained = Boolean(offer.software) || isInboxFolderOffer(offer);
  if (!offer.needs_pick && !offer.capability && !offer.create_available && !softwareExplained)
    view.question =
      'Workspace setup is unavailable here. You can keep discussing the observed folder without creating one.';
  // A blocked review says only why it is blocked and how to refresh it; it does
  // not describe a confirmation that is not available.
  const blocked = ['changed', 'unavailable'].includes(offer.destination_status);
  if (!offer.needs_pick && !offer.capability && offer.create_available && !blocked) {
    for (let i = 0; i < actions.length; i++) {
      if (actions[i].modal)
        actions[i] = { id: 'rename', label: 'Adjust name', style: 'outline', rename: true };
    }
    const type = offer.blueprint ? offer.blueprint_label || offer.blueprint : 'Blank workspace';
    view.question += ` Type: ${type}. Confirming creates the workspace, links this selected folder, and seeds its existing read-only first ticket. That ticket runs only when you press Start first look; it then reads file contents under its workspace permissions. Provider and staffing steps keep their existing gates.`;
  }
  actions.push({ id: 'keep-chatting', label: 'Keep chatting', style: 'link', closeReview: true });
  return { ...view, actions };
}

// inboxPlacementConflict reads a refused placement's build_conflict into the
// card's choice, or null for any other refusal. Pure.
export function inboxPlacementConflict(error, offer, mode) {
  const build = error?.code === 'build_conflict' ? error.details?.build : null;
  if (!build?.id || !offer?.id) return null;
  return {
    offerId: String(offer.id),
    conversationId: String(offer.conversation_id || ''),
    mode: mode === 'map' ? 'map' : 'suggested',
    build: {
      id: String(build.id),
      name: String(build.name || '').trim(),
      version: Number(build.version) || 0,
      fromFolder: build.from_folder === true,
      cancellable: build.cancellable === true
    }
  };
}

// buildConflictView turns a card whose placement was refused because another
// draft holds the one slot into that choice: open the other draft, or cancel
// it and set this folder up. Cancel is offered only for a draft with nothing
// accepted or running; a draft another folder review handed off is reopened
// from that review, not from the dialog. Keep chatting stays. Pure.
export function buildConflictView(view, conflict, offer) {
  if (!conflict || !view || conflict.offerId !== String(offer?.id || '')) return view;
  if (!(view.actions || []).some(action => action.placement)) return view;
  const { build } = conflict;
  const subject = String(offer?.subject?.name || offer?.folder || '').trim() || 'this folder';
  const named = build.name ? `“${build.name}”` : 'An unnamed workspace draft';
  // A handed-off draft may be this same folder, reviewed in another conversation.
  const origin = build.fromFolder ? ' from another setup review' : '';
  const summary = !build.cancellable
    ? `${named} is being set up right now${origin}. Ori sets up one workspace at a time; set up ${subject} once it finishes.`
    : `${named} is still an unfinished workspace draft${origin}. Ori sets up one workspace at a time.`;
  // Opening loses nothing, so it leads; cancelling discards that draft.
  const actions = [];
  if (!build.fromFolder)
    actions.push({
      id: 'conflict-open',
      label: 'Open that draft',
      style: 'primary',
      conflictOpen: true
    });
  if (build.cancellable)
    actions.push({
      id: 'conflict-cancel',
      label: `Cancel it and set up ${subject}`,
      style: actions.length ? 'outline' : 'primary',
      conflictCancel: true
    });
  actions.push(...(view.actions || []).filter(action => !action.placement && action.closeReview));
  return { ...view, actions, conflictSummary: summary };
}

// briefFor is the brief the user typed on an offer's hire card, or null when
// they left the field as the plan wrote it.
function briefFor(offer) {
  return offer?.id && state.brief.offerId === offer.id && state.brief.typed
    ? state.brief.value
    : null;
}

// renderHire draws who the card hires and its one question. The field keeps
// what the user typed across re-renders (polls, a refused stale plan) and is
// never rewritten while it has focus.
function renderHire(els, hire, offer) {
  if (!els.hire) return;
  els.hire.hidden = !hire;
  if (!hire) return;
  setText(els.hireInitials, hire.agent.initials, false);
  setText(els.hireDetail, hire.agent.detail, false);
  // Identity is already in the full diagram. Keep this mount for the editable
  // goal/monitoring controls and for legacy records without a visual identity.
  const identity = els.hireDetail?.closest('.pa-folder__hire-agent');
  if (identity)
    identity.hidden = Boolean(
      (offer?.plan?.visual || offer?.setup?.visual) && (offer?.plan?.hire || offer?.setup?.hire)
    );
  if (els.briefField) els.briefField.hidden = !hire.brief;
  if (els.brief && hire.brief && document.activeElement !== els.brief) {
    const typed = briefFor(offer);
    els.brief.value = typed === null ? hire.brief.value : typed;
  }
  if (els.brief) els.brief.disabled = state.busy;
  // Watching is offered only by a plan that names it, and is off until ticked.
  if (els.monitoringField) els.monitoringField.hidden = !hire.monitoring;
  if (hire.monitoring && els.monitoring) {
    setText(els.monitoringLabel, hire.monitoring.label, false);
    setText(els.monitoringHint, hire.monitoring.hint, false);
    els.monitoring.checked = monitoringChosen(offer);
    els.monitoring.disabled = state.busy;
  }
}

// planWithWatching is the offer's plan as the card shows it: with the fifth line
// "Watching turned on" once the user ticked watching, so every list of what
// Hire and build will do says it. The digest is the plan's own; the tick is not in it.
export function planWithWatching(offer, chosen = monitoringChosen(offer)) {
  const plan = offer?.plan;
  if (!plan?.monitoring || !chosen) return plan || null;
  return {
    ...plan,
    lines: [
      ...(Array.isArray(plan.lines) ? plan.lines : []),
      {
        kind: 'mode',
        name: 'Watching turned on',
        detail:
          'Ori notices new files after a short settle time and proposes them for review. Nothing is filed by itself.'
      }
    ]
  };
}

// monitoringChosen is whether the user ticked watching on this offer's card.
function monitoringChosen(offer) {
  return Boolean(offer?.id) && state.monitoring.offerId === offer.id && state.monitoring.checked;
}

// What a stopped setup's card keeps under Full setup details, each with the
// element it sits in front of otherwise. Restored in this order, every anchor
// is back in place before a piece is put in front of it.
const STOPPED_TUCKED = [
  ['personalAssistantFolderRecommendation', '.folder-setup-decision'],
  ['personalAssistantFolderFindings', '#personalAssistantFolderRecommendation'],
  ['personalAssistantFolderRequirements', '#personalAssistantFolderHire'],
  ['personalAssistantFolderProgress', '#personalAssistantFolderProfile']
];

// arrangeStoppedCard lays a stopped setup's card out as headline, the one
// sentence and the way forward. What it found, the diagram, the progress
// chips and requirements already settled move under Full setup details;
// requirements the user must still settle stay in view, below the actions.
// Every other card has the review's order. A piece is moved only when its
// place changes, so a redraw never takes focus from inside it.
function arrangeStoppedCard(card, details, { stopped, outstanding, completed }) {
  if (!card || !details?.parentElement) return;
  const tucked = STOPPED_TUCKED.map(([id, anchor]) => [document.getElementById(id), anchor]);
  if (!stopped && !completed) {
    for (const [node, selector] of tucked) {
      const anchor = card.querySelector(selector);
      if (node && anchor && anchor.previousElementSibling !== node)
        anchor.parentElement.insertBefore(node, anchor);
    }
    return;
  }
  for (const [node] of [...tucked].reverse()) {
    if (!node) continue;
    if (node.id === 'personalAssistantFolderRequirements' && outstanding) {
      if (details.previousElementSibling !== node)
        details.parentElement.insertBefore(node, details);
    } else if (node.parentElement !== details) details.append(node);
  }
}

// Keep the original slots so completion can tuck settled evidence without
// cloning the card or leaving the next review in the completed layout.
const completionSlots = new Map();
const COMPLETED_TUCKED = [
  'personalAssistantFolderHire',
  'personalAssistantFolderOfferQuestion',
  'personalAssistantFolderOfferStructure',
  'personalAssistantFolderProfile',
  'personalAssistantFolderOfferCapability',
  'personalAssistantFolderLeadWhy'
];
function arrangeCompletedCard(details, completed) {
  for (const id of COMPLETED_TUCKED) {
    const node = document.getElementById(id);
    if (!node || !details) continue;
    if (!completionSlots.has(id)) {
      const marker = document.createComment(`${id} original slot`);
      node.before(marker);
      completionSlots.set(id, marker);
    }
    if (completed) {
      if (node.parentElement !== details) details.append(node);
    } else {
      const marker = completionSlots.get(id);
      if (node.parentNode !== marker.parentNode) marker.after(node);
    }
  }
}

function renderOffer(place) {
  const els = elements();
  if (!els?.offer) return;
  const focusedControl = document.activeElement;
  const focusedAction =
    state.reviewSlot && inOfferActions(document.activeElement)
      ? document.activeElement.dataset.folderAction
      : '';
  if (state.reviewSlot) window.PersonalAssistantTranscript?.beforeChange?.();
  // An Adjust sheet belongs to the offer it was opened on, while it is pending.
  if (
    structureAdjust &&
    (structureAdjust.offerId !== state.offer?.id || state.offer?.status !== 'pending')
  )
    closeStructureAdjust(false);
  const view = buildConflictView(
    conversationFolderOfferView(state.offer, {
      confirm: state.confirm,
      softwareAdjusting:
        Boolean(state.softwareAdjusting) && state.softwareAdjusting === state.offer?.id
    }),
    state.buildConflict,
    state.offer
  );
  const receipt = folderReceiptView(state.offer, {
    busy: state.firstLookBusy,
    message: state.firstLookMessage
  });
  const completion = setupCompletionView(state.offer, receipt);
  // Capture before evidence renderers retire obsolete controls. A completion
  // must not collapse the area the reader was using, even if that control's
  // old authority is correctly removed by the canonical update.
  const completingEvidenceFocus = Boolean(
    completion.ready &&
    (document.getElementById('personalAssistantFolderDetails')?.contains(focusedControl) ||
      [...STOPPED_TUCKED.map(([id]) => id), ...COMPLETED_TUCKED].some(id =>
        document.getElementById(id)?.contains(focusedControl)
      ))
  );
  els.offer.classList.toggle('pa-folder__offer--completed', completion.ready);
  setText(
    document.getElementById('personalAssistantFolderCompletionFacts'),
    completion.facts || ''
  );
  const firstLook = receipt.firstLook || { visible: false };
  const result = completedTaskView(state.offer, firstLook, completion);
  const taskPanel = document.getElementById('personalAssistantFolderOptionalTask');
  const taskActions = document.getElementById('personalAssistantFolderTaskActions');
  const separateTask = Boolean(taskPanel && receipt.visible && firstLook.visible);
  const showTask = separateTask && setupTaskVisible(firstLook, completion);
  if (taskPanel) {
    taskPanel.hidden = !showTask;
    taskPanel.classList.toggle('folder-task-result', result.visible);
    setText(
      document.getElementById('personalAssistantFolderTaskLabel'),
      result.visible ? '' : 'Optional project ticket · separate from setup'
    );
    setText(
      document.getElementById('personalAssistantFolderTaskTitle'),
      result.visible
        ? result.title
        : state.offer?.first_task?.description || 'Optional project ticket'
    );
    const disclosure = document.getElementById('personalAssistantFolderTaskDisclosure');
    const execution = document.getElementById('personalAssistantFolderTaskDetails');
    if (execution && disclosure) {
      const key = `${state.offer?.conversation_id || ''}:${state.offer?.id || ''}`;
      if (execution.dataset.offer !== key) execution.open = false;
      execution.dataset.offer = key;
      execution.hidden = !result.visible;
      if (result.visible) {
        if (disclosure.parentElement !== execution) execution.append(disclosure);
      } else if (disclosure.parentElement !== taskPanel) execution.before(disclosure);
    }
    setText(
      document.getElementById('personalAssistantFolderTaskDisclosure'),
      separateTask ? folderTaskDisclosure(state.offer.first_task) : ''
    );
    setText(
      document.getElementById('personalAssistantFolderTaskStatus'),
      separateTask && !result.visible ? firstLook.status || firstLook.message : ''
    );
  }
  // A canonical conversation reload can replace this card. Do not let a fast
  // press mutate its offer while that older read is still being hydrated.
  const actionBusy = state.busy || conversationReviewLoading() || prerequisites.active();
  // The one offer card is a reply in the conversation while the flow runs
  // there, and a card in Needs you when it was found waiting on load (counted
  // on Today's strip while that is folded). It is moved, never copied, so its
  // controls and their handlers stay the same.
  const needs = place === 'needs' && els.needs;
  const inlineHome = state.reviewSlot || (needs ? els.needs : els.root);
  const home = musicSetupOffer(state.offer) ? musicSetupDialog().host || inlineHome : inlineHome;
  if (els.offer.parentElement !== home) home.append(els.offer);
  // A card that leaves this tab's conversation for Needs you opens the strip
  // once (personal-assistant-needs-reveal.js); one found waiting does not.
  const offerKey = state.offer?.id ? `folder-offer:${state.offer.id}` : '';
  if (place === 'thread') claimNeedsItem(offerKey);
  else if (needs && offerKey && els.offer.dataset.placement !== 'needs')
    window.PersonalAssistantToday?.reveal?.('folder', { key: offerKey, item: els.offer });
  els.offer.dataset.placement = place;
  els.offer.hidden = !view.visible || place === 'none';
  els.root.dataset.state = view.visible
    ? `offer-${view.verdict}`
    : state.chooserOpen
      ? 'chooser'
      : 'idle';
  if (!view.visible) return;
  els.offer.dataset.verdict = view.verdict;
  els.offer.dataset.status = view.status;
  if (els.headline) {
    els.headline.replaceChildren();
    const headline = completion.ready
      ? segments([completion.headline])
      : receipt.visible
        ? segments([
            {
              text:
                receipt.homeName ||
                receipt.rows?.find(row => row.kind === 'workspace')?.name ||
                state.offer.subject?.name ||
                'Workspace'
            },
            receipt.gone ? ' was deleted' : ' · Saved setup receipt'
          ])
        : view.setup
          ? segments([
              { text: state.offer.subject?.name || state.offer.folder || 'Setup' },
              view.setup.status !== 'stopped'
                ? ' · setting up'
                : view.setup.ask
                  ? ` needs you to ${view.setup.ask}`
                  : ' needs you'
            ])
          : view.headline;
    headline.forEach(part => {
      if (part.strong) {
        const strong = document.createElement('strong');
        strong.textContent = part.text;
        els.headline.appendChild(strong);
      } else {
        els.headline.append(part.text);
      }
    });
  }
  renderFolderFindings(document.getElementById('personalAssistantFolderFindings'), {
    offer: state.offer
  });
  renderHire(els, view.hire, state.offer);
  const confirmTitle = document.getElementById('personalAssistantFolderConfirmTitle');
  if (confirmTitle)
    confirmTitle.textContent = musicSetupOffer(state.offer)
      ? 'Choices & requirements'
      : 'Confirm setup';
  if (confirmTitle)
    confirmTitle.hidden = Boolean(
      receipt.visible || view.setup || !folderOfferWaiting(state.offer)
    );
  globalThis.OriFolderSetupVisual.renderRequirements(
    document.getElementById('personalAssistantFolderRequirements'),
    receipt.visible || state.offer?.declined ? {} : { offer: state.offer }
  );
  renderFolderPrerequisites(
    document.getElementById('personalAssistantFolderRequirements'),
    receipt.visible || state.offer?.declined ? null : state.offer,
    prerequisites,
    {
      blocked: state.busy || conversationReviewLoading(),
      openWizard: (kind, trigger) => void openSourcePluginWizard(kind, trigger)
    }
  );
  pluginSetupWizard.sync();
  setText(
    document.getElementById('personalAssistantFolderActionSummary'),
    view.conflictSummary ||
      (view.plan && !view.setup && !receipt.visible ? confirmationSummary(view.plan) : '')
  );
  const diagram = document.getElementById('personalAssistantFolderVisual');
  if (diagram) {
    diagram.hidden = !folderDiagramVisible(state.offer, receipt.visible);
    if (!diagram.hidden)
      globalThis.OriFolderSetupVisual.renderDiagram(diagram, { offer: state.offer });
    else diagram.replaceChildren();
    els.offer.classList.toggle('pa-folder__offer--visual', !diagram.hidden);
    const recommendation = document.getElementById('personalAssistantFolderRecommendation');
    if (recommendation) {
      recommendation.hidden = diagram.hidden;
      recommendation.querySelector('h3').textContent = receipt.visible
        ? 'Setup result'
        : 'Recommendation:';
    }
    // The diagram already names the proposed workspace and agent. Keep the
    // recognition reason above it rather than repeating the hire headline.
    if (!diagram.hidden && !receipt.visible && !view.setup && view.hire && els.headline)
      els.headline.hidden = true;
    else if (els.headline) els.headline.hidden = false;
  }
  globalThis.OriFolderPlanLines.renderEntryChoice(
    document.getElementById('personalAssistantFolderEntryChoice'),
    receipt.visible ? null : state.offer?.setup || state.offer?.plan,
    {
      readOnly: Boolean(state.offer?.setup),
      disabled:
        state.busy ||
        conversationReviewLoading() ||
        prerequisites.active() ||
        Boolean(
          sourceCreationReview &&
          (!musicSetupOffer(state.offer) ||
            sourceCreationReview.pending ||
            sourceCreationReview.result)
        ) ||
        Boolean(state.offer?.needs_pick),
      onChange: name => void chooseProjectEntry(name)
    }
  );
  globalThis.OriFolderSetupVisual.renderConsequences(
    document.getElementById('personalAssistantFolderConsequences'),
    !state.offer?.setup && !receipt.visible ? planWithWatching(state.offer) : null
  );
  globalThis.OriFolderSetupVisual.renderProgress(
    document.getElementById('personalAssistantFolderProgress'),
    state.offer?.setup
  );
  renderProfileLine(document.getElementById('personalAssistantFolderProfile'), receipt.profile);
  const details = document.getElementById('personalAssistantFolderDetails');
  const stopped = view.setup?.status === 'stopped' && !receipt.visible;
  if (details) {
    // A stopped setup opens collapsed, and collapses when a run stops, so the
    // card leads with what it needs. Otherwise the user's choice is kept.
    const id = state.offer?.id || '';
    const key = `${state.offer?.conversation_id || ''}:${id}:${completion.ready ? 'completed' : stopped ? 'stopped' : 'review'}`;
    const focused = Boolean(
      completingEvidenceFocus ||
      details.contains(document.activeElement) ||
      (completion.ready &&
        [...STOPPED_TUCKED.map(([id]) => id), ...COMPLETED_TUCKED].some(id =>
          document.getElementById(id)?.contains(document.activeElement)
        ))
    );
    details.open = completionDisclosureOpen({
      sameState: details.dataset.offer === key,
      open: details.open,
      focused,
      compact: completion.ready || stopped,
      hasPlan: Boolean(state.offer?.plan)
    });
    details.dataset.offer = key;
    details.querySelector(':scope > summary').textContent = completion.ready
      ? 'Setup details'
      : 'Full setup details';
    arrangeStoppedCard(els.offer, details, {
      stopped,
      completed: completion.ready,
      outstanding:
        stopped &&
        globalThis.OriFolderSetupVisual.requirementsOutstanding?.({ offer: state.offer }) === true
    });
  }
  arrangeCompletedCard(details, completion.ready);
  setText(
    els.question,
    state.offer?.software && view.plan
      ? 'Review the setup before anything is created.'
      : view.question,
    false
  );
  if (els.structure) {
    // The proposed group and its member workspaces, drawn by the same renderer
    // as the proposal under a reply.
    els.structure.replaceChildren();
    els.structure.hidden = !view.structure;
    if (view.structure)
      els.structure.append(
        renderProposal(view.structure, document, window.OriWorkspaceBuildingArt)
      );
  }
  if (els.nameLabel)
    els.nameLabel.hidden = !(
      view.adjusting === true ||
      (state.reviewSlot &&
        state.editingName &&
        state.offer?.status === 'pending' &&
        !state.offer?.capability &&
        !state.offer?.software)
    );
  if (els.workspaceName && document.activeElement !== els.workspaceName)
    els.workspaceName.value = state.workspaceName;
  if (els.assistantLabel) els.assistantLabel.hidden = view.adjusting !== true;
  if (els.assistantName && document.activeElement !== els.assistantName)
    els.assistantName.value = state.assistantName;
  renderFacts(els.evidence, view.evidence);
  // Before setup the list is what the setup needs; once a project is set up it
  // is what its assessment needs and can use, read now.
  renderFacts(
    els.prerequisites,
    firstLook.visible && firstLook.readiness?.length ? firstLook.readiness : view.prerequisites
  );
  setText(els.capability, view.capabilityDetail);
  setText(els.recognitionLine, view.recognitionLine);
  setText(els.needsLine, view.needsLine);
  renderHidden(els.hidden, capabilityHiddenView(state.offer));
  setText(els.reason, view.reason, false);
  if (els.why) els.why.hidden = !view.reason;
  // The host's reason for which of a folder's two hires leads, in view on the card.
  const leadWhy = document.getElementById('personalAssistantFolderLeadWhy');
  if (leadWhy) {
    leadWhy.hidden = !view.leadReason;
    setText(
      document.getElementById('personalAssistantFolderLeadReason'),
      view.leadReason || '',
      false
    );
  }
  if (els.receipt) {
    els.receipt.hidden = !receipt.visible;
    // A group's receipt is a list of workspaces to open: one to a row.
    els.receipt.dataset.layout = receipt.visible && receipt.group ? 'list' : 'grid';
    renderReceiptRows(els.receipt, receipt.visible ? receipt.rows : []);
  }
  renderMapRow(els.map, receipt.visible ? receipt.map : null);
  // What the agent found, once its first look has finished, and for an
  // assessment the one next request it suggested. Both are text the model
  // wrote: they are set as text, never as markup.
  setText(
    els.result,
    result.visible ? result.excerpt || 'The run finished. No saved excerpt is available here.' : ''
  );
  if (els.result && result.visible && result.next) {
    const label = document.createElement('strong');
    label.textContent = 'Suggested next ticket: ';
    els.result.append(document.createElement('br'), label, result.next);
    els.result.hidden = false;
  }
  if (els.homeStaffing)
    window.FolderHomeStaffing?.mount(els.homeStaffing, {
      owner: `${state.reviewGeneration}:${state.offer?.id || ''}`,
      view: state.offer?.setup
        ? null
        : state.offer?.home_staffing || state.offer?.plan?.home_staffing,
      disabled: actionBusy,
      onAction: reviewFolderHomeStaffing
    });
  if (els.plan) {
    // After a hire, its agent's first look follows the receipt as two lines.
    const look = !view.setup && !view.plan && receipt.visible ? receipt.hireLook : null;
    let lines = view.setup?.lines || view.plan?.lines || (look?.visible ? look.lines : []);
    // Ticking watching adds its fifth line before the click; a run carries its own.
    if (!view.setup && view.plan?.lines && view.hire?.monitoring && monitoringChosen(state.offer))
      lines = [...lines, { kind: 'mode', name: view.hire.monitoring.line, detail: '', state: '' }];
    // A single song's plan here is the Home's half, closed by its Portfolio
    // Manager's suggestion; the song's own half is the Home's card.
    renderSetupLines(els.plan, lines, document, {
      sections: handoffNames(state.offer?.setup || state.offer?.plan),
      half: 'home'
    });
    els.plan.hidden = !lines.length;
    els.plan.dataset.mode = view.setup ? view.setup.status : look?.visible ? 'look' : 'plan';
    setText(els.lookNote, look?.visible ? look.footnote : '');
    // A hire's lines are what happens besides the hire, under their heading.
    const heading = !view.setup && lines.length ? view.hire?.linesHeading || '' : '';
    els.plan.setAttribute('aria-label', heading || 'What Set up does');
    if (els.planHeading) {
      els.planHeading.hidden = !heading;
      setText(els.planHeadingText, heading, false);
      els.planHeading.querySelector('[data-folder-action]')?.remove();
      const adjust = heading && !diagram ? view.hire.adjust : null;
      if (adjust) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm btn-link pa-folder__plan-adjust';
        button.dataset.folderAction = adjust.id;
        button.textContent = adjust.label;
        button.disabled = actionBusy;
        button.addEventListener('click', () => runAction(adjust));
        els.planHeading.append(button);
      }
    }
  }
  if (els.actions) {
    const restore = receipt.gone?.workspaceId ? receipt.gone : null;
    els.actions.hidden =
      view.decided &&
      !receipt.route &&
      !receipt.homeRoute &&
      !restore &&
      !(firstLook.visible && firstLook.actions.length) &&
      (!view.resume || !(view.actions || []).length);
    const showView = !receipt.route && !receipt.homeRoute && (!view.decided || view.resume);
    // The row is rebuilt only when what it offers changes: a poll that redraws
    // a running look's card must not swap Stop out from under a click.
    const signature = JSON.stringify({
      offer: state.offer?.id || '',
      look: firstLook.visible ? firstLook.actions : null,
      showTask,
      route: receipt.route || '',
      open: receipt.openLabel || '',
      home: receipt.homeRoute || '',
      completion,
      restore: restore?.workspaceId || '',
      actions: showView ? view.actions : null,
      busy: actionBusy || state.restoreBusy
    });
    const rebuild = els.actions.dataset.signature !== signature;
    els.actions.dataset.signature = signature;
    const headActions = offerHeadActions();
    if (rebuild) {
      els.actions.replaceChildren();
      headActions?.replaceChildren();
      taskActions?.replaceChildren();
    }
    if (rebuild && firstLook.visible) {
      // The first look's own actions: its one primary (Start first look, Try
      // again, or the report) and the workspace as the other.
      firstLook.actions.forEach(action => {
        if (separateTask && !showTask && action.id !== 'open') return;
        const style =
          action.style === 'primary' || (completion.ready && action.id === 'open')
            ? 'btn-primary'
            : 'btn-outline-secondary';
        const control = document.createElement(action.href ? 'a' : 'button');
        control.className = `btn btn-sm ${style}`;
        control.dataset.folderAction = action.id;
        control.textContent = action.label;
        if (action.href) {
          control.href = action.href;
        } else {
          control.type = 'button';
          control.disabled = actionBusy || action.busy === true;
          control.addEventListener(
            'click',
            () => void (action.stop ? stopFirstLook() : startFirstLook())
          );
        }
        if (separateTask && action.id !== 'open') taskActions.append(control);
        else {
          if (separateTask && action.id === 'open') control.textContent = 'Open workspace';
          els.actions.append(control);
        }
      });
    } else if (rebuild && receipt.route) {
      const open = document.createElement('a');
      open.className = 'btn btn-sm btn-primary';
      open.href = completion.ready ? completion.href : receipt.route;
      open.dataset.folderAction = 'open';
      open.textContent = completion.ready ? completion.openLabel : receipt.openLabel;
      els.actions.append(open);
      if (completion.ready && receipt.batch) {
        const batch = document.createElement('a');
        batch.className = 'btn btn-sm btn-outline-secondary';
        batch.href = receipt.route;
        batch.textContent = receipt.openLabel;
        els.actions.append(batch);
      }
    } else if (rebuild && restore) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-sm btn-primary';
      button.dataset.folderAction = 'restore-workspace';
      button.textContent = state.restoreBusy ? 'Restoring…' : restore.restoreLabel;
      button.disabled = actionBusy || state.restoreBusy;
      button.addEventListener('click', () => void restoreOutcomeWorkspace());
      els.actions.append(button);
    }
    if (rebuild && receipt.homeRoute) {
      const home = document.createElement('a');
      home.className = 'btn btn-sm btn-outline-secondary';
      home.href = receipt.homeRoute;
      home.textContent = 'Review this link in the Home library';
      els.actions.append(home);
    }
    if (rebuild && showView) {
      const actions = [
        ...view.actions,
        ...(diagram && view.hire?.adjust ? [view.hire.adjust] : [])
      ];
      actions.forEach(action => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className =
          action.style === 'primary'
            ? 'btn btn-sm btn-primary'
            : action.style === 'outline'
              ? 'btn btn-sm btn-outline-secondary'
              : 'btn btn-sm btn-link';
        button.dataset.folderAction = action.id;
        button.textContent =
          !action.disabled && musicSetupOffer(state.offer) && action.oneCard && !state.offer.setup
            ? 'Return to setup review'
            : action.label;
        button.disabled = actionBusy || action.disabled === true;
        button.addEventListener('click', () => runAction(action));
        // Remove sits beside the headline, where a way out is looked for; the
        // row below keeps the way forward. Its confirm returns to the row.
        if (action.remove && headActions) {
          button.setAttribute('aria-describedby', 'personalAssistantFolderOfferHeadline');
          headActions.appendChild(button);
        } else els.actions.appendChild(button);
      });
    }
    // Written only on change: the transcript re-anchors on every mutation.
    const headHidden = !headActions?.childElementCount;
    if (headActions && headActions.hidden !== headHidden) headActions.hidden = headHidden;
  }
  if (els.offerNote) {
    // A one-card run says what it is doing; a stopped one already said what it
    // needs in the question, so the outcome note would only repeat it.
    // The first look speaks on the same line: that it is running, why it cannot
    // start, or what its click will cost.
    const lookNote =
      firstLook.visible && !separateTask
        ? firstLook.status || firstLook.message || firstLook.hint
        : '';
    // The accepted shared surface owns uncertainty/result copy. An older
    // conversation restore note must not still promise “nothing is set up”.
    const acceptedReview =
      sourceCreationReview &&
      sourceReviewCurrent(sourceCreationReview) &&
      !sourceCreationReview.editing &&
      (sourceCreationReview.pending || sourceCreationReview.result);
    const note = acceptedReview
      ? ''
      : state.progress ||
        state.restoreMessage ||
        (receipt.gone ? receipt.gone.message : '') ||
        lookNote ||
        // Projects the scan found wait for the map: that is the next step,
        // said where the result is read (folder-to-map-handoff FR-5).
        (receipt.home && runSongs.offerID === String(state.offer?.id || '')
          ? homeWaitingNote(receipt.homeName, runSongs.toSetUp)
          : '') ||
        (view.setup
          ? view.setup.statusLine
          : view.decided && !receipt.visible
            ? folderOutcomeNote(state.offer)
            : '');
    els.offerNote.replaceChildren();
    els.offerNote.hidden = !note;
    if (note) {
      els.offerNote.append(note);
      const route = String(state.offer?.outcome?.route || '').trim();
      if (view.status === 'resolved' && !receipt.visible && route.startsWith('/')) {
        const link = document.createElement('a');
        link.href = route;
        link.textContent = 'Open it';
        els.offerNote.append(' ', link);
      }
    }
  }
  if (
    focusedAction &&
    !inOfferActions(document.activeElement) &&
    !document.getElementById('personalAssistantPanel')?.hidden
  ) {
    const controls = offerActionControls();
    const replacement =
      controls.find(control => control.dataset.folderAction === focusedAction) ||
      (['place-review', 'suggested-setup'].includes(focusedAction) &&
        controls.find(control => control.dataset.folderAction === 'placement-resume'));
    const control = replacement || els.offer;
    if (!replacement) control.tabIndex = -1;
    control.focus({ preventScroll: true });
  }
  if (
    focusedControl?.isConnected &&
    els.offer.contains(focusedControl) &&
    document.activeElement === document.body &&
    !focusedControl.closest('[hidden]')
  )
    focusedControl.focus({ preventScroll: true });
  if (
    completingEvidenceFocus &&
    !focusedControl?.isConnected &&
    document.activeElement === document.body
  )
    details?.querySelector(':scope > summary')?.focus({ preventScroll: true });
  if (state.reviewSlot) window.PersonalAssistantTranscript?.changed?.();
}

function render() {
  const els = elements();
  if (!els) return;
  const place = folderPlacement({
    available: state.available,
    inThread: state.inThread,
    pinned: state.pinned,
    offer: state.offer
  });
  els.root.hidden = Boolean(state.reviewSlot) || place !== 'thread';
  if (els.request) els.request.hidden = !(place === 'thread' && state.userAsked);
  window.PersonalAssistantPanel?.setFolderBusy?.(state.available && folderChipBusy(state));
  if (!state.available) {
    if (els.offer) els.offer.hidden = true;
    return;
  }
  renderChooser();
  renderOffer(state.reviewSlot ? 'thread' : place);
  renderFolderAgent(els);
  renderScene();
  if (state.reviewSlot && els.scene) els.scene.hidden = true;
  renderHomeSongs();
  renderSourceCreationReview();
  renderMusicSetupEntry(state.reviewSlot ? 'thread' : place);
  announceFinishedRun();
  syncSetupPolling();
}

// enterThread starts the flow in the conversation, or keeps it there. When the
// user asked, their request is shown, the turn becomes the latest thing in the
// conversation, and Home is told so it can fold what is above. The assistant's
// own first-folder prompt does neither: it is a message, not a request.
function enterThread({ byUser }) {
  state.inThread = true;
  state.pinned = '';
  if (!byUser) return;
  state.userAsked = true;
  const els = elements();
  if (els?.thread && els.thread.lastElementChild !== els.root) els.thread.append(els.root);
  try {
    document.dispatchEvent(
      new CustomEvent('personal-assistant:folder-started', { detail: { by: 'user' } })
    );
  } catch (_) {
    // Listeners only tidy their own surface; none is required to start.
  }
}

// renderHidden draws the one line that says what the card does not lead with,
// and its Show. The line is text; Show sends only the host's domain.
function renderHidden(node, view) {
  if (!node) return;
  const key = view.visible ? `${state.offer?.id || ''}:${view.domain}` : '';
  if (node.dataset.hiddenKey === key) return;
  node.dataset.hiddenKey = key;
  node.replaceChildren();
  node.hidden = !view.visible;
  if (!view.visible) return;
  const show = document.createElement('button');
  show.type = 'button';
  show.className = 'btn btn-sm btn-link pa-folder__hidden-show';
  show.textContent = 'Show';
  show.disabled = state.busy;
  show.addEventListener('click', () => void forgetDecline({ domain: view.domain }));
  node.append(`${view.text} · `, show);
}

// forgetDecline undoes one earlier No thanks (Ask again, Show) and draws the
// card again from the offer as it is now. Nothing is scanned or set up.
async function forgetDecline(body) {
  if (state.busy) return;
  const offerId = state.offer?.id || '';
  const generation = state.reviewGeneration;
  state.busy = true;
  showError('');
  render();
  try {
    const response = await fetch(`${DIGEST_ENDPOINT}/forget`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    });
    const payload = await readJSON(response);
    if (!response.ok) {
      showError(String(payload?.error || 'That could not be changed right now. Try again.'));
      return;
    }
    if (!offerId || generation !== state.reviewGeneration) return;
    const fresh = await fetch(`${DIGEST_ENDPOINT}?offer_id=${encodeURIComponent(offerId)}`, {
      headers: { Accept: 'application/json' }
    });
    const current = fresh.ok ? (await readJSON(fresh))?.folder_digest?.offer : null;
    if (
      current?.id === offerId &&
      generation === state.reviewGeneration &&
      state.offer?.id === offerId
    ) {
      state.offer = current;
      state.confirm = '';
      announceOffer();
    }
  } catch (_) {
    showError('That could not be changed right now. Try again.');
  } finally {
    state.busy = false;
    render();
  }
}

// runAction carries out one of the offer's actions, wherever its button was
// pressed: the panel's card or the mission card (act below).
function conversationReviewLoading() {
  if (!state.offer?.conversation_id) return false;
  const context = globalThis.window?.PersonalAssistantFolderContext?.current?.();
  return Boolean(
    globalThis.window?.PersonalAssistantConversation?.isLoading?.() ||
    (context?.conversationId === state.offer.conversation_id && context.pending)
  );
}

async function repickConversationReview(offer) {
  const conversation = window.PersonalAssistantConversation;
  if (offer.conversation_id !== conversation?.currentId?.()) {
    if (!(await conversation?.resume?.(offer.conversation_id))) return;
  }
  // The Home attention card may name a different saved conversation. Reopen
  // that owner before selecting a folder, and never redirect a newer target.
  if (
    conversation?.currentId?.() !== offer.conversation_id ||
    state.offer?.id !== offer.id ||
    state.offer?.status === 'resolved' ||
    document.getElementById('personalAssistantPanel')?.hidden
  )
    return;
  await window.PersonalAssistantFolderContext?.open?.();
}

function runAction(action) {
  if (conversationReviewLoading()) return;
  if (
    !action.sourceHandoff &&
    musicSetupOffer(state.offer) &&
    (action.journey ||
      action.adjustStructure ||
      action.structureGroup ||
      action.href ||
      action.repick) &&
    musicSetupDialog().owns(musicDialogReference)
  ) {
    const ref = musicDialogReference;
    void musicSetupDialog()
      .suspend()
      .then(hidden => {
        if (hidden && musicDialogCurrent(ref)) runAction({ ...action, sourceHandoff: true });
      });
    return;
  }
  if (action.homeMap) {
    void navigateFolderHomeMap(action.homeID, action.homeMap);
    return;
  }
  if (action.forget) {
    void forgetDecline(action.forget);
    return;
  }
  if (action.closeReview) {
    void window.PersonalAssistantFolderSetup?.closeReview?.(state.offer);
    return;
  }
  if (action.conflictOpen) {
    // Opening the other draft changes nothing here; this card keeps its
    // choice for when the person comes back.
    resumeWorkspaceBuild();
    return;
  }
  if (action.conflictCancel) {
    void cancelConflictingBuild();
    return;
  }
  if (action.swapCandidate) {
    // The other hire of a folder that holds a project beside loose files: its
    // own review takes this one's place, and nothing is created.
    window.PersonalAssistantFolderSetup?.reviewCandidate?.(action.swapCandidate);
    return;
  }
  if (action.rename) {
    state.editingName = true;
    render();
    elements()?.workspaceName?.focus();
    return;
  }
  if (action.structureGroup) {
    // A conversation's review is changed through that conversation: its Adjust
    // sheet opens on the group, with the Home still one of its two choices.
    if (state.offer?.conversation_id) {
      const trigger = elements()?.actions?.querySelector('[data-folder-action="group"]');
      const structure = state.offer.structure;
      window.PersonalAssistantFolderSetup?.adjustStructure?.(trigger, {
        ...structure,
        group: { ...structure.group, type: 'group', name: structure.folder }
      });
    } else void proposeGroupInstead();
    return;
  }
  if (action.adjustStructure) {
    // The sheet is the composer's own: Done sends the choices to the review
    // this card belongs to, and the card is drawn again from what was saved.
    const trigger = elements()?.actions?.querySelector('[data-folder-action="adjust"]');
    if (state.offer?.conversation_id)
      window.PersonalAssistantFolderSetup?.adjustStructure?.(trigger, state.offer.structure);
    else openStructureAdjust();
    return;
  }
  if (action.repick && state.offer?.conversation_id) {
    void repickConversationReview(state.offer);
    return;
  }
  if (action.open) {
    openChooser();
    return;
  }
  if (action.repick) {
    // Straight to the dialog where there is one; the chips otherwise.
    if (state.digest?.picker_available === true) scan({ picker: true });
    else openChooser('assisted');
    return;
  }
  if (action.remove) {
    state.confirm = 'remove';
    showError('');
    render();
    announceOffer();
    focusFolderAction('remove-keep');
    // The question is above the buttons: bring the whole confirm into view.
    window.PersonalAssistantTranscript?.revealControl?.(elements()?.question, true);
    return;
  }
  if (action.removeKeep) {
    state.confirm = '';
    showError('');
    render();
    announceOffer();
    focusFolderAction('remove');
    return;
  }
  if (action.removeConfirm) {
    void removeSetup();
    return;
  }
  if (action.confirm || action.back) {
    state.confirm = action.back ? '' : String(action.confirm);
    render();
    announceOffer();
    return;
  }
  if (action.recheck) {
    if (!window.PersonalAssistantFolderSetup?.recheckReview?.(state.offer, document.activeElement))
      showError(
        'This review is no longer current. Reopen its conversation or select the folder again. Your draft is unchanged.'
      );
    return;
  }
  if (action.href) {
    if (action.newTab) {
      const tab = window.open(action.href, '_blank');
      if (tab) tab.opener = null;
      else
        showError(
          'The setup tab was blocked. Allow a new tab and try this action again. Your folder and draft are unchanged.'
        );
    } else window.location.assign(action.href);
    return;
  }
  if (action.candidate) {
    void chooseCandidate(action);
    return;
  }
  if (action.softwareReview) {
    void reviewSoftware();
    return;
  }
  if (action.softwareAdjust) {
    // The fields start from the names the plan uses now, as the server gave them.
    const software = state.offer?.software || {};
    state.softwareAdjusting = state.offer?.id || '';
    state.workspaceName = String(software.workspace_name || state.offer?.subject?.name || '');
    state.assistantName = String(software.assistant || '');
    showError('');
    render();
    elements()?.workspaceName?.focus();
    return;
  }
  if (action.softwareCancel) {
    state.softwareAdjusting = '';
    showError('');
    render();
    focusFolderAction('adjust');
    return;
  }
  if (action.softwareSave) {
    void saveSoftwareNames();
    return;
  }
  if (action.placement) {
    void startInboxPlacement(action.placement);
    return;
  }
  if (action.oneCard) {
    startOneCardSetup(action);
    return;
  }
  if (action.journey) {
    void startCapabilityJourney();
    return;
  }
  if (action.modal) {
    startProjectOutcome(action);
    return;
  }
  if (action.manual === 'file-janitor') {
    startManualTidy();
    return;
  }
  decide(action);
}

// folderDiagramVisible says whether an offer card draws the setup diagram: for a
// receipt, or when the saved run or plan carries visual data. A run saved before
// the diagram existed has none, and the renderer's placeholder ("Setup preview",
// "Not reviewed", "No destination proposed") would read as state the card does
// not know.
export function folderDiagramVisible(offer, receiptVisible = false) {
  // The scene draws the setup's result as it stands; a deleted workspace has
  // none, and the card says so instead.
  if (workspaceGoneView(offer)) return false;
  return Boolean(receiptVisible || offer?.setup?.visual || offer?.plan?.visual);
}

// removeFailureSentence is what a refused or failed Remove tells the user. The
// confirm stays, so they can read it and choose Keep or try again.
export function removeFailureSentence(payload) {
  if (payload?.reason === 'setup_running') return 'Setup is still running. Wait for it to stop.';
  if (payload?.reason === 'offer_decided') return 'This setup already moved on. Reload to see it.';
  return String(payload?.error || 'That could not be saved. Try again.');
}

// removeSetup is the confirmed Remove: the server closes the stopped setup, and
// the card leaves every place it was shown. Nothing the setup made is touched.
async function removeSetup() {
  const offer = state.offer;
  if (!offer?.id || state.busy || state.confirm !== 'remove') return;
  const generation = state.reviewGeneration;
  state.busy = true;
  showError('');
  render();
  let removed = false;
  try {
    const response = await fetch(
      `${DIGEST_ENDPOINT}/offers/${encodeURIComponent(offer.id)}/abandon`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ request_id: requestId() })
      }
    );
    const payload = await readJSON(response);
    if (generation !== state.reviewGeneration || state.offer?.id !== offer.id) return;
    if (!response.ok) {
      showError(removeFailureSentence(payload));
      return;
    }
    removed = true;
    const folder = String(offer.folder || offer.subject?.name || '').trim() || 'The folder';
    const note = `${folder} setup removed. Show the folder again to start over.`;
    setText(elements()?.offerNote, note);
    state.offer = null;
    state.pinned = '';
    state.confirm = '';
    state.progress = '';
    sayInConversation(note);
    announceOffer();
    // Today's Needs you list and every count read the board again.
    firstLookMoved();
  } catch (_) {
    if (generation === state.reviewGeneration) showError('That could not be saved. Try again.');
  } finally {
    state.busy = false;
    render();
    if (removed) focusAfterRemove();
  }
}

// focusAfterRemove puts focus where the user starts over: the Add folder chip
// when it shows, else the composer.
function focusAfterRemove() {
  const chip = document.getElementById('personalAssistantFolderChip');
  const target =
    chip && !chip.hidden && !chip.closest('[hidden]')
      ? chip
      : document.getElementById('personalAssistantInput');
  target?.focus?.({ preventScroll: true });
}

const SETUP_POLL_MS = 1500;
let setupPollTimer = null;
const acceptedSetups = new Set();

// Bound setup replies/polls cannot take over a different conversation's card.
// Existing standalone journeys retain their independent lifetime.
export function folderReviewResponseCurrent(offer, generation, currentGeneration, currentOffer) {
  return (
    !offer?.conversation_id || (generation === currentGeneration && offer.id === currentOffer?.id)
  );
}

function reviewResponseGuard(offer) {
  const generation = state.reviewGeneration;
  return () => folderReviewResponseCurrent(offer, generation, state.reviewGeneration, state.offer);
}

async function startInboxPlacement(mode) {
  const offer = state.offer;
  const manager = window.sessionManager;
  if (!offer?.conversation_id || state.busy || !manager?.openInboxWorkspacePlacement) return;
  const current = reviewResponseGuard(offer);
  const context = window.PersonalAssistantFolderContext?.current?.();
  const input = inboxPlacementRequest(offer, context, {
    brief: briefFor(offer),
    name: state.workspaceName || undefined,
    monitoring: monitoringChosen(offer)
  });
  if (!input) {
    showError(
      'Reopen this folder’s current conversation review before placing its workspace. Nothing was created.'
    );
    return;
  }
  const invoker = document.activeElement;
  const sourceCurrent = () => {
    const latest = window.PersonalAssistantFolderContext?.current?.();
    return (
      current() &&
      latest?.conversationId === input.conversation_id &&
      latest?.revision === input.source_revision &&
      latest?.observation?.id === input.observation_id
    );
  };
  state.busy = true;
  state.buildConflict = null;
  showError('');
  render();
  try {
    await manager.openInboxWorkspacePlacement(input, {
      mode,
      current: sourceCurrent,
      invoker,
      onReturn: () => {
        if (!sourceCurrent()) return false;
        const launcher = document.getElementById('personalAssistantLauncher');
        if (!window.PersonalAssistantPanel?.open?.(launcher, { focus: false })) return false;
        focusFolderAction('placement-resume', mode === 'map' ? 'place-review' : 'suggested-setup');
        const focused = document.activeElement;
        // Re-read the canonical handoff, not the old pending-card projection.
        // Resume is observational and checks the source again before navigation.
        void window.PersonalAssistantConversation?.resume?.(input.conversation_id, {
          beforeNavigate: sourceCurrent
        }).then(loaded => {
          const latest = window.PersonalAssistantFolderContext?.current?.();
          if (
            loaded &&
            latest?.conversationId === input.conversation_id &&
            latest?.offerId === offer.id &&
            latest?.revision === input.source_revision &&
            !document.getElementById('personalAssistantPanel')?.hidden &&
            (document.activeElement === focused || document.activeElement === document.body)
          )
            focusFolderAction('open', 'placement-resume');
        });
        return true;
      }
    });
  } catch (error) {
    if (sourceCurrent()) {
      // Another draft holds the slot: the card offers it instead of a refusal.
      state.buildConflict = inboxPlacementConflict(error, offer, mode);
      if (!state.buildConflict)
        showError(
          error.message || 'This workspace draft could not be opened. Nothing was confirmed.'
        );
    }
  } finally {
    state.busy = false;
    render();
  }
}

// cancelConflictingBuild is the card's explicit "Cancel it and set up …":
// it cancels exactly the draft the refusal named, at the version it named,
// then asks for this folder's placement again the way it was first asked.
// The server still decides; a draft that changed or started since is not
// cancelled, and the next placement press reads the current one.
async function cancelConflictingBuild() {
  const conflict = state.buildConflict;
  const offer = state.offer;
  const api = window.sessionManager?.workspaceBuildApi?.();
  if (!conflict?.build.cancellable || conflict.offerId !== offer?.id || state.busy || !api) return;
  state.busy = true;
  showError('');
  render();
  let result;
  try {
    result = await api.abandon(conflict.build.id, { version: conflict.build.version });
  } catch (_) {
    result = null;
  }
  state.busy = false;
  if (state.buildConflict !== conflict || state.offer?.id !== offer.id) {
    render();
    return;
  }
  state.buildConflict = null;
  // Already gone counts: nothing holds the slot any more.
  if (result?.ok || result?.status === 404) {
    // Cancelling a draft owned by this same conversation moves its folder
    // revision, so the placement is asked again only from a fresh read of
    // the conversation, and only while this card is still its pending review.
    const conversation = window.PersonalAssistantConversation;
    const loaded = conversation?.resume
      ? await conversation.resume(conflict.conversationId, {
          reviewOfferId: conflict.offerId,
          silent: true
        })
      : false;
    if (loaded && state.offer?.id === conflict.offerId) {
      await startInboxPlacement(conflict.mode);
      return;
    }
    showError(
      `${conflict.build.name ? `“${conflict.build.name}”` : 'The other draft'} was cancelled. Reopen this folder’s review to set it up; nothing here was created.`
    );
    render();
    return;
  }
  showError(
    `${conflict.build.name ? `“${conflict.build.name}”` : 'That draft'} changed or could not be cancelled, so it was kept. Nothing here was created.`
  );
  render();
}

// The server derives this domain from its host-owned capability table for both
// supported projects and portfolios, including missing prerequisites. Do not
// duplicate plugin/blueprint identities or recognize filenames in the browser.
// Suppressed capabilities and non-music intake keep their original presentation.
export function musicSetupOffer(offer) {
  return Boolean(
    offer?.id && !offer.needs_candidate && offer.capability?.domain === 'music_production'
  );
}

export function musicSetupNeedsConfirmation(offer) {
  return Boolean(
    musicSetupOffer(offer) &&
    offer.status === 'pending' &&
    conversationFolderOfferView(offer, { confirm: true }).actions?.some(
      action => action.oneCard && !action.retry && !action.openSong
    )
  );
}

let musicDialog = null;
let musicDialogReference = null;
let musicSummary = null;
let musicPrerequisiteReturn = null;
async function openSourcePluginWizard(kind, trigger) {
  const ref = musicDialogReference;
  if (musicSetupOffer(state.offer) && musicSetupDialog().owns(ref)) {
    if (!(await musicSetupDialog().suspend()) || !musicDialogCurrent(ref)) return;
    musicPrerequisiteReturn = ref;
  }
  pluginSetupWizard.open(pluginSetupRows(), { kind, trigger });
}
function musicSetupDialog() {
  return (musicDialog ||= createSourceSetupDialog());
}
let musicGuidedReturnCleanup = null;
function returnFromMusicGuidedSetup(ref) {
  musicGuidedReturnCleanup?.();
  const modal = document.getElementById('specialistSetupJourneyModal');
  if (!modal || !musicDialogCurrent(ref)) return;
  const cleanup = () => {
    modal.removeEventListener('hidden.bs.modal', returned);
    if (musicGuidedReturnCleanup === cleanup) musicGuidedReturnCleanup = null;
  };
  const returned = () =>
    setTimeout(async () => {
      if (musicGuidedReturnCleanup !== cleanup) return;
      if (!musicDialogCurrent(ref)) {
        cleanup();
        return;
      }
      // Guided Setup also hides temporarily for its own child editors. Do not
      // compete with them; wait for its eventual real dismissal.
      if (document.querySelector('dialog[open], .modal.show')) return;
      if (!(await pollSetup()) || musicGuidedReturnCleanup !== cleanup) return;
      if (!musicDialogCurrent(ref)) {
        cleanup();
        return;
      }
      if (musicSetupDialog().open(ref)) cleanup();
    }, 0);
  musicGuidedReturnCleanup = cleanup;
  modal.addEventListener('hidden.bs.modal', returned);
}
function musicDialogCurrent(ref) {
  return (
    Boolean(ref) &&
    ref === musicDialogReference &&
    ref.generation === state.reviewGeneration &&
    ref.offerID === state.offer?.id &&
    musicSetupOffer(state.offer)
  );
}
function musicSetupReference() {
  if (!musicDialogCurrent(musicDialogReference)) {
    musicGuidedReturnCleanup?.();
    if (musicDialog?.visible()) void musicDialog.invalidate();
    const ref = {
      kind: 'music-folder',
      offerID: state.offer.id,
      generation: state.reviewGeneration,
      title: 'Review music folder setup',
      current: () => musicDialogCurrent(ref)
    };
    musicDialogReference = ref;
  }
  return musicDialogReference;
}

async function openMusicSetupReview(trigger) {
  if (!musicSetupOffer(state.offer)) return false;
  const ref = musicSetupReference();
  ref.invoker = trigger || document.activeElement;
  if (!musicSetupDialog().open(ref)) {
    const message =
      'Finish or close the current workspace editor first. Its choices are unchanged.';
    if (musicSummary) musicSummary.querySelector('[role="status"]').textContent = message;
    return false;
  }
  if (musicSummary) musicSummary.querySelector('[role="status"]').textContent = '';
  void window.FolderHomeStaffing?.suggest(
    elements()?.homeStaffing,
    () => musicDialogCurrent(ref) && musicSetupDialog().owns(ref)
  );
  if (
    musicSetupNeedsConfirmation(state.offer) &&
    state.offer.plan?.digest &&
    !state.offer.needs_pick
  )
    await startOneCardSetup({ sourceDialogEntry: true });
  return true;
}

function renderMusicSetupEntry(place) {
  const els = elements();
  const eligible = musicSetupOffer(state.offer) && place !== 'none';
  if (!eligible) {
    musicSummary?.remove();
    musicSummary = null;
    if (musicDialog?.visible()) void musicDialog.invalidate();
    return;
  }
  musicSetupReference();
  const home = state.reviewSlot || (place === 'needs' ? els.needs : els.root);
  if (!musicSummary) {
    musicSummary = document.createElement('section');
    musicSummary.className = 'source-setup-summary';
    musicSummary.dataset.sourceSetupSummary = '';
    const copy = document.createElement('p');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'modern-btn modern-btn-secondary';
    button.addEventListener('click', () => void openMusicSetupReview(button));
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    musicSummary.append(copy, button, message);
  }
  if (musicSummary.parentElement !== home) home?.append(musicSummary);
  const accepted = Boolean(
    state.offer.setup ||
    state.offer.home_result ||
    (sourceCreationReview &&
      sourceReviewCurrent(sourceCreationReview) &&
      sourceCreationReview.pending)
  );
  const name = state.offer.subject?.name || state.offer.folder || 'Selected folder';
  musicSummary.firstElementChild.textContent = accepted
    ? `${name} · Setup status and saved results. Closing the review does not undo accepted work.`
    : musicSetupNeedsConfirmation(state.offer)
      ? `${name} · Review its music setup before confirming. No Home or project is created by opening the review.`
      : `${name} · Review the available setup options. Opening the review changes no Home or project.`;
  musicSummary.querySelector('button').textContent = accepted
    ? 'View setup status'
    : 'Review setup';
}

// An inert shared surface around this source controller, not a source-to-build
// transfer. Its key and token are references; brief/name setters and all requests
// remain with this existing offer owner.
let sourceCreationReview = null;

export function sourceCreationReviewKey(offer, brief, monitoring = false) {
  return JSON.stringify([
    offer?.id,
    offer?.conversation_id || '',
    offer?.plan?.digest,
    offer?.software?.workspace_name || offer?.plan?.visual?.entity?.name || '',
    brief,
    monitoring
  ]);
}

function sourceReviewCurrent(review) {
  return (
    sourceCreationReview === review &&
    review.generation === state.reviewGeneration &&
    review.offerID === state.offer?.id
  );
}

function sourceReviewKey() {
  return sourceCreationReviewKey(state.offer, briefFor(state.offer), monitoringChosen(state.offer));
}

export function folderHomeMapTarget(offer) {
  if (offer?.destination_status === 'changed' || offer?.destination_status === 'unavailable')
    return '';
  const home = offer?.home_result;
  if (home) return ['ready', 'partial'].includes(home.state) ? String(home.home_id || '') : '';
  const destination = offer?.plan?.destination;
  return destination?.kind === 'home' && destination.status === 'existing'
    ? String(destination.workspace_id || '')
    : '';
}

async function navigateFolderHomeMap(homeID, action) {
  const offer = state.offer;
  const generation = state.reviewGeneration;
  const current = () => generation === state.reviewGeneration && state.offer?.id === offer?.id;
  if (!homeID || !offer?.id) return;
  try {
    const response = await fetch(`${DIGEST_ENDPOINT}?offer_id=${encodeURIComponent(offer.id)}`, {
      cache: 'no-store'
    });
    const payload = await response.json();
    if (!current()) return;
    if (!response.ok || folderHomeMapTarget(payload?.folder_digest?.offer) !== homeID)
      throw new Error('The original Home is no longer available. Nothing was moved.');
    // Navigation deliberately ends this editor lifetime. A reload never claims
    // to retain a source draft or a candidate; only explicit Map movement follows.
    // Persist the drawer as closed, so navigation does not restore it over the
    // district (especially on narrow screens) that the user asked to reveal.
    window.PersonalAssistantPanel?.close?.({ restoreFocus: false });
    // Show (not Move) of a Home with projects waiting also opens the setup
    // sheet: a run that stopped on a later step still lands on the next thing
    // to do (folder-to-map-handoff FR-1).
    const waiting = action === 'move' ? 0 : await libraryToSetUp(homeID);
    if (!current()) return;
    window.location.href =
      action === 'move'
        ? `/?view=map&move=${encodeURIComponent(homeID)}`
        : folderLandingRoute(
            homeID,
            `/?view=map&show_on_map=${encodeURIComponent(homeID)}`,
            waiting
          );
  } catch (error) {
    if (current()) {
      showError(error.message);
      render();
    }
  }
}

export function sourceHomeReviewPlan(plan) {
  return Boolean(plan?.visual?.entity?.kind === 'home' && plan.destination?.kind === 'home');
}

// Source identity, not a display name, binds the Home phase to this press.
export function sourceHomePlacementResult(offer, review) {
  const result = offer?.home_result;
  if (
    !review?.home ||
    !result ||
    result.offer_id !== review.offerID ||
    result.plan_digest !== review.planDigest ||
    result.request_id !== review.acceptedRequestID
  )
    return null;
  return result;
}

// A duplicate press in a second tab may observe the original successful Home
// phase. It can reveal that canonical Home, but cannot inherit the first press's
// new-subject authority or apply the second tab's candidate.
export function sourceHomeObservationResult(offer, review) {
  const own = sourceHomePlacementResult(offer, review);
  if (own) return own;
  const result = offer?.home_result;
  if (
    !review?.home ||
    !review.acceptedRequestID ||
    !result?.request_id ||
    result.offer_id !== review.offerID ||
    result.plan_digest !== review.planDigest ||
    result.state !== 'ready'
  )
    return null;
  return { ...result, created_by_this_operation: false, layout_subject_new: false };
}

function sourceReviewMapAvailable() {
  const plan = state.offer?.plan;
  const viewport = document.querySelector('[data-ws-map-viewport]');
  const standalone = plan?.visual?.entity?.kind === 'workspace' && !plan.destination && !plan.home;
  const newHome = sourceHomeReviewPlan(plan) && plan.destination.status === 'new';
  return Boolean(
    window.innerWidth >= 980 &&
    window.OriWorkspaceMap?.beginPlacement &&
    window.OriWorkspaceMap?.getLayoutState?.().status === 'ready' &&
    viewport?.getClientRects?.().length &&
    plan?.visual?.entity?.operation === 'create' &&
    (standalone || newHome)
  );
}

function sourceReviewRestore(review) {
  const canReturn = window.OriWorkspaceMap?.canReturnFromPlacement?.(review.token) !== false;
  window.OriWorkspaceMap?.endPlacement?.(review.token);
  const transition = window.OriCreationTransition;
  const handle = review.transition;
  review.transition = null;
  if (!sourceReviewCurrent(review)) {
    transition?.release?.(handle);
    return;
  }
  review.onMap = false;
  const dialogOpen = Array.from(
    document.querySelectorAll?.('[role="dialog"], .modal.show') || []
  ).some(dialog => dialog.getClientRects?.().length);
  if (!canReturn || dialogOpen) {
    transition?.release?.(handle);
    return;
  }
  if (!state.reviewSlot) enterThread({ byUser: false });
  // Accepted work is no longer returnable; ending its lifetime reveals the same
  // drawer and lets the owner's receipt show in it.
  if (!transition?.returnToReview?.(handle)) transition?.release?.(handle, { reveal: true });
  // The drawer was not open when placement began, or there is no coordinator.
  if (!window.PersonalAssistantPanel?.isOpen?.())
    window.PersonalAssistantPanel?.open?.(document.getElementById('personalAssistantLauncher'), {
      focus: false,
      preserveConversation: true
    });
  render();
  if (musicSetupOffer(state.offer)) {
    const ref = musicDialogReference;
    // Let the map's Escape/click finish before Bootstrap starts trapping keys.
    setTimeout(() => {
      if (sourceReviewCurrent(review) && musicDialogCurrent(ref)) musicSetupDialog().open(ref);
    }, 0);
  } else document.getElementById('sourceCreationReviewTitle')?.focus({ preventScroll: true });
}

function renderSourceCreationReview() {
  const review = sourceCreationReview,
    offer = state.offer,
    parent = elements()?.offer;
  const blocked = state.busy || conversationReviewLoading() || prerequisites.active();
  if (!parent) return;
  // A reviewed setup that stopped (a single song's Home ready for Open, or a
  // stop that needs the user) is the card's own to show, with its actions;
  // the review no longer waits for a result there.
  if (
    review &&
    sourceReviewCurrent(review) &&
    review.pending &&
    !review.result &&
    offer?.setup?.status === 'stopped' &&
    offer.setup.stop_reason !== 'handoff_ready'
  ) {
    // Partial setup belongs to the original card's recovery controls. Never
    // save its point or leave an accepted preview capturing canvas input.
    window.OriWorkspaceMap?.endPlacement?.(review.token);
    review.pending = false;
    review.editing = true;
    if (review.onMap && !presentSourceOutcome(review, { stopped: true }))
      sourceReviewRestore(review);
  }
  // A changed destination or unavailable provider can withdraw the plan
  // entirely. Hand back to the source owner's fresh-review controls rather
  // than rendering (or confirming) the old Home terms against a missing plan.
  if (
    review &&
    sourceReviewCurrent(review) &&
    !review.pending &&
    !review.result &&
    (!offer?.plan ||
      (review.home && !sourceHomeReviewPlan(offer.plan)) ||
      (musicSetupOffer(offer) && !musicSetupNeedsConfirmation(offer)))
  )
    review.editing = true;
  const active =
    sourceCreationReview === review && review && sourceReviewCurrent(review) && !review.editing;
  parent.classList.toggle('pa-folder--shared-review', Boolean(active));
  let host = parent.querySelector('[data-source-creation-review]');
  if (!active) {
    if (host) host.hidden = true;
    return;
  }
  if (!host) {
    host = document.createElement('section');
    host.dataset.sourceCreationReview = 'true';
    host.setAttribute('aria-label', 'Review source workspace setup');
    parent.append(host);
  }
  host.hidden = false;
  review.panel ||= mountPlacementPanel(host, intent => {
    // Keep supported unsent brief text with the source even when Escape closes
    // the shell before the browser delivers change/blur. Never a second draft.
    if (intent.action === 'dirty' && intent.field === 'mission') {
      const field = host.querySelector('[data-placement-field="mission"]');
      intent.value = field?.value;
      field?.setCustomValidity('');
    }
    void actOnSourceCreationReview(review, intent);
  });
  if (
    review.pending &&
    (review.home
      ? Boolean(
          sourceHomeObservationResult(offer, review) &&
          (offer.setup?.stop_reason === 'handoff_ready' || offer.status === 'resolved')
        )
      : offer.status === 'resolved' && offer.outcome?.workspace_id) &&
    !review.observing &&
    !review.observeFailed &&
    !review.result
  )
    void observeSourceCreationResult(review);
  if (review.pending || review.result) {
    review.panel.update({
      ownerKind: 'setup',
      idPrefix: 'sourceCreationReview',
      accepted: true,
      result: review.result,
      subjectKind: review.home ? 'group' : undefined,
      resultTitle: review.home
        ? review.result
          ? 'Home ready'
          : 'Checking Home setup'
        : review.existing
          ? 'Existing workspace prepared'
          : undefined,
      openLabel: review.home
        ? `Go to ${review.result?.name || 'Music Production Home'}`
        : undefined,
      canShowOnMap: Boolean(review.home && review.result?.id),
      canMoveGroup: Boolean(review.home && review.result?.id),
      positionFailed: review.positionFailed,
      busy: blocked || review.observing,
      message:
        review.message ||
        'Observing the original setup. Reading status never starts or continues work.'
    });
    return;
  }
  const projection = setupCreationReviewMaterial(
    {
      plan: {
        ...offer.plan,
        first_task_deferred: Boolean(offer.software || offer.plan?.optional_task)
      }
    },
    briefFor(offer) ?? offer.plan?.brief_default ?? ''
  );
  if (musicSetupOffer(offer)) {
    projection.rows.unshift({
      label: 'Selected folder',
      value: offer.subject?.name || offer.folder || 'Held selection',
      detail: 'Uses the held selection. Linked in place; nothing is moved.'
    });
  }
  const deferred = Boolean(offer.software || offer.plan?.optional_task);
  review.actionLabel = deferred
    ? 'Create & prepare workspace'
    : 'Create workspace & start first ticket';
  if (offer.plan?.visual?.entity?.operation === 'reuse')
    review.actionLabel = 'Prepare existing workspace';
  const firstPress = handoffFirstPressLabel(offer.plan);
  if (firstPress) review.actionLabel = firstPress;
  if (review.home) {
    review.actionLabel = 'Set up Home';
    projection.destination = `${offer.plan.destination.status === 'new' ? 'New' : 'Existing'} Home: ${offer.plan.destination.name}. Position changes no membership or access.`;
    const handoffAt = offer.plan.lines.findIndex(line => line.kind === 'handoff');
    const hireRow = projection.rows.find(row => row.kind === 'project-hire');
    if (handoffAt >= 0 && offer.plan.hire && hireRow) {
      // This is the deferred song's hire, not the Home's Portfolio Manager.
      hireRow.label = `Later project · ${hireRow.label}`;
      hireRow.detail +=
        ' Assigned only when you explicitly open the project, not by this Home setup.';
    }
    projection.facts = projection.facts.map((fact, index) => ({
      ...fact,
      label:
        handoffAt >= 0 && index >= handoffAt
          ? `Later · ${fact.label}`
          : `This press · ${fact.label}`
    }));
    projection.later = handoffLineParts(offer.plan.lines)
      ? 'The Portfolio Manager offers Open later. This press sets up the Home and lists the song; it does not open its workspace or start its ticket.'
      : 'Library entries are not opened project workspaces. Open each project separately from the Home when you choose.';
  }
  review.panel.update({
    ...projection,
    ownerKind: 'setup',
    idPrefix: 'sourceCreationReview',
    name: review.home
      ? offer.plan.destination.name
      : state.workspaceName ||
        offer.software?.workspace_name ||
        offer.plan?.visual?.entity?.name ||
        offer.subject?.name,
    showGoal: !review.home || Boolean(projection.goal),
    goalLabel: review.home ? 'Later project goal' : undefined,
    nameMaxLength: 120,
    goalMaxLength: 2000,
    canEditName: Boolean(offer.software && offer.plan?.visual?.entity?.operation === 'create'),
    canEditGoal: (!review.home || musicSetupOffer(offer)) && Boolean(offer.plan?.brief_default),
    subjectKind: review.home ? 'group' : undefined,
    placeLabel: review.home ? 'Place & set up on map' : undefined,
    title: review.home ? `Review ${offer.plan.destination.name}` : undefined,
    note: musicSetupOffer(offer)
      ? 'Home identity and roles are fixed by this plan. Closing does not undo separately approved plugin changes.'
      : undefined,
    canChangeBlueprint: false,
    detailsLabel: musicSetupOffer(offer)
      ? 'Review choices & requirements'
      : 'Edit with the source owner',
    cancelLabel: musicSetupOffer(offer) ? 'Close review' : undefined,
    automatic: review.automatic,
    canPlace: sourceReviewMapAvailable(),
    reviewed: Boolean(offer.plan?.digest && !offer.needs_pick),
    canConfirm: Boolean(
      offer.plan?.digest && !offer.needs_pick && !review.dirty && !review.nameProblem
    ),
    busy: blocked,
    message: review.briefProblem || review.message || '',
    facts: [...projection.facts, { label: 'Later', value: projection.later }],
    confirmLabel: review.actionLabel,
    mapHint: 'Position changes no membership or permissions. Automatic placement needs no map.'
  });
}

function sameSourcePoint(first, second) {
  return Boolean(first && second && first.x === second.x && first.y === second.y);
}

async function readHomePlacementAuthority(review) {
  const response = await fetch(
    `${DIGEST_ENDPOINT}?offer_id=${encodeURIComponent(review.offerID)}`,
    { cache: 'no-store' }
  );
  if (!response.ok) throw new Error('The Home could not be checked. No position was saved.');
  const payload = await response.json();
  const home = sourceHomePlacementResult(payload?.folder_digest?.offer, review);
  if (
    !home ||
    home.state !== 'ready' ||
    home.home_id !== review.result?.id ||
    home.created_by_this_operation !== true ||
    home.layout_subject_new !== true
  ) {
    const error = new Error(
      'The original Home no longer has verified placement authority. Read its saved status; no work was repeated.'
    );
    error.authorityLost = true;
    throw error;
  }
  return home;
}

async function retrySourceHomePosition(review) {
  if (!review.candidate) return;
  review.observing = true;
  render();
  try {
    await readHomePlacementAuthority(review);
    if (!sourceReviewCurrent(review)) return;
    const refreshed = await window.OriHomeCockpit?.refreshQuietly?.();
    if (!sourceReviewCurrent(review)) return;
    const map = window.OriWorkspaceMap;
    if (
      refreshed !== true ||
      !(await map?.refreshLayout?.({ current: () => sourceReviewCurrent(review) }))
    )
      throw new Error('Current map data is unavailable. The Home is kept; no position was saved.');
    if (!sourceReviewCurrent(review)) return;
    const saved = map.getLayoutState().positions[review.result.id];
    if (saved && !sameSourcePoint(saved, review.candidate))
      throw new Error(
        'The Home already has a different saved position. Use Move group to change it explicitly.'
      );
    // A lost layout acknowledgement is observed, not written again.
    review.positionFailed =
      !sameSourcePoint(saved, review.candidate) &&
      (await map.retryPlacement(review.result.id, review.candidate, { kind: 'group' })) !== true;
    if (!sourceReviewCurrent(review)) return;
    review.message = review.positionFailed
      ? 'The requested point is not available. The Home is kept. Use Move group; no setup work was repeated.'
      : 'The requested position is saved. No setup work was repeated.';
  } catch (error) {
    if (!sourceReviewCurrent(review)) return;
    review.message = error.message;
    if (error.authorityLost) {
      review.result = null;
      review.positionFailed = false;
      review.observeFailed = true;
    }
  } finally {
    if (sourceReviewCurrent(review)) {
      review.observing = false;
      render();
    }
  }
}

async function actOnSourceCreationReview(review, { action, field, value }) {
  if (
    !sourceReviewCurrent(review) ||
    state.busy ||
    conversationReviewLoading() ||
    prerequisites.active() ||
    review.observing ||
    review.editing
  )
    return;
  if (action === 'read-status') {
    // One explicit re-read; a failure waits for the next explicit request.
    review.observeFailed = false;
    await pollSetup();
    render();
    return;
  }
  if ((action === 'show-map' || action === 'move-group') && review.home && review.result?.id) {
    await navigateFolderHomeMap(review.result.id, action === 'move-group' ? 'move' : 'show');
    return;
  }
  if (action === 'retry-position' && review.result?.id && review.positionFailed) {
    if (review.home) return retrySourceHomePosition(review);
    review.positionFailed =
      (await window.OriWorkspaceMap?.retryPlacement?.(review.result.id, review.candidate)) !== true;
    review.message = review.positionFailed
      ? 'Only layout was retried; its position is not saved.'
      : 'Only layout changed. The requested position is saved.';
    render();
    return;
  }
  if (action === 'open' && review.result?.id) {
    if (review.home && review.homeRoute?.startsWith('/workspaces/')) {
      // With projects to set up, finish on the map with the setup sheet open
      // rather than on the library panel (folder-to-map-handoff FR-1).
      const waiting = await libraryToSetUp(review.result.id);
      if (!sourceReviewCurrent(review)) return;
      const landing = folderLandingRoute(review.result.id, review.homeRoute, waiting);
      if (landing !== review.homeRoute)
        window.PersonalAssistantPanel?.close?.({ restoreFocus: false });
      window.location.href = landing;
      return;
    }
    // Workspace pages are routed by slug; resolve it rather than use the ID.
    const slug = String(review.result.folder_slug || '').trim();
    if (slug) window.location.href = `/workspaces/${encodeURIComponent(slug)}`;
    else await window.sessionManager?.openExistingResourceWorkspace?.(review.result.id);
    return;
  }
  if (musicSetupOffer(state.offer) && (action === 'back' || action === 'cancel')) {
    await musicSetupDialog().close();
    return;
  }
  if (action === 'back' || action === 'cancel' || action === 'details') {
    review.editing = true;
    render();
    if (action === 'details' && state.offer.software) runAction({ softwareAdjust: true });
    else focusFolderAction('setup', 'adjust');
    return;
  }
  if (review.pending || review.result) return;
  if (action === 'dirty') {
    review.dirty = true;
    if (field === 'mission' && typeof value === 'string' && state.offer.plan?.brief_default) {
      // This is a local goal, not a plan-changing name edit. Keep even
      // unblurred text before hydration or a poll can redraw the editor.
      state.brief = { offerId: state.offer.id, value, typed: true };
      review.dirty = false;
    }
    return;
  }
  if (action === 'edit') {
    review.dirty = false;
    if (field === 'mission') {
      state.brief = { offerId: state.offer.id, value, typed: true };
      review.briefProblem = '';
    }
    if (field === 'name' && state.offer.software) {
      state.workspaceName = value;
      state.busy = true;
      try {
        const result = await postOffer(state.offer.id, 'adjust', {
          workspace_name: value,
          assistant_name: state.offer.software.assistant
        });
        if (sourceReviewCurrent(review)) {
          review.nameProblem = !result.ok;
          review.message = result.ok
            ? ''
            : 'The source owner refused this name. Correct it before confirming.';
        }
      } finally {
        state.busy = false;
      }
    }
  } else if (action === 'suggested') {
    review.automatic = true;
    review.candidate = null;
  } else if (
    action === 'place' &&
    !review.dirty &&
    !review.nameProblem &&
    sourceReviewMapAvailable()
  ) {
    if (!validateSetupBrief()) return;
    review.key = sourceReviewKey();
    review.automatic = false;
    if (musicSetupOffer(state.offer)) {
      const ref = musicDialogReference;
      if (
        !musicSetupDialog().owns(ref) ||
        !(await musicSetupDialog().suspend()) ||
        !sourceReviewCurrent(review) ||
        !musicDialogCurrent(ref)
      )
        return;
    }
    review.onMap = true;
    // The drawer steps aside; this conversation and its live review stay intact.
    if (window.OriCreationTransition) {
      review.transition = window.OriCreationTransition.enter({
        owner: 'source-review',
        generation: review.generation,
        token: review.token,
        onExplicitReopen: () => sourceReviewRestore(review)
      });
    } else window.PersonalAssistantPanel?.close?.({ restoreFocus: false });
    const started = window.OriWorkspaceMap.beginPlacement({
      token: review.token,
      mode: 'reviewed-setup',
      initialCandidate: review.candidate,
      preview: {
        name: state.offer.plan.visual.entity.name,
        kind: review.home ? 'group' : 'workspace'
      },
      actionCopy: {
        confirmLabel: `${review.actionLabel} here`,
        instruction: `${review.actionLabel} with a click on open ground or Enter. Escape returns to review.`,
        announcement: 'Source setup reviewed. Choose a point; nothing runs before confirmation.'
      },
      onCandidate: (_token, point) => {
        if (sourceReviewCurrent(review) && !review.pending) review.candidate = { ...point };
      },
      onConfirm: async (_token, point) => {
        if (sourceReviewCurrent(review) && review.pending) return true;
        if (state.busy || conversationReviewLoading() || prerequisites.active()) return false;
        if (!sourceReviewCurrent(review) || review.key !== sourceReviewKey()) {
          sourceReviewRestore(review);
          return false;
        }
        review.candidate = point ? { ...point } : review.candidate;
        if (!review.candidate || !sourceReviewMapAvailable()) return false;
        review.pending = true;
        window.OriCreationTransition?.dispatch?.(review.transition);
        await startOneCardSetup({ reviewedSourceKey: review.key });
        if (!sourceReviewCurrent(review)) {
          window.OriWorkspaceMap?.endPlacement?.(review.token);
          window.OriCreationTransition?.release?.(review.transition);
          review.transition = null;
          return false;
        }
        if (!review.pending) sourceReviewRestore(review);
        else window.OriCreationTransition?.accept?.(review.transition);
        return review.pending;
      },
      onBack: () => sourceReviewRestore(review)
    });
    if (started === false) sourceReviewRestore(review);
    return;
  } else if (action === 'confirm' && review.automatic && !review.dirty && !review.nameProblem) {
    if (!validateSetupBrief()) return;
    review.key = sourceReviewKey();
    review.pending = true;
    await startOneCardSetup({ reviewedSourceKey: review.key });
  }
  if (sourceReviewCurrent(review)) render();
}

async function observeSourceCreationResult(review) {
  if (!sourceReviewCurrent(review) || review.observing) return;
  const offer = state.offer,
    outcome = offer?.outcome,
    home = sourceHomeObservationResult(offer, review);
  review.observing = true;
  try {
    if (review.home && (home?.state !== 'ready' || !home.home_id))
      throw new Error('Home phase is not verified ready');
    const id = review.home ? home.home_id : outcome?.workspace_id;
    const response = await fetch(`/api/workspaces/${encodeURIComponent(id)}`, {
      cache: 'no-store'
    });
    const resource = await response.json();
    if (!sourceReviewCurrent(review)) return;
    // The server-resolved offer outcome names the workspace. Reviewed setup
    // runs (for example a plugin's) do not stamp the ordinary-create offer
    // marker, so the marker only proves "new here" for positioning.
    if (!response.ok || resource.id !== id || (review.home && resource.kind !== 'group'))
      throw new Error('Unverified source outcome');
    const createdHere = review.home
      ? home.layout_subject_new === true && home.created_by_this_operation === true
      : !outcome.existing && resource.shared_data?.folder_digest_offer_id === offer.id;
    review.result = resource;
    review.homeRoute = home?.route;
    review.existing = review.home ? !createdHere : outcome.existing === true;
    if (
      review.candidate &&
      window.OriWorkspaceMap?.canReturnFromPlacement?.(review.token) === false
    ) {
      review.positionFailed = true;
      review.message =
        'Setup is verified. A newer map editor owns this view; its selection and position were not changed.';
      return;
    }
    const refreshed = await window.OriHomeCockpit?.refreshQuietly?.();
    if (!sourceReviewCurrent(review)) return;
    if (review.home)
      await Promise.resolve(window.OriHomeCockpit?.refreshLibraryBadges?.({ force: true })).catch(
        () => {}
      );
    if (!sourceReviewCurrent(review)) return;
    if (review.home && !createdHere) {
      await window.OriWorkspaceMap?.refreshLayout?.({ current: () => sourceReviewCurrent(review) });
      if (!sourceReviewCurrent(review)) return;
    }
    review.positionUnproven = Boolean(review.candidate && !review.existing && !createdHere);
    if (review.candidate && createdHere && !review.positionAttempted) {
      review.positionAttempted = true;
      const map = window.OriWorkspaceMap;
      let mapReady = true;
      if (review.home) {
        await readHomePlacementAuthority(review);
        if (!sourceReviewCurrent(review)) return;
        mapReady =
          refreshed === true &&
          (await map?.refreshLayout?.({ current: () => sourceReviewCurrent(review) }));
        if (!sourceReviewCurrent(review)) return;
      }
      const saved = review.home && map?.getLayoutState?.().positions[resource.id];
      const result =
        mapReady && !saved
          ? await map?.commitPlacement?.(resource.id, {
              token: review.token,
              candidate: review.candidate,
              select: false
            })
          : { saved: sameSourcePoint(saved, review.candidate) };
      if (!sourceReviewCurrent(review)) return;
      review.positionFailed = result?.saved !== true;
    }
    review.message = review.positionFailed
      ? `${review.home ? 'Home' : 'Workspace'} verified; requested position not saved. Automatic layout remains. Retry position only.`
      : review.positionUnproven
        ? 'Canonical source outcome verified. This setup does not prove the workspace is new here, so its requested position was not applied; automatic layout keeps it. No work was repeated.'
        : review.home
          ? `${review.existing ? 'Existing Home kept in place.' : 'Home setup verified.'} Library entries are not project buildings. Open a project separately from the Home; no project was opened by placement.`
          : 'Canonical source outcome and current membership verified. No work was repeated.';
  } catch (error) {
    if (sourceReviewCurrent(review)) {
      if (review.home && review.positionAttempted && review.result) {
        review.positionFailed = !error.authorityLost;
        if (error.authorityLost) review.result = null;
      }
      // Never re-read automatically: each attempt would re-render and read
      // again. Read saved status is the explicit retry.
      review.observeFailed = true;
      review.message =
        'The original result could not be verified. Read its saved status; do not start setup again.';
    }
  } finally {
    if (sourceReviewCurrent(review)) {
      review.observing = false;
      // The outcome stays on the Map when the user placed from there. The drawer
      // comes back only if there is no such lifetime, or when they ask for it.
      const placed =
        review.onMap || window.OriCreationTransition?.isCurrent?.(review.transition) === true;
      if (placed && !presentSourceOutcome(review)) sourceReviewRestore(review);
      else render();
    }
  }
}

// The compact outcome of a Map placement. Every action is this owner's own, and
// Details/Continue bring back the same conversation with the full receipt.
function presentSourceOutcome(review, { stopped = false } = {}) {
  const transition = window.OriCreationTransition;
  const handle = review.transition;
  if (!transition?.isCurrent?.(handle)) return false;
  window.OriWorkspaceMap?.endPlacement?.(review.token);
  transition.accept(handle);
  transition.settle(handle);
  review.onMap = false;
  const kind = review.home ? 'Home' : 'Workspace';
  const act = intent => async () => {
    await actOnSourceCreationReview(review, intent);
    if (sourceReviewCurrent(review) && transition.isCurrent(handle))
      presentSourceOutcome(review, { stopped });
  };
  const verified = Boolean(review.result?.id);
  const actions = [];
  if (verified) actions.push({ label: 'Open', primary: true, run: act({ action: 'open' }) });
  if (verified && review.positionFailed)
    actions.push({ label: 'Retry position', run: act({ action: 'retry-position' }) });
  if (!verified && !stopped)
    actions.push({ label: 'Read saved status', run: act({ action: 'read-status' }) });
  actions.push({
    label: stopped ? 'Continue' : 'Details',
    primary: stopped,
    run: () => sourceReviewRestore(review)
  });
  actions.push({ label: 'Dismiss', run: () => transition.release(handle) });
  transition.showStatus(handle, {
    tone: verified && !review.positionFailed ? 'success' : 'warning',
    title: stopped
      ? 'Setup stopped and needs you'
      : verified
        ? `${kind} ${review.existing ? 'kept' : 'ready'} · ${review.result.name || ''}`.trim()
        : `${kind} result is not confirmed`,
    detail: stopped
      ? 'What finished is kept. Continue shows what it needs; nothing runs again by itself.'
      : review.message,
    actions
  });
  return true;
}

// Confirm the displayed plan only; the server rechecks it and runs the setup.
async function chooseProjectEntry(name) {
  const offer = state.offer;
  if (
    !offer?.id ||
    !offer.plan ||
    offer.setup ||
    offer.needs_pick ||
    state.busy ||
    conversationReviewLoading() ||
    prerequisites.active() ||
    (sourceCreationReview &&
      (!musicSetupOffer(offer) || sourceCreationReview.pending || sourceCreationReview.result))
  )
    return;
  if (!offer.plan.entry_candidates?.includes(name) || name === offer.plan.entry_name) return;
  const current = reviewResponseGuard(offer);
  state.busy = true;
  showError('');
  render();
  try {
    const result = await postOffer(offer.id, 'entry', {
      plan_digest: offer.plan.digest,
      entry_name: name
    });
    if (current() && !result.ok) showOfferFailure(result.payload);
  } catch (_) {
    if (current())
      showError('The file choice could not be read back. Review the current plan before Set up.');
  } finally {
    if (current()) {
      state.busy = false;
      render();
    }
  }
}

export function setupEntryName(offer, action) {
  return String(action?.entry || offer?.setup?.entry_name || offer?.plan?.entry_name || '');
}

// Validate before changing presentation or marking a source confirmation as
// pending. Invalid edits are still an editable draft, never unknown delivery.
function validateSetupBrief() {
  const problem = globalThis.OriFolderSetupVisual.briefError(briefFor(state.offer));
  const review = sourceCreationReview;
  if (review && sourceReviewCurrent(review) && !review.editing) {
    review.briefProblem = problem;
    if (problem) {
      render();
      const field = document.querySelector(
        '[data-source-creation-review] [data-placement-field="mission"]'
      );
      const message = document.querySelector(
        '[data-source-creation-review] .assisted-placement__status'
      );
      if (field && message) {
        message.id = 'sourceCreationReviewBriefProblem';
        field.setAttribute('aria-describedby', message.id);
        field.after(message);
      }
      field?.setCustomValidity(problem);
      field?.focus();
    }
  } else if (problem) {
    showError(problem);
    const field = elements()?.brief;
    field?.setCustomValidity(problem);
    field?.focus();
  }
  return !problem;
}

async function startOneCardSetup(action) {
  const offer = state.offer;
  if (!offer?.id || state.busy || conversationReviewLoading() || prerequisites.active()) return;
  if (!validateSetupBrief()) return;
  if (
    musicSetupOffer(state.offer) &&
    !action?.reviewedSourceKey &&
    !action?.sourceDialogEntry &&
    !state.offer?.setup
  ) {
    await openMusicSetupReview(document.activeElement);
    return;
  }
  // The source remains the only setup owner. Single-song and collection Home
  // phases use this inert review too; the song's later Open stays in the Home.
  if (
    state.offer?.status === 'pending' &&
    state.offer.plan?.digest &&
    !isInboxFolderOffer(state.offer)
  ) {
    if (!action?.reviewedSourceKey) {
      if (!sourceCreationReview || !sourceReviewCurrent(sourceCreationReview)) {
        sourceCreationReview?.panel?.destroy();
        sourceCreationReview = {
          offerID: state.offer.id,
          generation: state.reviewGeneration,
          token: `source:${requestId()}`,
          home: sourceHomeReviewPlan(state.offer.plan),
          planDigest: state.offer.plan.digest,
          automatic:
            sourceHomeReviewPlan(state.offer.plan) &&
            state.offer.plan.destination.status === 'existing'
        };
      }
      sourceCreationReview.editing = false;
      render();
      if (!musicSetupOffer(state.offer))
        document.getElementById('sourceCreationReviewTitle')?.focus({ preventScroll: true });
      return;
    }
    if (
      !sourceReviewCurrent(sourceCreationReview) ||
      action.reviewedSourceKey !== sourceReviewKey()
    )
      return;
  }
  const owner =
    sourceCreationReview && sourceReviewCurrent(sourceCreationReview) ? sourceCreationReview : null;
  const responseCurrent = reviewResponseGuard(offer);
  const current = () => responseCurrent() && (!owner || sourceReviewCurrent(owner));
  if (offer.needs_pick) {
    showOfferFailure({
      needs_pick: true,
      needs_pick_reason: offer.needs_pick_reason,
      error: 'Ori no longer has that folder open. Pick it again.'
    });
    render();
    return;
  }
  const digest = String(offer.plan?.digest || offer.setup?.plan_digest || '');
  if (!digest) {
    showError('This setup has no plan to confirm. Choose Adjust… to set it up step by step.');
    return;
  }
  state.busy = true;
  showError('');
  render();
  try {
    const body = { plan_digest: digest };
    const review = sourceCreationReview;
    if (review && sourceReviewCurrent(review) && review.pending) {
      review.planDigest = digest;
      review.acceptedRequestID = requestId();
      body.request_id = review.acceptedRequestID;
    }
    const entryName = setupEntryName(offer, action);
    if (entryName) body.entry_name = entryName;
    // A single song's Open: the Home is ready; its Portfolio Manager opens it.
    if (action?.openSong) body.open = true;
    // The brief the user typed; untouched, the server applies the plan's own
    // default, and a cleared field is sent empty for the same default.
    const brief = offer.plan?.brief_default ? briefFor(offer) : null;
    if (brief !== null) body.brief = brief;
    // Watching is the user's own tick, sent with the click and not part of the plan.
    if (offer.plan?.monitoring && monitoringChosen(offer)) body.monitoring = true;
    if (!current()) return;
    // The old turn's “nothing is set up until you confirm” summary is no
    // longer current once delivery begins, even if the reply is later lost.
    window.PersonalAssistantFolderSetup?.applyReviewContext?.(null);
    const { ok, payload } = await postOffer(offer.id, 'setup', body);
    if (!current()) return;
    if (ok) {
      // Acceptance is not a hire or proof of membership. Retry/poll/reload must
      // not repeat the announcement or manufacture a completed assignment.
      const key = `${offer.conversation_id || ''}:${offer.id}`;
      if (!acceptedSetups.has(key)) {
        acceptedSetups.add(key);
        sayInConversation(
          globalThis.OriFolderSetupVisual.setupAcceptedLine(offer.subject?.name || offer.folder)
        );
      }
      revealRunSurface();
      return;
    }
    if (sourceCreationReview && sourceReviewCurrent(sourceCreationReview)) {
      sourceCreationReview.pending = false;
      sourceCreationReview.message = String(
        payload?.error ||
          'The source refused these terms. Review the current setup before confirming again.'
      );
    }
    if (payload?.plan_changed) {
      // Keep the current review visible even if a failed response has no view.
      state.offer =
        payload.offer?.id === offer.id && payload.offer?.status
          ? payload.offer
          : { ...offer, plan: null, destination_status: 'changed' };
      announceOffer();
      showError(String(payload.error || 'What Set up does has changed. Review the new plan.'));
      return;
    }
    showOfferFailure(payload);
  } catch (_) {
    if (current()) {
      if (sourceCreationReview && sourceReviewCurrent(sourceCreationReview)) {
        sourceCreationReview.message =
          'Confirmation delivery is unknown. Read the original source status; do not confirm again. Closing is not undo.';
        // Accepted-or-unknown work stays on the Map with its status read; the
        // editable review never returns as if nothing had been sent.
        if (sourceCreationReview.onMap && !presentSourceOutcome(sourceCreationReview))
          sourceReviewRestore(sourceCreationReview);
      }
      showError(
        'Confirmation delivery is unknown. Read the original source status before doing anything else.'
      );
    }
  } finally {
    if (current()) {
      state.busy = false;
      render();
    }
  }
}

// A runner can finish before its verified receipt is committed. Keep the
// existing observational read alive until the outcome arrives; never execute
// or repaint the awaiting-result state as ready.
export function folderSetupPolling(offer) {
  return (
    offer?.setup?.status === 'running' ||
    (offer?.status === 'awaiting_outcome' && offer?.setup?.status === 'done')
  );
}

// syncSetupPolling polls the existing digest read while a run is going or
// awaiting its receipt: a one-card setup, or a folder's first look while the drawer that
// shows it is open. A page that loads onto either resumes it the same way;
// nothing polls otherwise, so an idle page makes no extra request.
function syncSetupPolling() {
  const running = folderSetupPolling(state.offer) || firstLookPolling();
  if (running && !setupPollTimer) {
    setupPollTimer = setInterval(() => void pollTick(), SETUP_POLL_MS);
  } else if (!running && setupPollTimer) {
    clearInterval(setupPollTimer);
    setupPollTimer = null;
  }
}

// A first look takes a minute or more, so it is read on every other tick.
let firstLookTick = 0;

async function pollTick() {
  if (folderSetupPolling(state.offer)) return pollSetup();
  if (!firstLookPolling()) {
    // The look settled or the drawer closed: stop asking.
    syncSetupPolling();
    return undefined;
  }
  firstLookTick = (firstLookTick + 1) % 2;
  if (firstLookTick !== 0) return undefined;
  return refreshFirstLook(currentFirstLook()?.offer_id);
}

function drawerOpen() {
  const panel = document.getElementById('personalAssistantPanel');
  return Boolean(panel) && !panel.hidden;
}

// The look is followed only while it runs and only while the drawer is open
// (FR17). The mission card keeps its own slower read of the board.
function firstLookPolling() {
  return currentFirstLook()?.state === 'running' && drawerOpen();
}

// currentFirstLook is the first look this page follows: the one on the card
// when the card is a set-up folder, else the latest one the digest names.
function currentFirstLook() {
  if (folderFirstLookAvailable(state.offer)) return state.offer.first_task;
  const look = state.digest?.first_look;
  return look && FIRST_LOOK_STATES.includes(String(look.state || '')) ? look : null;
}

// applyFirstLook records where a look stands, on the card it belongs to and as
// the digest's latest. A null look means the server has nothing to show for
// that offer any more.
function applyFirstLook(offerID, look) {
  const id = String(offerID || '');
  if (!id) return;
  if (state.offer?.id === id && state.offer.status === 'resolved') {
    const next = { ...state.offer };
    if (look) next.first_task = look;
    else delete next.first_task;
    state.offer = next;
  }
  if (state.digest && (!state.digest.first_look || state.digest.first_look.offer_id === id)) {
    state.digest = { ...state.digest, first_look: look || undefined };
  }
}

// What changes on Home when a look moves: the mission card reads the board
// again, and Today lists the look under Working on or its result under Done.
function firstLookMoved() {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event('ori:progression-refresh'));
  } catch (_) {
    // The mission card has its own poll.
  }
  void window.PersonalAssistantToday?.refresh?.();
}

// refreshFirstLook reads one set-up folder's offer and takes the server's word
// for where its first look stands.
async function refreshFirstLook(offerID) {
  const id = String(offerID || '');
  if (!id) return;
  const before = currentFirstLook()?.state;
  const current = reviewResponseGuard(state.offer);
  try {
    const response = await fetch(`${DIGEST_ENDPOINT}?offer_id=${encodeURIComponent(id)}`, {
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) return;
    const payload = await readJSON(response);
    const offer = payload?.folder_digest?.offer;
    if (!current() || !offer || offer.id !== id) return;
    if (state.offer?.id === id && offer.status === 'resolved') state.offer = offer;
    applyFirstLook(id, offer.first_task || null);
  } catch (_) {
    // The next tick, or the next open, reads it again.
    return;
  }
  const after = currentFirstLook()?.state;
  if (after !== 'seeded') state.firstLookMessage = '';
  render();
  announceOffer();
  // A look this tab started has finished: its report (known by the look's
  // task) opens the strip once when Today draws it.
  const finished = before === 'running' && after === 'finished';
  const lookTask = String(currentFirstLook()?.task_id || '');
  if (finished && lookTask && needsItemClaimed(`offer:${id}`)) claimNeedsItem(`folder:${lookTask}`);
  if (before !== after) firstLookMoved();
  // A hired agent's look that this page watched finish: the assistant points
  // at its report, and "Needs you" in that line opens it.
  if (
    finished &&
    state.offer?.id === id &&
    state.offer?.outcome?.first_look &&
    !setupCompletionView(state.offer, folderReceiptView(state.offer)).ready
  ) {
    const look = state.offer.first_task;
    const row = sayInConversation(
      reportedLine(look?.agent, state.offer.subject?.name || look?.folder_name)
    );
    linkNeedsYouWords(row, () => revealReportCard(look?.task_id));
  }
}

// sayInConversation adds one line the host wrote to the assistant's
// conversation on this page and returns its row. No model turn is spent on
// it, and it is not part of the stored history.
function sayInConversation(line) {
  if (typeof window === 'undefined' || !line) return null;
  try {
    return window.OriAskRouting?.appendMessage?.('assistant', line) || null;
  } catch (_) {
    // A page without the conversation shows the card alone.
    return null;
  }
}

// startFirstLook is the one click that spends model tokens on a folder's first
// look. The receipt's button and the mission card's both land here. A look that
// did not finish is run again through the ordinary manual task run, so the
// one-time start is never asked for twice (FR11). It resolves to what happened,
// for a caller that has its own card to update.
async function startFirstLook() {
  const look = currentFirstLook();
  const idle = { started: false, message: '' };
  if (!look || state.firstLookBusy) return idle;
  const current = reviewResponseGuard(state.offer);
  const retry = look.state === 'failed';
  if (!retry && !(look.state === 'seeded' && look.can_start === true)) return idle;
  // An assessment is tried again only when nothing has to be repaired first.
  const assessment = Boolean(String(look.recipe || '').trim());
  if (retry && assessment && look.can_retry !== true) return idle;
  const workspaceID = String(look.workspace_id || '').trim();
  const taskID = String(look.task_id || '').trim();
  if (!workspaceID || (retry && !taskID)) return idle;

  state.firstLookBusy = true;
  state.firstLookMessage = '';
  render();
  announceOffer();
  let started = false;
  let reason = 'start_failed';
  try {
    const request = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
    const response = await fetch(
      `/api/workspaces/${encodeURIComponent(workspaceID)}/folder-first-task/start`,
      {
        ...request,
        body: JSON.stringify({
          execution_digest: look.executor?.digest || '',
          ...(retry ? { retry: true } : {})
        })
      }
    );
    const payload = await readJSON(response);
    if (response.ok) {
      started = payload?.started === true;
      reason = String(payload?.reason || 'start_failed');
    }
  } catch (_) {
    started = false;
  }
  if (!current()) return idle;
  if (started) {
    // This tab started it, so its report will open Today's strip once.
    claimNeedsItem(`offer:${look.offer_id}`);
    // The run is handed to the executor. Say so now; the read below confirms it.
    applyFirstLook(look.offer_id, {
      ...look,
      state: 'running',
      can_start: false,
      reason: '',
      message: '',
      detail: 'Running…'
    });
  } else if (reason === 'execution_changed') {
    state.firstLookMessage =
      'Executor/model or read scope changed. Review the refreshed disclosure, then start explicitly.';
  } else if (assessment) {
    state.firstLookMessage = retry ? ASSESSMENT_NOT_STARTED : assessmentStartMessage(reason);
  } else {
    state.firstLookMessage = retry
      ? FIRST_LOOK_NOT_STARTED
      : firstLookStartMessage(reason, look.workspace_name);
  }
  state.firstLookBusy = false;
  const message = state.firstLookMessage;
  render();
  announceOffer();
  if (started) firstLookMoved();
  // The server's reading replaces ours. A refused start may mean the look is
  // already running, or finished, somewhere else: the card then shows that.
  await refreshFirstLook(look.offer_id);
  return { started, message };
}

// FIRST_LOOK_NOT_STOPPED is what a Stop the server could not carry out says.
const FIRST_LOOK_NOT_STOPPED = 'The first look could not be stopped. Try again.';

// stopFirstLook is Stop on a running first look: the run is stopped and the
// same look is put back to wait for Start first look. The workspace, its agent
// and the folder link stay as they are.
async function stopFirstLook() {
  const look = currentFirstLook();
  if (!look || look.state !== 'running' || state.firstLookBusy) return false;
  const workspaceID = String(look.workspace_id || '').trim();
  if (!workspaceID) return false;
  const current = reviewResponseGuard(state.offer);
  state.firstLookBusy = true;
  state.firstLookMessage = '';
  render();
  let stopped = false;
  try {
    const response = await fetch(
      `/api/workspaces/${encodeURIComponent(workspaceID)}/folder-first-task/stop`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      }
    );
    const payload = await readJSON(response);
    // A look that already ended is not running to stop: the read below says so.
    stopped = response.ok && (payload?.stopped === true || payload?.reason === 'not_running');
  } catch (_) {
    stopped = false;
  }
  if (!current()) return false;
  state.firstLookBusy = false;
  await refreshFirstLook(look.offer_id);
  if (!current()) return stopped;
  if (stopped) firstLookMoved();
  else {
    state.firstLookMessage = FIRST_LOOK_NOT_STOPPED;
    render();
  }
  return stopped;
}

// workspaceNotRestored is what a Restore the server could not carry out says.
// The server's own message can name a Trash path, so it is not shown.
const workspaceNotRestored = name =>
  `${name} could not be restored. It may have been emptied from the Trash, or another workspace now has its name.`;

// restoreOutcomeWorkspace is Restore on a receipt whose workspace was deleted:
// the workspace comes back from the Trash with everything its setup made, the
// same as Undo after a delete on Home. The card then reads its offer again, so
// its links come back from the server rather than from here.
async function restoreOutcomeWorkspace() {
  const gone = workspaceGoneView(state.offer);
  if (!gone?.workspaceId || state.restoreBusy) return false;
  const offerID = state.offer.id;
  const current = reviewResponseGuard(state.offer);
  state.restoreBusy = true;
  state.restoreMessage = '';
  render();
  let restored = false;
  try {
    const response = await fetch(
      `/api/workspaces/${encodeURIComponent(gone.workspaceId)}/restore`,
      { method: 'POST' }
    );
    restored = response.ok;
    if (restored) showRestoreManagerNote(gone.name, await readRestoreResult(response));
  } catch (_) {
    restored = false;
  }
  if (!current()) return restored;
  state.restoreBusy = false;
  if (!restored) state.restoreMessage = workspaceNotRestored(gone.name);
  render();
  await refreshFirstLook(offerID);
  if (restored) void window.PersonalAssistantToday?.refresh?.();
  return restored;
}

async function pollSetup() {
  const current = reviewResponseGuard(state.offer);
  const id = state.offer?.id;
  if (!id) return;
  try {
    // The card's own offer, by name: another waiting offer may be the "current"
    // one, and a finished run must still show its own receipt.
    const response = await fetch(`${DIGEST_ENDPOINT}?offer_id=${encodeURIComponent(id)}`, {
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) return;
    const payload = await readJSON(response);
    if (!current() || state.offer?.id !== id) return;
    // Once the run settles the read returns the resolved offer, which ends the poll.
    if (payload?.folder_digest?.offer?.id !== id) return false;
    state.offer = payload.folder_digest.offer;
    announceOffer();
    render();
    return true;
  } catch (_) {
    // The next tick tries again.
    return false;
  }
}

// A card confirmation records intent before opening the reviewed install
// quest. A failed modal load leaves a Continue setup action for retry; the
// digest never creates a placeholder workspace or installs on scan.
async function startCapabilityJourney() {
  const offer = state.offer;
  const current = reviewResponseGuard(offer);
  if (!offer?.id || !offer?.capability?.setup_quest_id || state.busy) return;
  state.busy = true;
  showError('');
  render();
  try {
    if (offer.status === 'pending') {
      const { ok, payload } = await postOffer(offer.id, 'decide', {
        decision: 'yes',
        choice: 'project'
      });
      if (!current()) return;
      if (!ok) {
        showOfferFailure(payload);
        return;
      }
    }
    if (state.offer.portfolio?.existing_home) {
      await startExistingHomeCollection(state.offer);
      return;
    }
    if (state.offer.portfolio) {
      await startPortfolioSetup(state.offer);
      return;
    }
    const { openSpecialistSetupJourney } = await import('./setup-journey.js');
    if (!current()) return;
    const capability = state.offer.capability;
    const selection =
      capability.setup_source === 'plugin'
        ? {
            source: 'plugin',
            plugin_id: capability.setup_plugin_id,
            quest_id: capability.setup_quest_id
          }
        : { source: 'host', quest_id: capability.setup_quest_id };
    selection.folder_offer_id = state.offer.id;
    const opened = await openSpecialistSetupJourney(selection);
    if (!current()) return;
    if (!opened) {
      showError('Could not open setup. Choose Continue setup to try again.');
      if (musicDialogCurrent(musicDialogReference)) musicSetupDialog().open(musicDialogReference);
    } else if (musicSetupOffer(state.offer)) {
      returnFromMusicGuidedSetup(musicDialogReference);
    }
  } catch (error) {
    if (current())
      showError(error?.message || 'Could not open setup. Choose Continue setup to try again.');
  } finally {
    state.busy = false;
    render();
  }
}

// portfolioProviderAction names what confirming the portfolio card does to the
// reviewed Home provider. An older installed reviewed release is updated; the
// server refuses that while a Home still uses it.
export function portfolioProviderAction(provider = {}) {
  if (provider.installed && provider.update) {
    return `update the installed provider from ${provider.installed_version || 'its release'} to ${provider.version || 'the reviewed release'}`;
  }
  return provider.installed
    ? 'enable the installed provider'
    : 'install and enable the reviewed provider';
}

// The owner already has this Home, so nothing is installed or created. The
// server re-reads that Home itself (the browser names none) and records it as the
// outcome; landing in its library is navigation, and the library asks for its own
// initialize, root, and scan reviews before anything is granted or scanned.
async function startExistingHomeCollection(offer) {
  const current = reviewResponseGuard(offer);
  const result = await postOffer(offer.id, 'existing-home', {});
  if (!current()) return;
  if (!result.ok) {
    if (result.payload?.needs_pick) showOfferFailure(result.payload);
    else
      showError(
        'Your Music Production Home could not be read right now, so nothing was added. Open the Home and use Add folder there.'
      );
    return;
  }
  render();
  continuePortfolioToLibrary(result.payload?.offer);
}

async function startPortfolioSetup(offer) {
  const current = reviewResponseGuard(offer);
  const url = `${DIGEST_ENDPOINT}/offers/${encodeURIComponent(offer.id)}/home-provider`;
  const post = async data => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(data)
    });
    const body = await readJSON(response);
    if (!response.ok) {
      throw new Error(body?.error || body?.message || 'The Home provider is unavailable.');
    }
    return body.home_provider;
  };
  let provider = await post({});
  if (!current()) return;
  if (!provider?.plugin_id) throw new Error('The reviewed Home provider is unavailable.');
  if (!provider.ready) {
    const disclosure = provider.disclosure || {};
    const action = portfolioProviderAction(provider);
    const parts = [
      `Set up Music Production Home: ${action}?`,
      `Plugin: ${provider.plugin_id} ${provider.version || ''}`,
      provider.source ? `Reviewed source: ${provider.source}` : '',
      (disclosure.AssistantProgramHomes || []).length
        ? `Homes: ${disclosure.AssistantProgramHomes.join(', ')}`
        : '',
      (disclosure.Skills || []).length ? `Skills: ${disclosure.Skills.join(', ')}` : '',
      'Only the reviewed provider is installed; project integrations and the native music apps are not installed.'
    ].filter(Boolean);
    if (!window.confirm(parts.join('\n'))) return;
    provider = await post({ confirm: true, reviewed_version: provider.version });
    if (!current()) return;
    if (!provider?.ready) throw new Error('The Home provider could not be enabled.');
  }
  const response = await fetch('/api/workspaces/group-templates', {
    headers: { Accept: 'application/json' }
  });
  const payload = await readJSON(response);
  if (!current()) return;
  if (!response.ok) throw new Error('The Home setup templates are unavailable.');
  const matches = (payload?.group_templates || []).filter(
    item => item.kind === 'managed_home' && item.provider?.plugin_id === provider.plugin_id
  );
  if (matches.length !== 1) throw new Error('The reviewed Home template is missing or ambiguous.');
  const template = matches[0];
  if (template.home?.state === 'exists' && template.home.workspace_id) {
    const result = await postOffer(offer.id, 'resolve', { home_id: template.home.workspace_id });
    if (!current()) return;
    if (!result.ok)
      throw new Error('That Home was not created for this offer. Pick another collection.');
    render();
    continuePortfolioToLibrary(result.payload?.offer);
    return;
  }
  if (template.availability?.state !== 'creatable')
    throw new Error('This Home cannot be prepared right now.');
  const manager = window.sessionManager;
  const picker = window.GroupTemplateCreator;
  if (!manager?.showAddWorkspaceModal || !picker?.select)
    throw new Error('The Home creator is unavailable.');
  manager.showAddWorkspaceModal({
    kind: 'group',
    entryPoint: 'folder_digest_portfolio',
    drafts: { group: { name: template.proposed_group_name || 'Music Production Home' } },
    onCreated: async ({ groupId }) => {
      const result = await postOffer(offer.id, 'resolve', { home_id: groupId });
      if (!current()) return;
      if (!result.ok)
        throw new Error(
          'The Home was built, but its folder offer is still open. Continue setup to reconcile it.'
        );
      render();
      // Returned, not navigated: the creator still staffs and navigates after
      // this callback and would overwrite a navigation started here. It honours
      // the URL only when nothing needs its own landing notice.
      return portfolioLibraryURL(result.payload?.offer) || undefined;
    }
  });
  const context = manager.workspaceCreatorContext;
  for (let retry = 0; retry < 40 && picker.stateFor(context)?.status !== 'ready'; retry++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (!current()) return;
  if (manager.workspaceCreatorContext !== context || !picker.select(manager, template.id)) {
    throw new Error('The exact Home template could not be selected. Nothing was created.');
  }
}

// This is navigation only. Resolving the portfolio offer never grants a root
// or starts a scan; the Home's separate review UI owns those decisions.
export function portfolioLibraryURL(offer) {
  if (offer?.outcome?.kind !== 'home') return '';
  const route = resolvedRouteFor(offer);
  if (!/^\/workspaces\/[^/?#]+\/?$/.test(route) || !offer?.id) return '';
  return `${route.replace(/\/$/, '')}/assistant?folder_offer_id=${encodeURIComponent(offer.id)}#projectLibraryPanel`;
}

// Landing in the Home's library is not a consequence: the library opens on the
// carried collection and still asks for its own initialize, root, and scan
// reviews, so a separate "continue?" dialog only delays it. Cancelling here
// would leave a Home the user just created and no obvious way back to the folder.
function continuePortfolioToLibrary(offer) {
  const url = portfolioLibraryURL(offer);
  if (url) window.location.assign(url);
}

// startManualTidy is the tidy's Adjust…: the ordinary File Janitor creator,
// named after the folder, whose own setup wizard asks for the folder through
// its picker. The offer stays where it is; nothing is decided by looking.
function startManualTidy() {
  const offer = state.offer;
  const manager = typeof window !== 'undefined' ? window.sessionManager : null;
  if (!manager?.showAddWorkspaceModal) {
    if (typeof window !== 'undefined')
      window.location.assign('/workspaces/new?template=file-janitor');
    return;
  }
  showError('');
  manager.showAddWorkspaceModal({
    entryPoint: 'folder_digest',
    name: `Filing — ${String(offer?.folder || '').trim() || 'folder'}`,
    blueprint: 'file-janitor',
    blueprintNote: 'Choose the folder to file in the setup wizard after creating.'
  });
}

// act runs the current offer's action with this id, for the mission card that
// renders the same offer inline. Returns false when there is no such action
// to run: no offer, an offer already decided, or an unknown id.
function act(actionId) {
  const action = offerActionById(state.offer, state.confirm, actionId);
  if (!action) return false;
  runAction(action);
  return true;
}

// offerActionById finds the offer's action with this id, or null when there is
// none to run: no offer, an offer already decided, or an unknown id.
export function offerActionById(offer, confirm, actionId) {
  const view = folderOfferView(offer, { confirm });
  if (!view.visible || (view.decided && !view.resume)) return null;
  // A hire's Adjust sits beside its lines rather than in the action row.
  return (
    [...(view.actions || []), ...(view.hire?.adjust ? [view.hire.adjust] : [])].find(
      candidate => candidate.id === actionId
    ) || null
  );
}

// openHQCard opens the drawer on the card that builds the HQ, expanded even when
// the user deferred it with Not now. It builds nothing.
function openHQCard() {
  const panel = window.PersonalAssistantPanel;
  if (!panel || typeof panel.open !== 'function') return false;
  if (!panel.open(document.getElementById('personalAssistantLauncher'))) return false;
  window.PersonalAssistantToday?.expand?.();
  return window.PersonalAssistantHQCard?.expand?.() === true;
}

// openChooser is the user asking to explore a folder: the composer's Add
// folder, Home's toolbar button, the `folder=show` link, the mission's Start,
// or an offer's own "Show another folder". Every one of them starts the same
// turn in the conversation. Established local Macs attach without inspection; explicit guided and assisted choices keep the folder-agent card.
// Offers made
// before this change keep their own controls until they are decided.
let assistantExplore = null;
function openChooser(suggestion = '', fromAttach = false) {
  assistantExplore?.stop();
  if (!fromAttach) endFolderGuide();
  if (folderGuide) folderGuide.step = 'choose';
  state.guidedFolder = folderGuide?.hint || null;
  if (!state.available) {
    openHQCard();
    return;
  }
  enterThread({ byUser: true });
  state.chooserOpen = true;
  state.scanFailed = false;
  showError('');
  render();
  const els = elements();
  els?.root?.scrollIntoView?.({ block: 'nearest' });
  // This explicit HQ shortcut only prepares the existing consent card. It
  // cannot hire/start an agent; missing Documents leaves this chooser open.
  if (suggestion === 'documents') {
    void chooseForAgent({ chip: 'documents' });
    return;
  }
  if (assistantExplore && !suggestion && !folderGuide) {
    assistantExplore.open();
    return;
  }
  // The first folder, or the typed path when there are none to offer.
  const first =
    (folderGuide?.tips && els?.chips?.querySelector('[data-chip="documents"]')) ||
    els?.chips?.querySelector('button') ||
    els?.typedFolder?.querySelector('input');
  first?.focus?.();
}

// closeChooser puts the chooser away (Esc) and returns focus to where the
// folder was asked for.
function closeChooser() {
  assistantExplore?.stop();
  endFolderGuide();
  state.guidedFolder = null;
  state.chooserOpen = false;
  showStatus('');
  render();
  const back = [
    document.getElementById('personalAssistantAttachMenu'),
    document.getElementById('personalAssistantInput')
  ].find(node => node && !node.hidden && !node.disabled && node.offsetParent !== null);
  back?.focus?.();
}

async function load() {
  state.scanFailed = false;
  state.freshScan = false;
  let revealFirstPrompt = false;
  const generation = state.reviewGeneration;
  const endpoint =
    state.reviewSlot && state.offer?.id
      ? `${DIGEST_ENDPOINT}?offer_id=${encodeURIComponent(state.offer.id)}`
      : DIGEST_ENDPOINT;
  try {
    const response = await fetch(endpoint, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`folder digest ${response.status}`);
    const payload = await readJSON(response);
    if (generation !== state.reviewGeneration) return;
    state.digest = payload?.folder_digest || null;
    state.offer = state.digest?.offer || null;
    state.confirm = '';
    state.firstLookMessage = '';
    state.restoreMessage = '';
    state.pinned = folderPinnedOffer(state);
    const prompt = firstFolderPromptView(state.digest, state.available);
    if (prompt.expand && !state.prompting) {
      revealFirstPrompt = true;
      // The assistant speaks first: its prompt is the first message in the
      // conversation, with no request from the user above it.
      enterThread({ byUser: false });
      state.handOver = true;
      state.chooserOpen = true;
      state.prompting = true;
      // The chooser shows immediately; persisting the receipt cannot delay it.
      void fetch(`${DIGEST_ENDPOINT}/prompted`, { method: 'POST' })
        .then(response => {
          if (!response.ok) throw new Error('Could not save the folder prompt');
          state.digest.prompt_first_folder = false;
        })
        .catch(() => showStatus('Could not save the prompt. It may appear again after a reload.'))
        .finally(() => {
          state.prompting = false;
        });
    }
  } catch (_) {
    state.digest = state.digest || { chips: [], picker_available: false };
  }
  render();
  // What needs the user comes before the conversation and can put the first
  // prompt below the fold. Reveal it once inside an already-open drawer,
  // without scrolling Home when the relationship changes in a closed panel.
  if (revealFirstPrompt && !document.getElementById('personalAssistantPanel')?.hidden) {
    elements()?.chooser?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }
  announceOffer();
}

// Exact Home-card navigation deliberately bypasses load(): load may persist
// the first-folder prompt. This path is GET-only and never changes the chat.
async function showHomeReview(offerId, valid = () => true) {
  if (!offerId || state.busy || !state.available || !valid()) return false;
  const generation = state.reviewGeneration;
  try {
    const response = await fetch(`${DIGEST_ENDPOINT}?offer_id=${encodeURIComponent(offerId)}`, {
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) return false;
    const payload = await readJSON(response);
    const offer = payload?.folder_digest?.offer;
    if (
      !valid() ||
      generation !== state.reviewGeneration ||
      state.busy ||
      offer?.id !== offerId ||
      offer.conversation_id ||
      offer.status !== 'pending'
    )
      return false;
    state.reviewGeneration++;
    state.reviewSlot = null;
    state.offer = offer;
    state.inThread = false;
    state.userAsked = false;
    state.pinned = offer.id;
    state.confirm = '';
    render();
    return true;
  } catch (_) {
    return false;
  }
}

// The folder agent's place in the conversation: a host drawn just above the
// offer card, so the chooser, the scene and the status line stay as they are.
function folderAgentHost(els) {
  if (!els?.offer?.parentNode) return null;
  let host = document.getElementById('personalAssistantFolderAgent');
  if (!host) {
    host = document.createElement('div');
    host.id = 'personalAssistantFolderAgent';
    host.className = 'pa-folder__agent';
    els.offer.parentNode.insertBefore(host, els.offer);
  }
  return host;
}

// The drawer's one followed folder agent, presented on Home's map: one
// presenter at a time, replaced when the drawer follows another workspace.
let mapPresenter = null;
function folderAgentPresenter(workspaceID) {
  if (mapPresenter && mapPresenter.workspaceID === workspaceID) return mapPresenter.presenter;
  mapPresenter?.presenter.dispose();
  mapPresenter = null;
  if (!workspaceID || !document.getElementById('cockpitMap')) return null;
  mapPresenter = {
    workspaceID,
    presenter: commanderPresenter(homeCommanderMap(workspaceID), {
      action: 'Show on map',
      // The balloon speaks with the face its tile on Home's map draws, not
      // initials. Home's cockpit gives it; a page without one draws initials.
      face: name => window.OriHomeCockpit?.commanderFace?.(name) || ''
    })
  };
  return mapPresenter.presenter;
}

// chatHoldsFolderPlan is whether the chat box holds the folder agent's plan: it
// is open (not stepped aside) and the agent has something for the person, a
// report (a plan to review, or a question) or a failed look (visual-hire FR22,
// FR24). While the agent looks, or with the box closed, it holds nothing: the one
// line in the chat and the plan in the Commander's balloon go on as before.
export function chatHoldsFolderPlan({ open = false, suspended = false, state = '' } = {}) {
  return open === true && suspended !== true && (state === 'reported' || state === 'failed');
}

function renderFolderAgent(els) {
  const host = folderAgentHost(els);
  if (!host) return;
  const { card, view, error } = state.agent;
  if (!card && !view) {
    folderAgentPresenter('');
    host.hidden = true;
    host.replaceChildren();
    return;
  }
  host.hidden = false;
  if (els.offer) els.offer.hidden = true;
  if (view) {
    const shown = folderAgentReportView(view);
    const opening = Boolean(state.agent.opening);
    const card = compact =>
      renderFolderAgentReport(shown, document, {
        error,
        opening,
        compact,
        onAction: (action, button, extra) => void folderAgentAction(shown, action, button, extra)
      });
    // While the folder's tile is on Home's map, its Commander speaks there
    // and this card shrinks to one line with Show on map (FR15) while the agent
    // looks. When its look ends with a plan, a question or a failure and this box
    // is open, the box shows the full card and the balloon keeps its one line, so
    // the plan's controls exist in one place (visual-hire FR22, FR24).
    const presenter = folderAgentPresenter(shown.workspaceID);
    const drawn = presenter?.present({
      view: shown,
      raw: view,
      previous: state.agent.shown || null,
      followed: true,
      error,
      opening,
      host,
      doc: document,
      card,
      chatHolds: () =>
        chatHoldsFolderPlan({
          open: window.PersonalAssistantPanel?.isOpen?.() === true,
          suspended: window.PersonalAssistantPanel?.isSuspended?.() === true,
          state: shown.state
        })
    });
    state.agent.shown = shown;
    if (!drawn) host.replaceChildren(card(false));
    return;
  }
  folderAgentPresenter('');
  host.replaceChildren(
    renderFolderAgentCard(card, document, {
      error,
      onStart: (brief, button, hire) => void startAgent(brief, button, hire)
    })
  );
}

// chooseForAgent is the Explore entry's front door: the server chooses the
// folder (dialog, known folder or typed path) and answers with the one card.
async function chooseForAgent(body) {
  if (state.busy) return;
  const guidedFolder = state.guidedFolder;
  enterThread({ byUser: !state.inThread });
  if (body.picker) state.chooserOpen = true;
  state.busy = true;
  showError('');
  showStatus(body.picker ? 'Choose a folder in the dialog…' : '');
  render();
  try {
    // The workspace page the folder is fed from: the server records a feed
    // from inside one of the owner's Homes and does not ask that Home's
    // premise again (confirm-and-visible-installs FR8).
    let from = '';
    try {
      from = String(collectCurrentWorkspaceContext()?.workspace_id || '');
    } catch (_) {
      from = '';
    }
    const result = await chooseFolder({
      ...body,
      ...(from ? { from_workspace_id: from } : {}),
      ...(guidedFolder ? { guided_hq: guidedFolder.hq, guided_attempt: guidedFolder.attempt } : {})
    });
    if (result.error) {
      showStatus(
        body.chip === 'documents'
          ? 'Documents could not be chosen. Choose another folder, or try again.'
          : result.error
      );
      return;
    }
    if (result.cancelled || !result.card) {
      showStatus('');
      return;
    }
    endFolderGuide();
    stopAgentPoll();
    state.agent = {
      guidedFolder,
      card: folderAgentCardView(result.card),
      view: null,
      error: '',
      busy: false,
      poll: 0
    };
    state.offer = null;
    state.chooserOpen = false;
    showStatus('');
  } catch (_) {
    showStatus('That folder could not be chosen right now.');
  } finally {
    state.busy = false;
    render();
    document.getElementById('personalAssistantFolderAgent')?.scrollIntoView?.({ block: 'nearest' });
  }
}

// After a hire is accepted on Home with the map showing, the chat box narrows so
// the map and the new tile are visible (visual-hire FR15, FR17). The cockpit
// owns the arrival pan for every entry, independently of drawer narrowing. The panel answers 'skipped' when
// the box is closed, stepped aside or on the phone sheet: the tile still builds
// and pans without waiting for a narrowing that will not happen. The workspace page, Needs you and any page without Home's map never
// get this far (FR21).
function narrowForHiredAgent(workspaceID) {
  const id = String(workspaceID || '').trim();
  if (!id) return;
  const showing = homeMapShowing({
    hasMap: Boolean(document.getElementById('cockpitMap')),
    view: document.getElementById('homeCockpit')?.dataset?.view || ''
  });
  if (!showing) return;
  window.PersonalAssistantPanel?.narrowForHire?.(id);
}

async function startAgent(brief, button, hire) {
  const card = state.agent.card;
  const hint = state.agent.guidedFolder;
  if (!card || state.agent.busy) return;
  state.agent.busy = true;
  if (button) button.disabled = true;
  try {
    const result = await startFolderAgent(card.token, brief, globalThis.fetch, hire);
    if (result.error) {
      // A refusal (a taken name, a model gone) redraws the card as typed.
      card.brief = brief;
      state.agent.error = result.duplicate?.name
        ? `${result.error} Open ${result.duplicate.name} from the map.`
        : result.error;
      if (result.repick) state.agent.card = null;
      if (result.repick) openChooser('assisted');
      return;
    }
    recordFolderWorkspace(hint, result.view?.workspace_id);
    state.guidedFolder = null;
    state.agent = { card: null, view: result.view, error: '', busy: false, poll: 0 };
    announceAgent(
      `${result.view?.agent_name || 'The agent'} is looking around ${result.view?.folder_name || 'the folder'}.`
    );
    window.dispatchEvent?.(
      new CustomEvent('ori:folder-agent-started', {
        detail: { workspaceID: result.view?.workspace_id, built: true }
      })
    );
    narrowForHiredAgent(result.view?.workspace_id);
    scheduleAgentPoll();
  } catch (_) {
    state.agent.error = 'The agent could not be started right now.';
  } finally {
    state.agent.busy = false;
    render();
  }
}

async function folderAgentAction(shown, action, button, extra) {
  if (button) button.disabled = true;
  const result = await postFolderAgentAction(shown, action, globalThis.fetch, extra);
  state.agent.error = result.error || '';
  if (result.view) state.agent.view = result.view;
  render();
  scheduleAgentPoll();
}

function announceAgent(text) {
  const els = elements();
  if (els?.status) setText(els.status, text);
}

function stopAgentPoll() {
  if (state.agent.poll) clearTimeout(state.agent.poll);
  state.agent.poll = 0;
}

// The look and a setup run in the background; the card follows them until
// the report or the receipt is final.
function scheduleAgentPoll() {
  stopAgentPoll();
  const view = state.agent.view;
  // A reading of the songs after "Learn them" runs in the background too.
  if (!folderAgentLive(view)) return;
  state.agent.poll = setTimeout(async () => {
    state.agent.poll = 0;
    const fetched = await fetchFolderAgent(view.workspace_id).catch(() => null);
    if (state.agent.view !== view) return;
    const next =
      fetched?.workspace_id === view.workspace_id ? fetched : unavailableFolderStatus(view);
    // The map behind the drawer builds the place as it is made, before the
    // run's end opens it, so the open waits for that motion.
    notifyPlacement(view, next);
    // The look ended with something for the person: the chat box comes back to
    // the width it had before the hire, once, unless the person has changed it
    // since (visual-hire FR22, FR23). The panel answers 'kept' or 'none' and
    // moves nothing then; a closed box stays closed.
    if (folderLookEnded(view, next))
      window.PersonalAssistantPanel?.restoreHireWidth?.(next.workspace_id);
    // A run watched to its end opens the place, as the card's link would;
    // a card no longer on the page opens nothing.
    const finished = setupFinished(view, next);
    state.agent.view = next;
    state.agent.opening =
      finished &&
      document.getElementById('personalAssistantFolderAgent')?.isConnected !== false &&
      openFolderAgentPlace(next);
    render();
    if (next.state === 'reported' || finished) window.PersonalAssistantPanel?.refreshToday?.();
    scheduleAgentPoll();
  }, 1000);
}

async function scan(body) {
  if (state.busy) return;
  // Explore a folder starts an agent on it; the digest is not called here.
  // A picked file still goes to the digest until its entry moves too.
  if (!body.file) {
    await chooseForAgent(body);
    return;
  }
  stopAgentPoll();
  state.agent = { card: null, view: null, error: '', busy: false, poll: 0 };
  // Exploring happens in the conversation. A scan asked for from a card in
  // Needs you ("Pick it again") starts the turn there; one asked for from the
  // chooser is already in it. The dialog's own status line is in the chooser.
  enterThread({ byUser: !state.inThread });
  if (body.picker || body.file) state.chooserOpen = true;
  state.busy = true;
  state.scanning = !body.picker && !body.file;
  state.scanFailed = false;
  state.freshScan = false;
  state.scanName =
    body.picker || body.file
      ? ''
      : folderChooserView(state.digest).chips.find(chip => chip.id === body.chip)?.label ||
        'your folder';
  const els = elements();
  if (els?.why) els.why.open = false;
  showError('');
  showStatus(
    body.file ? 'Choose a file in the dialog…' : body.picker ? 'Choose a folder in the dialog…' : ''
  );
  render();
  try {
    const response = await fetch(`${DIGEST_ENDPOINT}/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    });
    const payload = await readJSON(response);
    if (!response.ok) {
      state.scanFailed = true;
      showStatus(
        String(payload?.error || 'That folder could not be looked at. Choose a different folder.')
      );
      return;
    }
    if (payload?.cancelled) {
      showStatus('');
      return;
    }
    state.offer = payload?.offer || null;
    state.freshScan = Boolean(state.offer);
    state.confirm = '';
    state.handOver = false;
    // The folder is chosen: the scene and the offer are the replies now, and
    // "Explore a folder" can be asked for again.
    if (state.offer) state.chooserOpen = false;
    showStatus('');
    announceOffer();
  } catch (_) {
    state.scanFailed = true;
    showStatus('That folder could not be looked at right now.');
  } finally {
    state.scanning = false;
    state.busy = false;
    render();
    // What the assistant found is its newest reply: bring it into view.
    if (state.freshScan) elements()?.offer?.scrollIntoView?.({ block: 'nearest' });
    if (pendingProjectRun?.offerID === state.offer?.id && !state.offer?.needs_pick) {
      void onSetupProjectReady(pendingProjectRun.runID);
    }
  }
}

// postOffer sends one offer action (decide or resolve) and returns the
// response, updating the shown offer on success.
async function postOffer(offerId, action, body, { signal } = {}) {
  const generation = state.reviewGeneration;
  const response = await fetch(
    `${DIGEST_ENDPOINT}/offers/${encodeURIComponent(offerId)}/${action}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      signal,
      // Choosing is a plan-fenced edit, not a recorded setup decision.
      body: JSON.stringify(
        action === 'entry' ? body : { ...body, request_id: body?.request_id || requestId() }
      )
    }
  );
  const payload = await readJSON(response);
  if (
    (response.ok || response.status === 409) &&
    payload?.offer?.id === offerId &&
    generation === state.reviewGeneration &&
    state.offer?.id === offerId &&
    (!body?.home_staffing ||
      Number(payload.offer.home_staffing?.revision || 0) >=
        Number(state.offer.home_staffing?.revision || 0))
  ) {
    state.offer = payload.offer;
    state.confirm = '';
    announceOffer();
  }
  return { ok: response.ok, payload };
}

function showOfferFailure(payload) {
  if (payload?.needs_pick) {
    // Said on the card that was pressed, which now offers Pick it again, and
    // in the chooser as well when that is open.
    const message = String(payload?.error || 'Pick the folder again.');
    showError(message);
    if (state.offer)
      state.offer = {
        ...state.offer,
        needs_pick: true,
        needs_pick_reason: payload.needs_pick_reason || 'lost'
      };
    if (state.chooserOpen) showStatus(message);
    return;
  }
  showError(String(payload?.error || 'That could not be saved. Try again.'));
}

// focusFolderAction moves focus to the first of the named card actions that is
// there, so a keyboard user lands on what the card now offers.
function focusFolderAction(...ids) {
  const controls = offerActionControls();
  for (const id of ids) {
    const control = controls.find(node => node.dataset.folderAction === id);
    if (control) {
      control.focus({ preventScroll: true });
      return;
    }
  }
}

// The card's actions are its row and, for a stopped setup, Remove in the
// headline row. Focus is looked for and restored across both.
function offerHeadActions() {
  return document.getElementById('personalAssistantFolderOfferHeadActions');
}

function offerActionControls() {
  return [elements()?.actions, offerHeadActions()].flatMap(scope =>
    scope ? Array.from(scope.querySelectorAll('[data-folder-action]')) : []
  );
}

function inOfferActions(node) {
  return Boolean(
    node && (elements()?.actions?.contains(node) || offerHeadActions()?.contains(node))
  );
}

// Home staffing is a bounded edit on this same offer, never Set up. Ranking
// leaves manual controls available; ordinary mutations use the card's busy gate.
async function reviewFolderHomeStaffing(input, { signal } = {}) {
  const offerID = state.offer?.id;
  const generation = state.reviewGeneration;
  const current = () => generation === state.reviewGeneration && state.offer?.id === offerID;
  if (!offerID || state.busy || input.action === 'prepare_staffing')
    throw new Error('Reopen the current Home review before choosing its team.');
  const mutation = input.action !== 'recommend_staffing';
  if (mutation) {
    state.busy = true;
    render();
  }
  try {
    const { ok, payload } = await postOffer(
      offerID,
      mutation ? 'adjust' : 'review',
      { home_staffing: input },
      { signal }
    );
    if (!current()) throw new DOMException('The review changed', 'AbortError');
    if (!ok) {
      const response = await fetch(`${DIGEST_ENDPOINT}?offer_id=${encodeURIComponent(offerID)}`, {
        signal,
        headers: { Accept: 'application/json' }
      });
      const refreshed = response.ok ? await readJSON(response) : null;
      if (current() && refreshed?.folder_digest?.offer?.id === offerID)
        state.offer = refreshed.folder_digest.offer;
      throw new Error(
        payload?.error || 'The Home team changed. Check the current review and try again.'
      );
    }
    render();
    return state.offer.home_staffing || state.offer.plan?.home_staffing;
  } finally {
    if (current()) {
      if (mutation) state.busy = false;
      render();
    }
  }
}

// reviewSoftware is the click on Review setup (or Review again). It is the one
// request that lets the server read the project's README, instructions and
// build files; the card says so while it waits. It sends no folder and no file
// name, and it sets nothing up.
async function reviewSoftware() {
  const offer = state.offer;
  if (!offer?.id || state.busy) return;
  const generation = state.reviewGeneration;
  const subject = String(offer.subject?.name || offer.folder || '').trim() || 'the project';
  state.busy = true;
  state.softwareAdjusting = '';
  state.progress = `Reading ${subject}'s README, instructions and build files…`;
  showError('');
  render();
  try {
    const { ok, payload } = await postOffer(offer.id, 'review', {});
    if (generation !== state.reviewGeneration) return;
    if (!ok) showOfferFailure(payload);
  } catch (_) {
    if (generation === state.reviewGeneration)
      showError('The project could not be read just now. Try again.');
  } finally {
    state.progress = '';
    state.busy = false;
    render();
    focusFolderAction('setup', 'adjust', 'review');
  }
}

// saveSoftwareNames sends the names typed on the card. The server redraws the
// plan for them; nothing is created. A refused name keeps what was typed, so
// it can be corrected rather than typed again.
// The Adjust sheet of a proposed group on Home's own card. It is the sheet the
// composer uses; here Done saves the choices on the offer, and the card is drawn
// again with the plan the server stamped for them. Nothing is created.
let structureAdjust = null;

function closeStructureAdjust(returnFocus = true) {
  if (!structureAdjust) return;
  structureAdjust.sheet.element.remove();
  structureAdjust = null;
  if (returnFocus) focusFolderAction('adjust');
}

function openStructureAdjust() {
  const offer = state.offer;
  const els = elements();
  if (!offer?.structure || state.busy || !els?.actions) return;
  closeStructureAdjust(false);
  const sheet = createAdjustSheet({
    structure: offer.structure,
    // Home's own card can walk through installing the Home's plugin.
    guidedHome: true,
    onCancel: () => closeStructureAdjust(),
    onDone: adjustment => void saveStructureAdjust(offer.id, adjustment)
  });
  els.actions.before(sheet.element);
  structureAdjust = { sheet, offerId: offer.id };
  sheet.focus();
}

async function saveStructureAdjust(offerId, adjustment) {
  const open = structureAdjust;
  if (!open || open.offerId !== offerId || state.offer?.id !== offerId || state.busy) return;
  const generation = state.reviewGeneration;
  state.busy = true;
  showError('');
  render();
  let saved = false;
  try {
    const { ok, payload } = await postOffer(offerId, 'structure', { structure: adjustment });
    if (generation !== state.reviewGeneration) return;
    if (!ok) {
      // The server's sentence names the part it refused (a name that is taken,
      // a folder that is already a workspace).
      open.sheet.setError(
        String(
          payload?.message ||
            payload?.error ||
            'Those changes could not be applied. Nothing was saved.'
        )
      );
      return;
    }
    saved = true;
  } catch (_) {
    open.sheet.setError('The changes could not be saved. Try again.');
  } finally {
    state.busy = false;
    if (saved) closeStructureAdjust(false);
    render();
    if (saved) focusFolderAction('adjust');
  }
}

// proposeGroupInstead turns a collection listed in its Home back into the
// plain group with a workspace per folder. It creates nothing: the card is
// drawn again from the proposal the server returns.
async function proposeGroupInstead() {
  const offer = state.offer;
  if (!offer?.id || state.busy) return;
  const generation = state.reviewGeneration;
  state.busy = true;
  showError('');
  render();
  try {
    const { ok, payload } = await postOffer(offer.id, 'structure', {
      structure: { group_type: 'group' }
    });
    if (generation !== state.reviewGeneration) return;
    if (!ok) showError(String(payload?.message || 'That could not be changed. Try again.'));
  } catch (_) {
    showError('That could not be changed. Try again.');
  } finally {
    state.busy = false;
    render();
    focusFolderAction('setup', 'adjust');
  }
}

async function saveSoftwareNames() {
  const offer = state.offer;
  if (!offer?.id || state.busy) return;
  const els = elements();
  if (els?.workspaceName && !els.workspaceName.reportValidity()) return;
  const generation = state.reviewGeneration;
  state.busy = true;
  showError('');
  render();
  let saved = false;
  try {
    const { ok, payload } = await postOffer(offer.id, 'adjust', {
      workspace_name: String(state.workspaceName || '').trim(),
      assistant_name: String(state.assistantName || '').trim()
    });
    if (generation !== state.reviewGeneration) return;
    if (!ok) {
      if (payload?.needs_pick) showOfferFailure(payload);
      else
        showError(
          'Those names could not be used. A name cannot be empty, longer than 120 characters, or contain a slash or a line break.'
        );
      return;
    }
    saved = true;
    state.softwareAdjusting = '';
  } catch (_) {
    if (generation === state.reviewGeneration)
      showError('The names could not be saved. Try again.');
  } finally {
    state.busy = false;
    render();
    if (saved) focusFolderAction('adjust');
  }
}

// chooseCandidate tells the server which of the software projects a folder
// holds the card is about. It names a candidate the server listed for this
// offer, never a folder, and sets nothing up: the chosen project's plan is the
// next thing the card shows.
async function chooseCandidate(action) {
  const offer = state.offer;
  if (!offer?.id || state.busy) return;
  const generation = state.reviewGeneration;
  state.busy = true;
  showError('');
  render();
  try {
    const { ok, payload } = await postOffer(offer.id, 'candidate', {
      candidate_id: action.candidate
    });
    if (generation !== state.reviewGeneration) return;
    if (!ok) {
      showOfferFailure(payload);
      return;
    }
    // The choice was the "which project" answer; go straight to its plan.
    if (state.offer?.verdict === 'mixed' || state.offer?.verdict === 'ambiguous')
      state.confirm = 'project';
  } catch (_) {
    if (generation === state.reviewGeneration) showError('That could not be saved. Try again.');
  } finally {
    state.busy = false;
    render();
  }
}

export function folderDecisionProgress(offer, action) {
  const subject = String(offer?.subject?.name || offer?.folder || '').trim() || 'the folder';
  if (action.walkthrough) return `Setting up Filing for ${subject}…`;
  if (action.create && offer?.operation === 'link_supporting_folder')
    return `Linking ${subject} as a supporting folder in ${offer.destination?.name || 'the reviewed project'}…`;
  if (action.create) return `Setting up the workspace for ${subject}…`;
  return '';
}

async function decide(action) {
  const offer = state.offer;
  if (!offer?.id || state.busy) return;
  const generation = state.reviewGeneration;
  if (action.create && state.editingName && !elements()?.workspaceName?.reportValidity()) return;
  state.busy = true;
  showError('');
  // A setup takes a few seconds (a workspace, a grant, a scan); the card
  // says so rather than sitting there disabled.
  state.progress = folderDecisionProgress(offer, action);
  render();
  try {
    const body = { decision: action.decision, choice: action.choice || '' };
    // The card's confirmed plan: the assistant sets the workspace up itself.
    if (action.create === true) {
      body.create = true;
      if (offer.conversation_id) body.review_digest = offer.review_digest || '';
      if (offer.conversation_id && state.editingName) body.workspace_name = state.workspaceName;
    }
    const { ok, payload } = await postOffer(offer.id, 'decide', body);
    if (generation !== state.reviewGeneration) return;
    if (!ok) {
      showOfferFailure(payload);
      return;
    }
    // A tidy, or a workspace the assistant set up, resolves in the same
    // request. A tidy from the confirmed plan is shown as it happened (the
    // setup card's walkthrough, ending on its review); anything else opens
    // its route: the first review batch, the workspace that already manages
    // the folder, or the new workspace.
    const route = resolvedRouteFor(state.offer);
    // The server-authored receipt is the confirmation of what Set up actually
    // made. Stay on it until the user presses Open <workspace>.
    if (action.create === true && folderReceiptView(state.offer).visible) return;
    if (action.walkthrough && (await revealSetupWalkthrough(state.offer))) return;
    if (route && typeof window !== 'undefined') window.location.assign(route);
  } catch (_) {
    if (generation === state.reviewGeneration) showError('That could not be saved. Try again.');
  } finally {
    state.progress = '';
    state.busy = false;
    render();
  }
}

// revealSetupWalkthrough shows a fresh tidy as the setup it was: the
// assistant-led setup card (under Needs you) with its receipts — the
// workspace, the File Curator, the folder, the paused watch, the first scan —
// and its walkthrough open, ending on the review. Returns false when there is
// no fresh run to show (the folder was already managed, or the card is not on
// this page), so the caller opens the route instead.
async function revealSetupWalkthrough(offer) {
  if (typeof window === 'undefined') return false;
  if (String(offer?.status || '') !== 'resolved' || offer?.outcome?.kind !== 'tidy') return false;
  if (offer?.outcome?.existing === true) return false;
  const setup = window.AssistantLedSetup;
  if (!setup || typeof setup.load !== 'function') return false;
  let projection = null;
  try {
    projection = await setup.load('');
  } catch (_) {
    return false;
  }
  if (!projection?.run) return false;
  const panel = window.PersonalAssistantPanel;
  if (panel && typeof panel.open === 'function') {
    // The setup card is what this opens the drawer for, so focus is left to it.
    panel.open(document.getElementById('personalAssistantLauncher'), { focus: false });
  }
  // The card is under Needs you, which the conversation folded away.
  window.PersonalAssistantToday?.expand?.();
  const card = document.getElementById('assistantLedSetup');
  card?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  const milestones = projection.milestones || [];
  if (milestones.length && setup.presentation && typeof setup.presentation.open === 'function') {
    setup.presentation.open(milestones, { invoker: setup.els?.replay || null });
  }
  return true;
}

// resolvedRouteFor returns the page a resolved outcome should open — a tidy's
// first review batch or a set-up workspace — or '' when the offer is not
// resolved or the route is not a local path.
export function resolvedRouteFor(offer) {
  if (String(offer?.status || '') !== 'resolved') return '';
  const kind = offer?.outcome?.kind;
  if (kind !== 'tidy' && kind !== 'project' && kind !== 'home' && kind !== 'group') return '';
  const route = String(offer?.outcome?.route || '').trim();
  return route.startsWith('/') && !route.startsWith('//') ? route : '';
}

// tidyRouteFor is resolvedRouteFor for a tidy only.
export function tidyRouteFor(offer) {
  return offer?.outcome?.kind === 'tidy' ? resolvedRouteFor(offer) : '';
}

// startProjectOutcome runs a project yes (FR28, FR29): the Create Workspace
// modal opens pre-filled; only once it reports a created workspace is the yes
// recorded and the folder attached. Closing the modal without creating
// leaves the offer exactly where it was.
function startProjectOutcome(action) {
  const offer = state.offer;
  if (!offer?.id || state.busy) return;
  if (offer.needs_pick) {
    showOfferFailure({
      needs_pick: true,
      needs_pick_reason: offer.needs_pick_reason,
      error: 'Ori no longer has that folder open. Pick it again.'
    });
    render();
    return;
  }
  const manager = typeof window !== 'undefined' ? window.sessionManager : null;
  if (!manager?.showAddWorkspaceModal) {
    showError('The workspace creator is not available on this page.');
    render();
    return;
  }
  showError('');
  manager.showAddWorkspaceModal({
    ...folderProjectModalOptions(offer),
    onCreated: async ({ workspaceId } = {}) => {
      const id = String(workspaceId || '').trim();
      if (!id) return;
      state.busy = true;
      render();
      try {
        const decided = await postOffer(offer.id, 'decide', {
          decision: action.decision,
          choice: action.choice || ''
        });
        if (!decided.ok) {
          showOfferFailure(decided.payload);
          return;
        }
        const resolved = await postOffer(offer.id, 'resolve', { workspace_id: id });
        if (!resolved.ok) showOfferFailure(resolved.payload);
      } catch (_) {
        showError('The workspace was created, but the folder could not be attached. Try again.');
      } finally {
        state.busy = false;
        render();
      }
    }
  });
}

let resolvingProjectRun = '';
let pendingProjectRun = null;
// Called before workspace navigation as well as when a ready quest is
// reopened after a restart. The offer ID must still be the card on Home.
export async function resolveFolderProjectRun(runID, offerID) {
  if (state.offer?.id !== offerID) return;
  await onSetupProjectReady(runID);
}

async function onSetupProjectReady(runID) {
  const offer = state.offer;
  if (
    !offer?.id ||
    !offer.capability ||
    offer.portfolio ||
    offer.status !== 'awaiting_outcome' ||
    !runID ||
    resolvingProjectRun === runID
  )
    return;
  resolvingProjectRun = runID;
  pendingProjectRun = { offerID: offer.id, runID };
  try {
    const { ok } = await postOffer(offer.id, 'resolve', { run_id: runID });
    // A different or historical quest can be ready on the same page. The
    // server refuses it; leave this card resumable without claiming a match.
    if (ok) {
      pendingProjectRun = null;
      render();
    }
  } catch (_) {
    // A network interruption can be retried by reopening setup or re-picking.
  } finally {
    resolvingProjectRun = '';
  }
}

function onStatus(personalAssistant) {
  const available = folderActionAvailable(personalAssistant);
  const changed = available !== state.available;
  state.available = available;
  if (!available) {
    assistantExplore?.stop();
    state.handOver = false;
    state.chooserOpen = false;
    state.inThread = false;
    state.userAsked = false;
    render();
    return;
  }
  // Nothing opens by itself: the chooser is asked for with "Explore a folder",
  // and the read below decides whether the assistant speaks first or an offer
  // is still waiting.
  if (changed || !state.digest) void load();
  else render();
}

// The conversation keeps whichever of its two parts was used last nearest the
// composer: a request sent after the folder turn goes below it.
function keepLatestLast() {
  const els = elements();
  if (!els?.thread || !els.activity || els.root.hidden) return;
  if (els.thread.lastElementChild !== els.activity) els.thread.append(els.activity);
}

function init() {
  const els = elements();
  if (!els) return;
  const exploreHost = document.getElementById('assistantExploreFolder');
  if (exploreHost)
    assistantExplore = mountAssistantExplore(
      exploreHost,
      document.getElementById('assistantGuidedFolderChooser'),
      () => els.chips?.querySelector('button')?.focus(),
      () => {
        closeChooser();
        document
          .getElementById('personalAssistantPickedFolder')
          ?.scrollIntoView({ block: 'nearest' });
        document.getElementById('personalAssistantInput')?.focus({ preventScroll: true });
      }
    );
  document.addEventListener('personal-assistant:status', event => {
    onStatus(event.detail?.personalAssistant);
  });
  window.addEventListener('ori:setup-project-ready', event => {
    void onSetupProjectReady(String(event.detail?.run_id || ''));
  });
  document.addEventListener('personal-assistant:sent', keepLatestLast);
  // Home's agent directory learned faces: the followed Commander's balloon draws
  // its face again (it was drawn with the fallback until the record arrived).
  document.addEventListener(HOME_AGENT_FACES_EVENT, () => mapPresenter?.presenter.retick?.());
  document.addEventListener('personal-assistant:conversation-loading', () => {
    if (exploreHost && !exploreHost.hidden && window.PersonalAssistantConversation?.isLoading?.())
      closeChooser();
    render();
  });
  // The first look is followed only while the drawer is open. Opening it reads
  // the look once, which also resumes the poll when it is still running.
  document.getElementById('hqFolderGuideHide')?.addEventListener('click', () => {
    if (!folderGuide) return;
    folderGuide.tips = false;
    paintFolderGuide();
    const target =
      folderGuide.step === 'choose' &&
      (els.chips?.querySelector('button') || els.typedFolder?.querySelector('input'));
    (target || document.getElementById('personalAssistantAttachMenu'))?.focus();
  });
  document.addEventListener('personal-assistant:closed', () => {
    if (exploreHost && !exploreHost.hidden) closeChooser();
    endFolderGuide();
    state.guidedFolder = null;
    runSongs.navigationGeneration++;
    runSongs.opening = '';
    runSongs.message = '';
  });
  document.addEventListener('personal-assistant:opened', () => {
    renderHomeSongs();
    const look = currentFirstLook();
    if (look?.state === 'running') void refreshFirstLook(look.offer_id);
  });
  const panelState = window.PersonalAssistantPanel?._state;
  if (panelState?.personalAssistant) onStatus(panelState.personalAssistant);
  els.assistantName?.addEventListener('input', () => {
    state.assistantName = els.assistantName.value;
  });
  els.workspaceName?.addEventListener('input', () => {
    state.workspaceName = els.workspaceName.value;
  });
  els.monitoring?.addEventListener('change', () => {
    state.monitoring = { offerId: String(state.offer?.id || ''), checked: els.monitoring.checked };
    render();
  });
  // Esc leaves the Remove confirm as Keep does, without closing the drawer.
  els.offer?.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || state.confirm !== 'remove' || state.busy) return;
    event.preventDefault();
    event.stopPropagation();
    runAction({ removeKeep: true });
  });
  els.brief?.addEventListener('input', () => {
    state.brief = { offerId: String(state.offer?.id || ''), value: els.brief.value, typed: true };
    els.brief.setCustomValidity(globalThis.OriFolderSetupVisual.briefError(els.brief.value));
  });
  // Esc closes the folder chooser without closing the drawer, and gives focus
  // back to "+" (Add folder's menu) or the composer.
  els.chooser?.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !state.chooserOpen || state.busy) return;
    event.preventDefault();
    event.stopPropagation();
    closeChooser();
  });
  window.PersonalAssistantFolder = {
    open: openChooser,
    openChooser,
    openFromAttach: () => openChooser('', true),
    guideFromAttach,
    canChoose: () => state.available,
    reload: load,
    showHomeReview,
    current: () => state.offer,
    // The mission card's in-place action: start (or retry) the latest folder's
    // first look, and read where it stands.
    startFirstLook,
    firstLook: currentFirstLook,
    showConversationReview: (slot, offer) => {
      if (!slot?.isConnected || !offer?.conversation_id) return;
      if (state.offer?.id !== offer.id || state.reviewSlot !== slot) {
        state.reviewGeneration++;
        state.firstLookBusy = false;
        state.firstLookMessage = '';
        state.restoreBusy = false;
        state.restoreMessage = '';
        state.workspaceName = offer.subject?.name || '';
        state.editingName = false;
        // A newly restored canonical slot defaults compact; redraws of the
        // same mounted slot keep the disclosure's native user preference.
        const details = document.getElementById('personalAssistantFolderDetails');
        if (details) details.dataset.offer = '';
        slot.replaceChildren();
      }
      if (
        state.offer?.id !== offer.id ||
        (offer.plan?.digest && state.offer?.plan?.digest !== offer.plan.digest)
      )
        showError('');
      state.reviewSlot = slot;
      state.offer = offer;
      state.inThread = true;
      state.userAsked = false;
      state.chooserOpen = false;
      state.pinned = '';
      render();
    },
    contextProgress: context => {
      const mount = document.getElementById('personalAssistantContextProgress');
      const scene = elements()?.scene;
      if (!mount || !scene) return;
      if (scene.parentElement !== mount) mount.append(scene);
      state.contextProgress = { scanning: context.selecting, scanName: context.scanName };
      renderScene();
    },
    updateConversationReview: offer => {
      if (state.offer?.id !== offer?.id || !offer?.conversation_id) return;
      if (offer.plan?.digest && state.offer?.plan?.digest !== offer.plan.digest) showError('');
      state.offer = offer;
      render();
    },
    parkConversation: () => {
      if (!state.reviewSlot) return;
      state.reviewGeneration++;
      state.firstLookBusy = false;
      state.firstLookMessage = '';
      state.restoreBusy = false;
      state.restoreMessage = '';
      const els = elements();
      if (els?.offer && els.root) els.root.append(els.offer);
      state.reviewSlot = null;
      state.inThread = false;
      state.userAsked = false;
      state.pinned = '';
      render();
    },
    act,
    // The brief typed for an offer's hire, shared by every surface that asks
    // the hire's question (the drawer's card and the mission card): null while
    // it is the plan's own default.
    brief: offer => briefFor(offer),
    setBrief: (offerId, value) => {
      if (!offerId) return;
      state.brief = { offerId: String(offerId), value: String(value ?? ''), typed: true };
      const els = elements();
      if (els?.brief && document.activeElement !== els.brief && state.offer?.id === offerId)
        els.brief.value = state.brief.value;
    }
  };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
