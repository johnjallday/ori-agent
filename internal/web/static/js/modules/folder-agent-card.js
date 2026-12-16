// Hire an agent for <folder>: the one card every folder entry shows, the
// receipt after Start, and the folder agent's report with Set it up, Keep the
// folder as it is and, where it has a job, a look. The server holds the folder; nothing here
// sends a path. Words come from the server's view (facts line, stage line,
// tools); this module only lays them out.

import { filingStationOffer, hasStationContext, stationPile } from './filing-station-offer.js';
import {
  planWithoutAssistant,
  renderBaseSetupPlan,
  renderHomeChoice
} from './music-home-review.js';
import { documentsOrganizationOffer } from './documents-organization.js';

import { renderHireDraftEditor } from './folder-agent-hire-editor.js';
import { chatRefOf, publishFolderAgentChat } from './folder-agent-chat.js';
import {
  chatDestination,
  chatFollowUp,
  chatPlacementLine,
  chatSetupOf
} from './folder-agent-chat-flow.js';
import { fetchWorkspaceProtection, protectionFactView } from './workspace-protection.js';
import { iconHTML } from './home-tree-icons.js';

export const FOLDER_AGENT_ENDPOINT = '/api/personal-assistant/folder-agent';
// How many times the workspace page asks again for the report's message after
// the look ended (folder-agent-chat.js).
const CHAT_RETRIES = 4;
// The Hire section's model words (hire-asks-for-model). Without a default
// model Ori asks for one; with nothing to choose it says what still happens.
const HIRE_CHOOSE_MODEL = 'Choose a model';
const HIRE_ASK_MODEL_NOTE =
  "Ori has no default model yet. The one you choose here becomes Ori's default too. You can change it in Settings.";
const HIRE_NO_MODEL_NOTE =
  'No model is set up yet. Ori still lists the folder, but the agent cannot look at it itself until it has one.';
const SYSTEM_MODEL_SETTINGS = '/settings#system-model';
export const FOLDER_AGENT_LOOK_KIND = 'folder_agent_look';
export const FOLDER_AGENT_REPORT_KIND = 'folder_agent_report';

// The look's button has no fixed name: the server names it for its job
// (view.look_offer.label: "Try again", "Ask <Lead> to look", "Look in these 3
// folders"), and a report with no job for a look draws none
// (look-further-with-a-job). Its action key stays look_further.
const ACTION_LABELS = {
  start_next: 'Start this',
  set_up: 'Set it up',
  keep: 'Keep the folder as it is'
};

const ACTION_PATHS = {
  start_next: 'start-next',
  set_up: 'setup',
  keep: 'keep',
  look_further: 'look-further',
  // The goal offer's answers (Use this goal / Save after Edit, and Not now).
  use_goal: 'goal',
  dismiss_goal: 'goal',
  // The offer to learn the songs (Learn them, Not now), asked before the goal.
  learn_songs: 'songs',
  dismiss_songs: 'songs',
  // Try again on a reading that stopped (the owner already said yes).
  retry_songs: 'songs',
  // The premise's answers (Yes, show me the plan, and It's something else).
  premise_confirm: 'premise',
  premise_other: 'premise'
};

export function isFolderAgentKind(kind) {
  return kind === FOLDER_AGENT_LOOK_KIND || kind === FOLDER_AGENT_REPORT_KIND;
}

// folderAgentCardView is the card before Start, from the server's card.
export function folderAgentCardView(card) {
  if (!card || !card.choice_token) return null;
  return {
    token: String(card.choice_token),
    folder: String(card.folder_name || ''),
    title: String(card.title || `Hire an agent for ${card.folder_name || 'this folder'}`),
    purpose: String(card.purpose || ''),
    field: String(card.field || 'What should it do?'),
    brief: String(card.brief || ''),
    max: Number(card.brief_max) > 0 ? Number(card.brief_max) : 300,
    action: String(card.action || 'Hire & build'),
    actionExisting: String(card.action_existing || 'Assign & build'),
    note: String(card.note || ''),
    hire: folderAgentHireView(card.hire, card.folder_name),
    // A hand-off from a link agents could change: one line, ticked, that
    // gives the new workspace the same access (linked-folder-becomes-place
    // PRD 44). null when the first link was read only.
    write: card.write?.folder
      ? {
          folder: String(card.write.folder),
          line: String(card.write.line || `Let its agents change files in ${card.write.folder}`),
          off: String(
            card.write.off || `After this, no agent can change files in ${card.write.folder}.`
          ),
          checked: card.write.checked !== false
        }
      : null
  };
}

// folderAgentHireView is the card's Hire section: a new agent (name, model,
// mandate) or one of the owner's own agents. Nothing is hired until Start.
export function folderAgentHireView(hire, folderName = '') {
  const source = hire && typeof hire === 'object' ? hire : {};
  const models = (Array.isArray(source.models) ? source.models : [])
    .filter(m => m && m.model)
    .map(m => ({
      provider: String(m.provider || ''),
      model: String(m.model),
      label: String(m.label || m.model)
    }));
  const agents = (Array.isArray(source.agents) ? source.agents : [])
    .filter(a => a && a.name)
    .map(a => ({ name: String(a.name), model: String(a.model || ''), runs: String(a.runs || '') }));
  const existing = agents.some(a => a.name === source.existing) ? String(source.existing) : '';
  return {
    name: String(source.agent_name || `${folderName || 'Folder'} Manager`),
    nameMax: Number(source.name_max) > 0 ? Number(source.name_max) : 60,
    character: String(source.character || ''),
    mandate: String(source.mandate || ''),
    provider: String(source.model ? source.provider || '' : ''),
    model: String(source.model || ''),
    models,
    // Ori has no default model, so a new agent must be given one, and the
    // one chosen becomes the default (hire-asks-for-model). Never without
    // models: with nothing to choose, the hire goes ahead as before.
    askModel: source.ask_model === true && models.length > 0,
    agents,
    existing,
    mode: existing ? 'existing' : 'new'
  };
}

// folderAgentHireReady says whether Hire & build can be pressed: always, unless
// a new agent still needs the model Ori asks for.
export function folderAgentHireReady(hire) {
  if (!hire || hire.mode === 'existing' || !hire.askModel) return true;
  return Boolean(hire.model);
}

// folderAgentHireChoice is what Start sends for the Hire section.
export function folderAgentHireChoice(hire) {
  if (!hire) return undefined;
  if (hire.mode === 'existing' && hire.existing) return { existing: hire.existing };
  const choice = {
    name: String(hire.name || '').trim(),
    mandate: String(hire.mandate || '').trim(),
    character: String(hire.character || '')
  };
  if (hire.model) {
    choice.provider = hire.provider;
    choice.model = hire.model;
  }
  return choice;
}

export function folderAgentActionLabel(id) {
  return ACTION_LABELS[id] || '';
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];

/**
 * folderAgentLookedLine says when the look was, in the reader's own time:
 * "Looked today at 14:05", "Looked on 6 December", with the year when it is
 * not this year. '' when the time is not known: never a guess. It says when
 * the look was and nothing more; it does not claim the counts are current.
 */
export function folderAgentLookedLine(lookedAt, now = Date.now()) {
  const at = Number(lookedAt) || 0;
  if (at <= 0) return '';
  const when = new Date(at);
  const today = new Date(Number(now) || Date.now());
  if (
    when.getFullYear() === today.getFullYear() &&
    when.getMonth() === today.getMonth() &&
    when.getDate() === today.getDate()
  ) {
    const pad = n => String(n).padStart(2, '0');
    return `Looked today at ${pad(when.getHours())}:${pad(when.getMinutes())}`;
  }
  const year = when.getFullYear() === today.getFullYear() ? '' : ` ${when.getFullYear()}`;
  return `Looked on ${when.getDate()} ${MONTHS[when.getMonth()]}${year}`;
}

// lookedLineElement is the card's quiet line for the look's time, or null.
function lookedLineElement(doc, view, now) {
  const line = folderAgentLookedLine(view.lookedAt, now);
  return line ? el(doc, 'p', 'folder-agent-card__looked', line) : null;
}

// lookOfferOf is the server's look offer (view.look_offer), or null when the report
// offers none. Every word is the server's.
function lookOfferOf(look) {
  if (!look || typeof look !== 'object' || !look.case) return null;
  return {
    case: String(look.case),
    label: String(look.label || ''),
    line: String(look.line || ''),
    folders: Math.max(0, Number(look.folders) || 0)
  };
}

// folderRecordBase is where one report lives: the workspace's own, or a linked
// folder's under /links/<link> (link-folder-look).
function folderRecordBase(workspaceID, link = '') {
  if (!workspaceID) return '';
  const base = `${FOLDER_AGENT_ENDPOINT}/${encodeURIComponent(workspaceID)}`;
  return link ? `${base}/links/${encodeURIComponent(link)}` : base;
}

/**
 * The report's own address, from a card view ({workspaceID, link}) or the
 * server's view ({workspace_id, link}). A card is identified by both.
 */
export function folderAgentRecordPath(view) {
  return folderRecordBase(
    String(view?.workspaceID || view?.workspace_id || ''),
    String(view?.link || '')
  );
}

export function folderAgentActionPath(workspaceID, action, link = '') {
  const path = ACTION_PATHS[action];
  const base = folderRecordBase(workspaceID, link);
  if (!path || !base) return '';
  return `${base}/${path}`;
}

// folderAgentTileLine is what a workspace tile's status slot shows while the
// folder agent looks or sets up; empty otherwise.
export function folderAgentTileLine(view) {
  if (!view) return '';
  if (view.state === 'looking') return String(view.progress_line || 'Looking around…');
  if (view.state === 'setting_up') return 'Setting up…';
  // Reading the songs after "Learn them": the host's own line, "Learning <song>…
  // (2 of 7)". It goes when the reading ends; the card keeps the closing line.
  if (folderAgentReading(view) && view.learning.line) return String(view.learning.line);
  return '';
}

function toolView(candidate) {
  const label =
    candidate.source === 'search' && candidate.marketplace
      ? `Found by search · ${candidate.marketplace}`
      : '';
  return {
    id: String(candidate.id || ''),
    name: String(candidate.name || ''),
    detail: String(candidate.detail || ''),
    why: String(candidate.why || ''),
    label,
    required: Boolean(candidate.required),
    greyed: candidate.action === 'already_here'
  };
}

// folderAgentReportView lays out one folder agent view: the receipt while it
// looks, then the report. Required tools come first; "already here" tools are
// greyed and carry no action.
export function folderAgentReportView(view) {
  if (!view || !view.workspace_id) return null;
  const agent = String(view.agent_name || 'The agent');
  const folder = String(view.folder_name || 'this folder');
  const filingPile = stationPile(view.filing_pile);
  const out = {
    workspaceID: String(view.workspace_id),
    homeFirst: view.home_first === true,
    // A linked folder's report (link-folder-look); '' for the workspace's own.
    link: String(view.link || ''),
    ticketID: String(view.ticket_id || ''),
    workspace: String(view.workspace_name || folder),
    folder,
    route: String(view.route || ''),
    landing: landingOf(view.landing),
    agent,
    // The walk's narration (base names only, bounded by the server): the
    // folder it is in, how many it has opened, and whether the agent's own
    // turn has begun.
    look: {
      folder: String(view.progress?.folder || ''),
      opened: Math.max(0, Number(view.progress?.opened) || 0),
      turn: Boolean(view.progress?.turn)
    },
    state: String(view.state || ''),
    title: '',
    receipt: '',
    progress: '',
    facts: String(view.facts_line || ''),
    stage: String(view.stage_line || ''),
    projectHolders: view.project_holders || null,
    rootPolicy: String(view.root_policy || ''),
    documentsFirstLook: view.documents_first_look === true,
    asksWhere: view.asks_where === true,
    insideProjects: String(view.inside_projects || ''),
    organizationReview: view.organization_review === true,
    filingReviewHint: String(view.filing_review_hint || ''),
    stationOffer: view.station_offer === true,
    filingPile,
    stationHire: view.station_hire === true,
    policyNote: String(view.policy_note || ''),
    // The setup is done but filing was not allowed yet: one step left.
    filingPermissionRequired: Boolean(view.filing_permission_required),
    filingRecommendationDone: view.filing_recommendation_done === true,
    exploreFolder: Boolean(view.explore_folder),
    tools: [],
    toolsSentence: String(view.tools_sentence || ''),
    modelSentence: String(view.model_sentence || ''),
    nextFolders: Array.isArray(view.next_folders) ? view.next_folders.map(String) : [],
    // Folders no look opens: never among the ones a press would open.
    largeFolders: Array.isArray(view.large_folders) ? view.large_folders.map(String) : [],
    // The look the report offers: its case, the button's name ('' when the
    // question's folders and answer line, or "Tell <Lead> what it is", send
    // instead), and the job in one line for the drawer. null when none.
    lookOffer: lookOfferOf(view.look_offer),
    // A look can be sent from this card, by a button or a reply.
    lookSends: Array.isArray(view.actions) && view.actions.includes('look_further'),
    // When Ori last walked the folder for this report (ms; 0 when unknown).
    // The server sends none while it looks, for a failed look or a receipt.
    lookedAt: timeOf(view.looked_at),
    failure: String(view.failure || ''),
    // The ticket that keeps the group and Home steps from starting, said before
    // the press (linked-folder-becomes-place PRD 18).
    ticketOpen: String(view.ticket_open || ''),
    // Whose look a hand-off's report was carried over from (PRD 28).
    lookedIn: String(view.looked_in || ''),
    actions: [],
    plan: null,
    setup: null,
    nested: view.nested?.name ? `Inside ${view.nested.name}'s folder` : '',
    // The agent's words, as text (never markup), or the sentence in their place.
    whatItIs: String(view.what_it_is || ''),
    question: String(view.question || ''),
    askFolders: (Array.isArray(view.ask_folders) ? view.ask_folders : [])
      .filter(folder => folder?.name && folder?.ref)
      .map(folder => ({ name: String(folder.name), ref: String(folder.ref) })),
    leftOut: view.left_out && typeof view.left_out === 'object' ? { ...view.left_out } : {},
    // What the folder is, in the host's words, and the owner's answer
    // (confirm-and-visible-installs FR1–FR6); null when it is not asked.
    premise: premiseView(view.premise),
    nextTicket: view.next_ticket?.title
      ? { title: String(view.next_ticket.title), started: Boolean(view.next_ticket.started) }
      : null,
    // The agent's suggested goal, offered once the place exists and only
    // while the workspace has no goal and the owner has not answered
    // (folder-setup-ends-in-home FR17–FR19). Never on the report card.
    goalOffer: view.goal_offer?.goal
      ? {
          goal: String(view.goal_offer.goal),
          maxRunes: Number(view.goal_offer.max_runes) > 0 ? Number(view.goal_offer.max_runes) : 300,
          // "learned": written by the agent after it learned the songs.
          basis: String(view.goal_offer.basis || '')
        }
      : null,
    // The Commander's offer to learn the songs, made once after a setup that
    // put the folder in a Home, and before the goal (learn-the-songs FR1–FR5).
    // Every word is the host's; nothing is read until the owner says yes.
    songsOffer: view.songs_offer?.ask
      ? {
          count: Number(view.songs_offer.count) || 0,
          noun: String(view.songs_offer.noun || 'songs'),
          // The one application every readable song is from; empty for
          // a mixed folder or a format the host cannot name.
          format: String(view.songs_offer.format || ''),
          ask: String(view.songs_offer.ask),
          reads: String(view.songs_offer.reads || ''),
          notRead: String(view.songs_offer.not_read || ''),
          // The reviewed app plugin that is installed but cannot read these songs
          // yet: the card says to update it, and there is nothing to learn.
          update: String(view.songs_offer.update || '')
        }
      : null,
    // The reading of the songs once "Learn them" was said: the line to show
    // while it runs, and how it ended (FR14).
    learning: view.learning?.line
      ? {
          status: String(view.learning.status || ''),
          line: String(view.learning.line),
          done: Number(view.learning.done) || 0,
          total: Number(view.learning.total) || 0,
          notRead: String(view.learning.not_read || ''),
          // The agent's own words about what it learned, written after the
          // facts (FR17); empty when the host's line stands in (FR18), which
          // is then part of `line`.
          summary: String(view.learning.summary || ''),
          summaryBy: String(view.learning.summary_by || ''),
          // The app assistant reading the songs, and why a stopped reading
          // stopped with the one thing to do about it (assistant-reads-projects
          // FR33, FR35). The host's words; the card only draws them.
          reader: String(view.learning.reader || ''),
          reason: String(view.learning.reason || ''),
          action: String(view.learning.action || ''),
          // The reviewed app plugin that owns some of these songs and is
          // installed without a reader, once the reading ended: the card says
          // to update it rather than calling those songs unreadable (FR49).
          update: String(view.learning.update || '')
        }
      : null
  };
  // A refused confirmation redraws from a fresh server view, but its pending
  // picks still belong to this card. Keep the same by-name choice state.
  if (view.hireFaces instanceof Map) out.hireFaces = view.hireFaces;
  if (view.hireDrafts instanceof Map) out.hireDrafts = view.hireDrafts;
  // So does a rename tick left off: the plan redrawn under it was written for
  // the names as they are.
  if (view.becomeRename === false) out.becomeRename = false;
  if (out.state === 'status_unavailable') {
    out.title = 'Folder status unavailable';
    return out;
  }
  if (out.state === 'looking') {
    out.title = `${agent} is looking around ${folder}`;
    out.receipt = String(view.receipt || 'Looking around…');
    out.progress = String(view.progress_line || '');
    return out;
  }
  if (out.filingRecommendationDone) {
    out.title = 'Filing recommendation saved';
  } else if (out.state === 'failed') {
    out.title = `${agent} could not finish looking around ${folder}`;
  } else if (out.state === 'setting_up') {
    out.title = `Setting up ${out.workspace}`;
  } else if (out.state === 'set_up' && out.link && view.setup?.receipt?.place) {
    // A linked folder handed to a workspace of its own: its receipt is about
    // the folder, not the workspace it is linked to (PRD 24).
    out.title = `${folder} has a workspace of its own`;
  } else if (out.state === 'set_up') {
    out.title = out.asksWhere
      ? `${agent} looked around ${folder}`
      : view.filing_permission_required
        ? `${agent} is hired. One step left: allow filing.`
        : `${out.workspace} is set up`;
  } else if (view.looked_in) {
    // A hand-off's report, carried over from the first workspace's look: it
    // never says this lead looked (linked-folder-becomes-place PRD 28).
    out.title = String(view.looked_in);
  } else {
    out.title = `${agent} looked around ${folder}`;
  }
  const candidates = Array.isArray(view.candidates) ? view.candidates : [];
  out.existingMusicHome = candidates.some(
    c =>
      c.id === 'home:music_project_management' &&
      (c.home?.home_exists || c.action === 'already_here')
  );
  out.tools = [...candidates.filter(c => c.required), ...candidates.filter(c => !c.required)].map(
    toolView
  );
  out.actions = (Array.isArray(view.actions) ? view.actions : [])
    .map(id => ({
      id,
      label: id === 'look_further' ? out.lookOffer?.label || '' : ACTION_LABELS[id]
    }))
    .filter(action => action.label);
  if (view.plan) {
    out.plan = planView(view.plan);
    // Set it up waits for a plan that can run; the card says why it cannot.
    if (!out.plan.runnable && out.rootPolicy !== 'documents_inbox')
      out.actions = out.actions.filter(a => a.id !== 'set_up');
    // The button names installation without repeating the block's count.
    out.actions = out.actions.map(a =>
      a.id === 'set_up'
        ? { ...a, label: out.asksWhere ? 'Save to Memory' : folderAgentSetUpLabel(out.plan) }
        : a
    );
  }
  if (view.setup) {
    out.setup = {
      status: String(view.setup.status || ''),
      stopReason: String(view.setup.stop_reason || ''),
      startedAt: timeOf(view.setup.started_at),
      finishedAt: timeOf(view.setup.finished_at),
      lines: (view.setup.lines || []).map(line => lineView(line, 'waiting')),
      receipt: receiptView(view.setup.receipt)
    };
  }
  return out;
}

function premiseView(raw) {
  if (!raw?.state || !raw?.sentence) return null;
  return {
    state: String(raw.state),
    sentence: String(raw.sentence),
    // The names of a few of the owner's own songs, so they can check the
    // recognition, and how many more there are. Folder names from disk: only
    // ever drawn as text.
    names: Array.isArray(raw.names)
      ? raw.names.map(name => String(name ?? '').trim()).filter(Boolean)
      : [],
    namesMore: Math.max(0, Math.trunc(Number(raw.names_more) || 0)),
    // What the plan after the answer will make, in one sentence (absent when
    // the host cannot say it truthfully), and that the answer changes nothing.
    outcome: String(raw.outcome || '').trim(),
    nothingYet: String(raw.nothing_yet || '').trim(),
    confirm: String(raw.confirm || ''),
    other: String(raw.other || ''),
    withdrawn: Boolean(raw.withdrawn)
  };
}

// The names line under the question: "Album-1 · Album-2 · Album-3 · and 3 more".
// '' when the host sent no names.
export function folderAgentPremiseNamesLine(premise) {
  const names = Array.isArray(premise?.names) ? premise.names : [];
  if (!names.length) return '';
  const parts = names.slice();
  if (premise.namesMore > 0) parts.push(`and ${premise.namesMore} more`);
  return parts.join(' · ');
}

// The premise is asked: the card shows only it until the owner answers.
export function folderAgentPremiseAsked(view) {
  return view?.premise?.state === 'asked' && !view?.setup;
}

// A workspace route the receipt may link: the app's own workspace pages only.
function workspaceRoute(route) {
  const value = String(route || '');
  return value.startsWith('/workspaces/') && !value.includes('//') ? value : '';
}

function refView(ref) {
  return ref?.name ? { name: String(ref.name), route: workspaceRoute(ref.route) } : null;
}

// receiptView is what a run made, as the host reported it: plugins with
// versions, the Home, a group's members, the agents hired, the songs listed.
function receiptView(receipt) {
  if (!receipt || typeof receipt !== 'object') return null;
  const strings = list => (Array.isArray(list) ? list.map(String).filter(Boolean) : []);
  return {
    installed: strings(receipt.installed),
    // The workspace a linked folder became the own folder of (link-folder-look),
    // and what became of the link that looked: "read_only" or "writable"
    // (linked-folder-becomes-place PRD 23–25); '' for an earlier hand-off.
    place: refView(receipt.place),
    placeLink: ['read_only', 'writable'].includes(receipt.place_link) ? receipt.place_link : '',
    home: refView(receipt.home),
    homeCreated: Boolean(receipt.home_created),
    group: Boolean(receipt.group),
    members: (Array.isArray(receipt.members) ? receipt.members : []).map(refView).filter(Boolean),
    hired: strings(receipt.hired),
    listed: Math.max(0, Number(receipt.listed) || 0),
    listedNoun: String(receipt.listed_noun || ''),
    unreached: Math.max(0, Number(receipt.unreached) || 0),
    partialListing: Boolean(receipt.partial_listing)
  };
}

// folderAgentReceiptRows are the receipt's rows (PRD FR10), each left out when
// empty: what was installed, created, hired, listed and where the folder now
// sits, each with the one link where the owner can check it.
export function folderAgentReceiptRows(view) {
  const receipt = view?.setup?.receipt;
  if (!receipt) return [];
  const rows = [];
  const row = (label, words, link) => {
    if (words) rows.push({ label, words, link: link?.href ? link : null });
  };
  row('Installed', receipt.installed.join(' · '), { text: 'Plugins', href: '/plugins' });
  const created = [];
  if (receipt.home && receipt.homeCreated) created.push(receipt.home.name);
  if (receipt.group && receipt.members.length)
    created.push(
      `${receipt.members.length} ${plural(receipt.members.length, 'workspace', 'workspaces')} in ${view.workspace}`
    );
  row(
    'Created',
    created.join(' · '),
    receipt.home && receipt.homeCreated ? { text: 'Open', href: receipt.home.route } : null
  );
  row('Hired', receipt.hired.join(' · '), { text: 'Agents', href: '/agents' });
  if (receipt.listed || receipt.unreached || receipt.partialListing) {
    const noun = receipt.listedNoun || plural(receipt.listed, 'song', 'songs');
    const words = [`${receipt.listed} ${noun} on the shelf`];
    if (receipt.partialListing) words.push('Partial listing');
    if (receipt.unreached)
      words.push(
        `${receipt.unreached} ${plural(receipt.unreached, 'folder', 'folders')} not reached yet`
      );
    row('Listed', words.join(' · '));
  }
  if (receipt.place) {
    // A linked folder handed to a workspace of its own: the receipt says so,
    // and what the link that looked can do now (linked-folder-becomes-place
    // PRD 24, 25). An earlier hand-off's receipt left its link as it was and
    // says nothing about it (PRD 35).
    const link =
      receipt.placeLink === 'read_only'
        ? ' This link is now read only.'
        : receipt.placeLink === 'writable'
          ? ' This link is still writable.'
          : '';
    row(
      'Placed',
      `${view.folder} has a workspace of its own: ${receipt.place.name}.${link}`,
      receipt.place.route ? { text: `Open ${receipt.place.name}`, href: receipt.place.route } : null
    );
    return rows;
  }
  let placed = '';
  if (receipt.home) placed = `${view.workspace} inside your ${receipt.home.name}`;
  else if (receipt.group)
    placed = `${view.workspace} is now a group with ${receipt.members.length} ${plural(receipt.members.length, 'workspace', 'workspaces')}`;
  row('Placed', placed, view.route ? { text: `Open ${view.workspace}`, href: view.route } : null);
  return rows;
}

function agentEditorLink(doc, name) {
  const link = el(doc, 'a', 'folder-agent-card__agent-edit-link', 'Edit agent');
  link.href = `/agents/${encodeURIComponent(name)}`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', `Edit ${name} (opens in a new tab)`);
  link.setAttribute(
    'title',
    'Profile edits apply wherever this agent is used. Shared edits require confirmation.'
  );
  return link;
}

// renderReceipt draws the receipt rows as a list of label, words and link.
function renderReceipt(doc, rows, view, agentRecords) {
  const list = el(doc, 'dl', 'folder-agent-card__receipt-rows');
  rows.forEach(row => {
    const item = el(doc, 'div', 'folder-agent-card__receipt-row');
    item.dataset.kind = row.label.toLowerCase();
    const words = el(doc, 'dd', 'folder-agent-card__receipt-words');
    if (row.label === 'Hired' && view?.setup?.receipt?.hired?.length) {
      view.setup.receipt.hired.forEach(name => {
        const agent = el(doc, 'span', 'folder-agent-card__receipt-agent');
        agent.append(
          renderHiredFace(doc, name, '', agentRecords, true),
          el(doc, 'span', 'folder-agent-card__receipt-agent-name', name),
          agentEditorLink(doc, name)
        );
        words.append(agent);
      });
    } else words.append(el(doc, 'span', 'folder-agent-card__receipt-text', row.words));
    if (row.link) {
      const link = el(doc, 'a', 'folder-agent-card__receipt-link', row.link.text);
      link.href = row.link.href;
      words.append(link);
    }
    item.append(el(doc, 'dt', 'folder-agent-card__receipt-label', row.label), words);
    list.append(item);
  });
  return list;
}

// Pending creates can use their confirmed face. Finished/existing agents and
// receipts use only the current profile, never a historical suggestion.
function renderHiredFace(doc, name, character, agentRecords, actualOnly = false) {
  const win = cardWindow(doc);
  const face = el(doc, 'span', 'folder-agent-card__hired-face');
  face.dataset.agentName = name;
  face.setAttribute('aria-hidden', 'true');
  let records = null;
  let answered = false;
  const draw = () => {
    if (actualOnly && !answered) return;
    const record = records?.get?.(name);
    const input = record
      ? agentFace({ name }, record, win)
      : hireFace(name, win, actualOnly ? '' : character);
    const markup = faceMarkup(win, input, '', 28);
    if (markup) face.innerHTML = markup;
    else face.textContent = (name[0] || '?').toUpperCase();
  };
  draw();
  watchFaces(face, win, draw, doc);
  void Promise.resolve(agentRecords?.()).then(found => {
    if (face.isConnected === false) return;
    records = found;
    answered = true;
    draw();
  });
  return face;
}

// timeOf reads a server timestamp as epoch milliseconds; 0 when absent.
function timeOf(value) {
  const ms = Date.parse(String(value || ''));
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

// lineView is one plan or run line: what it does, and while a run is in
// progress, its state, the runner's words for it and when it started and
// finished (server times).
function lineView(line, defaultState = '') {
  return {
    kind: String(line.kind || ''),
    step: String(line.step || ''),
    name: String(line.name || ''),
    detail: String(line.detail || ''),
    // The host's mark: the outcome-line item this action belongs to, or ''
    // for a detail. The card never works it out from the words.
    outcome: String(line.outcome || ''),
    agentName: String(line.agent_name || ''),
    // The workspace a group's line makes or includes, for its tile.
    member: String(line.member || ''),
    state: String(line.state || defaultState),
    progress: String(line.progress || ''),
    startedAt: timeOf(line.started_at),
    finishedAt: timeOf(line.finished_at)
  };
}

// formatFolderAgentDuration words an action's time: "<1 s", "6 s", "1:05".
export function formatFolderAgentDuration(ms) {
  const value = Math.max(0, Number(ms) || 0);
  if (value < 1000) return '<1 s';
  const seconds = Math.floor(value / 1000);
  if (seconds < 60) return `${seconds} s`;
  return formatFolderAgentClock(value);
}

// formatFolderAgentClock words a run's time as m:ss.
export function formatFolderAgentClock(ms) {
  const seconds = Math.floor(Math.max(0, Number(ms) || 0) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// folderAgentLineTime is how long a line has taken: a working line against
// the client clock (now) from its server start, a finished one by the
// server's own start and finish. null for a line that has not started.
export function folderAgentLineTime(line, now = Date.now()) {
  if (!line?.startedAt) return null;
  if (line.state === 'working') return Math.max(0, now - line.startedAt);
  if ((line.state === 'done' || line.state === 'failed') && line.finishedAt)
    return Math.max(0, line.finishedAt - line.startedAt);
  return null;
}

// folderAgentNeedsView reads a Today item of a folder agent kind.
export function folderAgentNeedsView(item) {
  if (!item || !isFolderAgentKind(item.kind) || !item.folder_agent) return null;
  return folderAgentReportView(item.folder_agent);
}

const LINE_STATE_WORDS = {
  done: 'Done',
  working: 'Working',
  failed: 'Did not finish',
  waiting: ''
};

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null && text !== '') node.textContent = text;
  return node;
}

let hireSeq = 0;

function hireField(doc, caption, control) {
  const label = el(doc, 'label', 'folder-agent-card__who-field');
  label.append(el(doc, 'span', 'folder-agent-card__label', caption), control);
  return label;
}

// The agent a hire creates is an orchestrator with the default generated
// appearance (internal/sessionhttp/folder_agent_create.go, folderAgentConfig).
// The Agents page draws it from the inputs below, so the card draws the same
// face (visual-hire G3, FR4). A name-only call would draw another face: the
// generated face is seeded from the name and the source, and the role adds the
// ring and emblem.
const HIRED_AGENT_ROLE = 'orchestrator';
const HIRED_AGENT_SOURCE = 'user';
const NEUTRAL_FACE = { name: '' };
const FACE_SIZE = 48;

// hiredName is the name the server saves: a run of whitespace is one space
// (resolveHire).
function hiredName(value) {
  return String(value || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

// hireFace is the renderer's input for the name typed. It is the neutral face
// while there is no name, and while the role catalog that shapes the ring has
// not arrived: never a wrong face (FR3, FR4).
function hireFace(name, win, characterId = '') {
  const who = hiredName(name);
  const roles = win?.RoleCatalog;
  if (!who || !roles?.isLoaded?.()) return NEUTRAL_FACE;
  const role = roles.entry?.(HIRED_AGENT_ROLE) || null;
  const character = characterId ? win.CharacterCatalog?.get?.(characterId) : null;
  return {
    name: who,
    source: HIRED_AGENT_SOURCE,
    role: HIRED_AGENT_ROLE,
    roleAccent: role?.accent_color || '',
    roleEmblem: role?.emblem || '',
    appearance: character
      ? { mode: 'character', generated: {}, character: { catalog_id: characterId } }
      : { mode: 'generated', generated: {} },
    ...(character ? { character } : {})
  };
}

// faceMarkup draws one face through the shared renderer, or returns '' when the
// page does not have it.
function faceMarkup(win, input, className, size = FACE_SIZE) {
  if (typeof win?.AgentAvatar?.markup !== 'function') return '';
  return win.AgentAvatar.markup(input, { size, className });
}

const AGENT_FACE_SIZE = 40;

// agentFace is the renderer's input for one of the owner's agents. Before the
// agents list answers it is the name's generated face (FR9). Once it has, it is
// built like agents-roster.js avatarInput: the canonical appearance exactly as
// returned (the renderer picks the active source; nothing here infers it), the
// source and role, the role's ring and emblem, and the character once the
// catalog has it. Without the role catalog the ring is unknown, so the face
// stays the fallback rather than a wrong one.
export function agentFace(agent, record, win) {
  const roles = win?.RoleCatalog;
  if (!record || !roles?.isLoaded?.()) return { name: agent.name, source: 'user', appearance: {} };
  const role = String(record.role || '');
  const entry = role ? roles.entry?.(role) || null : null;
  const appearance =
    record.appearance && typeof record.appearance === 'object' ? record.appearance : {};
  const characterId = String(appearance.character?.catalog_id || '').trim();
  return {
    name: String(record.name || agent.name),
    source: String(record.source || 'user').toLowerCase() === 'cli' ? 'cli' : 'user',
    role,
    roleAccent: entry?.accent_color || '',
    roleEmblem: entry?.emblem || '',
    appearance,
    character: characterId ? win.CharacterCatalog?.get?.(characterId) || null : null
  };
}

const TILE_FACE_SIZE = 32;

// folderAgentTileFaces is the face each working folder agent wears on its tile
// on Home's map (visual-hire FR17): the agent drawn from its record in the agents
// list, exactly as the hire card and the Agents page draw it, so a hired agent
// and a reused one are both the face the person saw. Only an agent whose tile
// shows a line (it looks around or sets up) has one, so it goes with the look.
// Without the shared renderer nobody gets a face. `pending` names the agents whose
// record has been asked for and not yet answered: they get no face rather than the
// name's own, which is not theirs and would flash before their real one. Once the
// lookup ends (found or failed) they are no longer pending, and a name the list
// lacks falls back to its own face. Answers { workspaceID: markup }.
export function folderAgentTileFaces(views, records, win, pending = null) {
  const out = {};
  // The role's ring and emblem are part of the face: until the role catalog is
  // here there is no face rather than a wrong one.
  if (!win?.RoleCatalog?.isLoaded?.()) return out;
  (Array.isArray(views) ? views : []).forEach(view => {
    if (!view?.workspace_id || !view.agent_name || !folderAgentTileLine(view)) return;
    if (pending?.has?.(String(view.agent_name))) return;
    const agent = { name: String(view.agent_name) };
    const markup = faceMarkup(
      win,
      agentFace(agent, records?.get?.(agent.name), win),
      '',
      TILE_FACE_SIZE
    );
    if (markup) out[view.workspace_id] = markup;
  });
  return out;
}

// fetchAgentRecords asks for the owner's agents with their appearance, because
// the hire payload names only name and model. It answers a map by name, or null
// when the list cannot be read: the faces then stay the fallback.
export async function fetchAgentRecords(fetchImpl) {
  try {
    const response = await fetchImpl('/api/agents/dashboard/list');
    if (!response?.ok) return null;
    const data = await response.json();
    const items = Array.isArray(data) ? data : Array.isArray(data?.agents) ? data.agents : [];
    return new Map(items.filter(item => item?.name).map(item => [String(item.name), item]));
  } catch {
    return null;
  }
}

const ROLE_CATALOG_SRC = '/js/modules/role-catalog.js';
const roleCatalogLoads = new WeakMap();

// ensureRoleCatalog makes the role catalog available on a page that did not load
// it (only the Agents page does): the first time a face needs its ring and
// emblem the script is added, once per window, so no page that never draws one
// of these faces pays for the fetch it makes. Answers the catalog once it has
// loaded, or null when it cannot be had (no window, no head, a script that
// fails): the face then stays neutral rather than wrong.
export function ensureRoleCatalog(doc, win) {
  if (!win) return Promise.resolve(null);
  const ready = () =>
    Promise.resolve(win.RoleCatalog?.ready?.()).then(() => win.RoleCatalog || null);
  if (win.RoleCatalog) return ready();
  if (!roleCatalogLoads.has(win)) {
    roleCatalogLoads.set(
      win,
      new Promise(resolve => {
        const script = doc?.createElement?.('script');
        if (!script || typeof doc.head?.appendChild !== 'function') return resolve(null);
        script.src = ROLE_CATALOG_SRC;
        script.async = true;
        script.onload = () => resolve(null);
        script.onerror = () => resolve(null);
        doc.head.appendChild(script);
        return undefined;
      }).then(ready)
    );
  }
  return roleCatalogLoads.get(win);
}

// watchFaces redraws when a catalog that shapes a face arrives or changes. A
// character is only drawn once the catalog has it, and the role ring only once
// the role catalog is here (fetched now if the page has not got it). The card
// stops listening when it is no longer on the page.
function watchFaces(card, win, redraw, doc = null) {
  if (!win) return;
  let stop = null;
  const again = () => {
    if (card.isConnected === false) {
      stop?.();
      stop = null;
      return;
    }
    redraw();
  };
  const characters = win.CharacterCatalog;
  if (typeof characters?.onChange === 'function') stop = characters.onChange(again);
  characters?.load?.();
  void ensureRoleCatalog(doc, win).then(again);
}

// cardWindow is the window whose renderer and catalogs the card draws with.
function cardWindow(doc, win) {
  return win || doc?.defaultView || globalThis.window || null;
}

// renderHire draws the Hire section and keeps hire (the view's own object)
// in step with what the owner picks. The new agent is a face with its name
// beside it; clicking or typing there chooses a new agent. The owner's own
// agents are folded under a counted summary; choosing one dims
// the new agent. fetchImpl reads the agents' appearance (once per card).
// onSelect(mode) is told of every change of choice, the model included.
function renderHire(doc, hire, win, fetchImpl, onSelect, brief) {
  const group = `folder-agent-hire-${++hireSeq}`;
  const box = el(doc, 'fieldset', 'folder-agent-card__who');
  box.append(el(doc, 'legend', 'folder-agent-card__who-title', 'Hire'));

  const fresh = el(doc, 'div', 'folder-agent-card__who-new');
  fresh.dataset.folderAgentHire = 'new';
  const canPick = typeof win?.CharacterPicker?.open === 'function';
  const face = el(doc, canPick ? 'button' : 'span', 'folder-agent-card__who-face');
  if (canPick) {
    face.type = 'button';
    face.setAttribute('aria-label', 'Change face');
    face.addEventListener('click', event => {
      event?.stopPropagation?.();
      void chooseFace(face);
    });
    // Focusing the chooser must not silently replace an existing-agent choice
    // when the person then cancels the picker.
    face.addEventListener('focusin', event => event?.stopPropagation?.());
  } else face.setAttribute('aria-hidden', 'true');
  const main = el(doc, 'div', 'folder-agent-card__who-main');
  const name = doc.createElement('input');
  name.type = 'text';
  name.className = 'form-control form-control-sm folder-agent-card__who-name';
  name.maxLength = hire.nameMax;
  name.value = hire.name;
  name.autocomplete = 'off';
  name.placeholder = 'Name';
  name.setAttribute('aria-label', 'Name');
  const drawFace = () => {
    const markup = faceMarkup(
      win,
      hireFace(hire.name, win, hire.character),
      'folder-agent-card__who-avatar'
    );
    if (markup) face.innerHTML = markup;
    else face.textContent = (hiredName(hire.name)[0] || '?').toUpperCase();
  };
  name.addEventListener('input', () => {
    hire.name = String(name.value || '');
    select('new');
    drawFace();
  });
  main.append(name);
  let model = null;
  if (hire.models.length) {
    model = doc.createElement('select');
    // The model is a chip under the name. Its text is the model picked, and the
    // native list lies transparently over it, so pressing the chip opens the same
    // list with the keyboard and screen readers as before. A bare select would
    // size to its longest option and draw no caret.
    model.className = 'folder-agent-card__who-model';
    model.setAttribute('aria-label', 'Model');
    const chip = el(doc, 'span', 'folder-agent-card__who-chip');
    const chipText = el(doc, 'span', 'folder-agent-card__who-chip-text');
    chipText.setAttribute('aria-hidden', 'true');
    chip.append(chipText, model);
    // Native selects can retain :focus-visible after a pointer click (notably
    // following text input). Suppress only that pointer-origin ring; keyboard
    // interaction or leaving the chip restores the usual focus-visible rule.
    model.addEventListener('pointerdown', () => {
      chip.dataset.pointerFocus = 'true';
    });
    const keyboardFocus = () => {
      delete chip.dataset.pointerFocus;
    };
    model.addEventListener('keydown', keyboardFocus);
    model.addEventListener('blur', keyboardFocus);
    // With no default model Ori asks for one: the chip says so until a model
    // is chosen, and Hire & build waits for it (hire-asks-for-model).
    const unset = hire.askModel ? HIRE_CHOOSE_MODEL : NO_MODEL_YET;
    const chipLabel = () =>
      hire.models.find(item => item.provider === hire.provider && item.model === hire.model)
        ?.label || unset;
    const chipState = () => {
      if (!hire.askModel) return;
      chip.dataset.modelState = hire.model ? 'chosen' : 'ask';
    };
    // Without a system model nothing is preselected. Where Ori has no default
    // model at all, the first entry asks for one and cannot be sent.
    if (!hire.model) {
      const none = doc.createElement('option');
      none.value = '\u0000';
      none.textContent = unset;
      if (hire.askModel) none.disabled = true;
      model.append(none);
    }
    hire.models.forEach(option => {
      const item = doc.createElement('option');
      item.value = `${option.provider}\u0000${option.model}`;
      item.textContent = option.label;
      model.append(item);
    });
    model.value = `${hire.provider}\u0000${hire.model}`;
    model.addEventListener('change', () => {
      const [provider, picked] = String(model.value || '').split('\u0000');
      hire.provider = provider || '';
      hire.model = picked || '';
      chipText.textContent = chipLabel();
      chipState();
      select('new');
    });
    chipText.textContent = chipLabel();
    chipState();
    main.append(chip);
    if (hire.askModel) {
      const note = el(doc, 'p', 'folder-agent-card__who-note', HIRE_ASK_MODEL_NOTE);
      note.dataset.folderAgentHireModelNote = 'ask';
      main.append(note);
    }
  } else {
    // Nothing to choose: the hire goes ahead without a model. Ori still lists
    // the folder; only the agent's own look needs a model.
    const note = el(doc, 'p', 'folder-agent-card__who-note', HIRE_NO_MODEL_NOTE + ' ');
    note.dataset.folderAgentHireModelNote = 'none';
    const settings = el(doc, 'a', 'folder-agent-card__who-settings', 'Add one in Settings');
    settings.href = SYSTEM_MODEL_SETTINGS;
    note.append(settings, el(doc, 'span', '', '.'));
    main.append(note);
  }
  fresh.append(face, main);
  box.append(fresh);
  const mandate = doc.createElement('input');
  mandate.type = 'text';
  mandate.className = 'form-control form-control-sm folder-agent-card__who-role';
  mandate.maxLength = 300;
  mandate.value = hire.mandate;
  mandate.placeholder = 'Same as what it should do';
  mandate.autocomplete = 'off';
  mandate.addEventListener('input', () => {
    hire.mandate = String(mandate.value || '');
    select('new');
  });
  // Only a role that differs from the visible brief needs the extra row open.
  const customize = el(doc, 'details', 'folder-agent-card__who-customize');
  customize.open = Boolean(
    hire.mandate.trim() && hire.mandate.trim() !== String(brief || '').trim()
  );
  customize.append(el(doc, 'summary', 'folder-agent-card__who-customize-toggle', 'Customize'));
  if (canPick) {
    const changeFace = el(doc, 'button', 'folder-agent-card__who-change-face', 'Change face');
    changeFace.type = 'button';
    changeFace.addEventListener('click', () => {
      void chooseFace(changeFace);
    });
    customize.append(changeFace);
  }
  customize.append(hireField(doc, 'Role', mandate));
  box.append(customize);

  // The owner's own agents: one row of faces, each a visually hidden radio in a
  // label, so the arrow keys, the checked state and the announcement come from the
  // browser. Each choice is announced with the agent's name and model. The row
  // scrolls sideways and never wraps (FR8, FR11, FR13).
  const choices = [];
  let reuse = null;
  let heading = null;
  if (hire.agents.length) {
    reuse = el(doc, 'details', 'folder-agent-card__who-reuse');
    reuse.open = hire.mode === 'existing';
    heading = el(doc, 'summary', 'folder-agent-card__who-heading');
    heading.id = `${group}-heading`;
    const row = el(doc, 'div', 'folder-agent-card__who-agents');
    row.setAttribute('role', 'radiogroup');
    row.setAttribute('aria-labelledby', heading.id);
    hire.agents.forEach(agent => {
      const item = el(doc, 'label', 'folder-agent-card__who-agent');
      item.setAttribute('title', agent.name);
      const radio = doc.createElement('input');
      radio.type = 'radio';
      radio.name = group;
      radio.value = agent.name;
      radio.className = 'folder-agent-card__who-agent-radio';
      radio.setAttribute(
        'aria-label',
        [agent.name, agent.model, agent.runs ? `runs ${agent.runs}` : ''].filter(Boolean).join(', ')
      );
      const agentFaceBox = el(doc, 'span', 'folder-agent-card__who-agent-face');
      agentFaceBox.setAttribute('aria-hidden', 'true');
      item.append(
        radio,
        agentFaceBox,
        el(doc, 'span', 'folder-agent-card__who-agent-name', agent.name)
      );
      if (agent.runs)
        item.append(el(doc, 'span', 'folder-agent-card__who-agent-runs', `runs ${agent.runs}`));
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        select('existing', agent.name);
        item.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      });
      choices.push({ agent, item, radio, face: agentFaceBox });
      row.append(item);
    });
    reuse.append(heading, row);
    box.append(reuse);
  }

  // The owner's agents as the list answered them, by name; empty until it does.
  let records = new Map();
  const recordsReady = fetchImpl ? fetchAgentRecords(fetchImpl) : Promise.resolve(null);
  let picking = false;
  async function chooseFace(trigger) {
    if (!canPick || picking) return;
    picking = true;
    // Bootstrap's sheet traps document focus. The shared picker mounts beside
    // it, so let focus reach only that overlay without disabling the sheet's
    // trap or relying on Bootstrap's private fields. Restore normal handling
    // as soon as the picker resolves (including cancellation).
    const pickerFocus = event => {
      if (event.target?.closest?.('#charPickerHost')) event.stopImmediatePropagation();
    };
    try {
      const found = await recordsReady;
      if (found) records = found;
      if (box.isConnected === false) return;
      const taken = [...records.values()]
        .filter(record => record.appearance?.mode === 'character')
        .map(record => record.appearance.character?.catalog_id)
        .filter(Boolean);
      doc.addEventListener?.('focusin', pickerFocus, true);
      const answer = await win.CharacterPicker.open({
        selectedId: hire.character,
        taken,
        role: HIRED_AGENT_ROLE,
        trigger,
        showSkip: true
      });
      if (box.isConnected === false) return;
      if (answer?.action === 'choose' || answer?.action === 'skip') {
        hire.character = answer.action === 'choose' ? String(answer.catalogId || '') : '';
        select('new');
        drawFace();
      }
    } finally {
      doc.removeEventListener?.('focusin', pickerFocus, true);
      picking = false;
    }
  }
  const drawAgentFaces = () => {
    choices.forEach(({ agent, face: agentFaceBox }) => {
      const markup = faceMarkup(
        win,
        agentFace(agent, records.get(agent.name), win),
        'folder-agent-card__who-avatar folder-agent-card__who-avatar--agent',
        AGENT_FACE_SIZE
      );
      if (markup) agentFaceBox.innerHTML = markup;
      else agentFaceBox.textContent = (agent.name[0] || '?').toUpperCase();
    });
  };
  const drawFaces = () => {
    drawFace();
    drawAgentFaces();
  };

  // Exactly one is chosen: the new agent or one of the owner's. The new agent's
  // row is dimmed, not disabled, while one of theirs is chosen; clicking, focusing
  // or typing in it chooses a new agent again (FR10). The chosen agent is scrolled
  // into view.
  function select(mode, picked) {
    if (picked) hire.existing = picked;
    const chosen =
      mode === 'existing' ? choices.find(choice => choice.agent.name === hire.existing) : null;
    hire.mode = chosen ? 'existing' : 'new';
    onSelect?.(hire.mode);
    if (heading)
      heading.textContent = chosen
        ? `Using ${chosen.agent.name}`
        : `Use one of your agents (${hire.agents.length})`;
    fresh.dataset.selected = String(!chosen);
    // Role belongs to the new agent, so it dims with it.
    customize.dataset.selected = String(!chosen);
    choices.forEach(choice => {
      const on = choice === chosen;
      choice.radio.checked = on;
      choice.item.dataset.selected = String(on);
    });
    return chosen;
  }
  const chooseNew = () => select('new');
  fresh.addEventListener('click', chooseNew);
  fresh.addEventListener('focusin', chooseNew);
  const preselected = select(hire.mode);
  drawFaces();
  watchFaces(box, win, drawFaces, doc);
  // A saved manager of the same name is already chosen when the card opens
  // (FR12): bring it into view once the card is on the page.
  if (preselected && win?.requestAnimationFrame) {
    win.requestAnimationFrame(() =>
      preselected.item.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    );
  }
  if (fetchImpl) {
    void recordsReady.then(found => {
      if (!found || box.isConnected === false) return;
      records = found;
      drawAgentFaces();
    });
  }
  return box;
}

// renderFolderAgentCard draws the card before Start. onStart(brief, button,
// hire) posts Hire & build; the caller swaps in the receipt. win is the window
// whose avatar renderer and catalogs draw the hire section's faces (the page's
// own by default); fetchImpl reads the owner's agents' appearance (the page's
// own fetch by default, none without a window).
export function renderFolderAgentCard(
  view,
  doc = document,
  { onStart, error = '', win = null, fetchImpl = null } = {}
) {
  const card = el(doc, 'article', 'folder-agent-card');
  card.dataset.folderAgentCard = 'choose';
  const title = el(doc, 'h3', 'folder-agent-card__title', view.title);
  const label = el(doc, 'label', 'folder-agent-card__field');
  const caption = el(doc, 'span', 'folder-agent-card__label', view.field);
  const input = doc.createElement('textarea');
  input.className = 'folder-agent-card__brief';
  input.rows = 2;
  input.maxLength = view.max;
  input.value = view.brief;
  input.setAttribute('aria-label', view.field);
  label.append(caption, input);
  const hireWindow = cardWindow(doc, win);
  const start = el(doc, 'button', 'btn btn-primary folder-agent-card__start', view.action);
  // Hire & build stays off while a new agent still needs the model Ori asks
  // for (hire-asks-for-model); renderHire reports every change of choice.
  const syncStart = mode => {
    start.textContent = mode === 'existing' ? view.actionExisting : view.action;
    start.disabled = !folderAgentHireReady(view.hire);
  };
  const hire = view.hire
    ? renderHire(
        doc,
        view.hire,
        hireWindow,
        fetchImpl || hireWindow?.fetch?.bind(hireWindow),
        syncStart,
        view.brief
      )
    : null;
  const note = el(doc, 'p', 'folder-agent-card__note', view.note);
  const actions = el(doc, 'div', 'folder-agent-card__actions');
  start.type = 'button';
  start.dataset.folderAgentAction = 'start';
  start.addEventListener('click', () => {
    if (!folderAgentHireReady(view.hire)) return;
    const choice = folderAgentHireChoice(view.hire) || {};
    if (view.write) choice.write = view.write.checked;
    onStart?.(String(input.value || ''), start, choice);
  });
  actions.append(start);
  card.append(title);
  if (view.purpose) card.append(el(doc, 'p', 'folder-agent-card__purpose', view.purpose));
  card.append(label);
  if (hire) card.append(hire);
  if (view.write) {
    // Ticked: the new workspace's agents can change files there, as the first
    // link's could. Unticked, the card says nobody can afterwards.
    const write = el(doc, 'label', 'folder-agent-card__write');
    const box = doc.createElement('input');
    box.type = 'checkbox';
    box.checked = view.write.checked;
    box.dataset.handoffWrite = 'true';
    const off = el(doc, 'p', 'folder-agent-card__note', view.write.off);
    off.hidden = view.write.checked;
    box.addEventListener('change', () => {
      view.write.checked = box.checked;
      off.hidden = box.checked;
    });
    write.append(box, el(doc, 'span', '', ` ${view.write.line}`));
    card.append(write, off);
  }
  card.append(note, actions);
  if (error) {
    const alert = el(doc, 'p', 'folder-agent-card__error', error);
    alert.setAttribute('role', 'alert');
    card.append(alert);
  }
  return card;
}

// The assurance line ("Nothing is moved, copied or read") is a note under
// the steps, not a step of its own.
const NOTE_LINE_KIND = 'folder';

function plural(n, one, many) {
  return n === 1 ? one : many;
}

// runHeadline says where a run that is not in progress stands, above the
// steps (renderPlan words the running headline itself).
function runHeadline(phase, done, failedAt, count) {
  const steps = `${count} ${plural(count, 'step', 'steps')}`;
  switch (phase) {
    case 'done':
      return `All done · ${steps}`;
    case 'stopped':
      return failedAt >= 0
        ? `Stopped at step ${failedAt + 1} of ${count}`
        : `Stopped · ${done} of ${count} done`;
    default:
      return `Plan · ${steps}`;
  }
}

// groupActions turns the plan's lines into rows: one per step the lines came
// from, in order of appearance, with the lines as its actions; a line with no
// step stands as its own row; the assurance line is a note.
function groupActions(lines, steps) {
  const byHandle = new Map(steps.map(step => [step.handle, step]));
  const rows = [];
  const index = new Map();
  const notes = [];
  lines.forEach(line => {
    if (line.kind === NOTE_LINE_KIND) {
      notes.push(line);
      return;
    }
    const key = line.step || `line:${rows.length}`;
    let row = index.get(key);
    if (!row) {
      const step = line.step ? byHandle.get(line.step) : null;
      row = {
        handle: line.step || '',
        title: step?.title || line.name,
        label: step?.label || '',
        excludes: step?.excludes || '',
        detail: line.step ? '' : line.detail,
        state: line.step ? '' : line.state || 'waiting',
        // A line with no step is its own row and its own action.
        line: line.step ? null : line,
        actions: []
      };
      index.set(key, row);
      rows.push(row);
    }
    if (line.step) row.actions.push(line);
  });
  return { rows, notes };
}

// rowState is a step's state from its actions: failed if one failed, done
// when all are, working once any has started.
function rowState(row) {
  if (!row.actions.length) return row.state || 'waiting';
  const states = row.actions.map(action => action.state || 'waiting');
  if (states.includes('failed')) return 'failed';
  if (states.every(state => state === 'done')) return 'done';
  if (states.some(state => state === 'working' || state === 'done')) return 'working';
  return 'waiting';
}

// rowUnits are a row's actions, or the row's own line when it has none: the
// units the progress bar and the running headline count.
function rowUnits(row) {
  if (row.actions.length) return row.actions;
  return row.line ? [row.line] : [];
}

// runStepOf is where a run stands: the step in hand (1-based) of all steps,
// and the working action's live words (its name until it has some).
function runStepOf(rows) {
  const units = rows.flatMap(rowUnits);
  const at = rows.findIndex(row => rowState(row) !== 'done');
  const working = units.find(unit => unit.state === 'working');
  const waiting = at >= 0 ? rowUnits(rows[at]).find(unit => unit.state !== 'done') : null;
  const current = working || waiting;
  return {
    step: at >= 0 ? at + 1 : rows.length,
    count: rows.length,
    words: current ? current.progress || current.name : ''
  };
}

// folderAgentRunStep is runStepOf for a report view's setup run, for the
// Commander's line on the map; null when no run is recorded.
export function folderAgentRunStep(view) {
  if (!view?.setup) return null;
  return runStepOf(groupActions(view.setup.lines || [], view.plan?.steps || []).rows);
}

// actionTime is the " · 6 s" part of a started action; a working one carries
// its server start so the clock can tick between polls.
function actionTime(doc, line, now) {
  const ms = folderAgentLineTime(line, now);
  if (ms === null) return null;
  const time = el(doc, 'span', 'folder-agent-card__action-time', formatFolderAgentDuration(ms));
  if (line.state === 'working') time.dataset.startedAt = String(line.startedAt);
  return time;
}

// renderAction draws one action: a spinner while it works, its name (or,
// once done, the runner's receipt words), the live words after the name, and
// the time last.
function renderAction(doc, action, now, faceForAction = null) {
  const state = action.state || 'waiting';
  const act = el(doc, 'span', 'folder-agent-card__action');
  act.dataset.state = state;
  if (action.detail) act.setAttribute('title', action.detail);
  const face = faceForAction?.(action);
  if (face) act.append(face);
  if (state === 'working') {
    const spinner = el(doc, 'span', 'folder-agent-card__spinner');
    spinner.setAttribute('aria-hidden', 'true');
    act.append(spinner);
  }
  const receipt = state === 'done' && action.progress;
  act.append(
    el(
      doc,
      'span',
      'folder-agent-card__action-name',
      receipt
        ? action.progress === 'Already in your Base' && action.agentName
          ? `${action.agentName} · ${action.progress}`
          : action.progress
        : action.name
    )
  );
  if (
    state === 'done' &&
    action.progress &&
    action.agentName &&
    ['hire', 'assistant'].includes(action.kind)
  )
    act.append(agentEditorLink(doc, action.agentName));
  if (!receipt && action.progress && (state === 'working' || state === 'failed'))
    act.append(el(doc, 'span', 'folder-agent-card__action-progress', action.progress));
  const time = actionTime(doc, action, now);
  if (time) act.append(time);
  return act;
}

// tickFolderAgentClocks moves every working action's time and the running
// headline's clock to now, between polls.
export function tickFolderAgentClocks(root, now = Date.now()) {
  const nodes = selector => Array.from(root?.querySelectorAll?.(selector) || []);
  nodes('.folder-agent-card__action-time').forEach(node => {
    const started = Number(node.dataset?.startedAt);
    if (started) node.textContent = formatFolderAgentDuration(now - started);
  });
  nodes('.folder-agent-card__run-clock').forEach(node => {
    const started = Number(node.dataset?.startedAt);
    if (started) node.textContent = formatFolderAgentClock(now - started);
  });
}

// startRunClock ticks a running section every second while it is on the
// page; each poll draws a fresh card, so the old one's clock stops at its
// next tick. A stub DOM (no isConnected) starts no clock.
function startRunClock(section) {
  if (typeof section.isConnected !== 'boolean' || typeof setInterval !== 'function') return;
  const timer = setInterval(() => {
    if (section.isConnected) tickFolderAgentClocks(section);
    else clearInterval(timer);
  }, 1000);
  timer?.unref?.();
}

// outcomeItems are a step's outcome-line items: the distinct outcomes the host
// put on its actions, in order. Empty when the host marked none (an action
// list with no outcome stays as it always was).
function outcomeItems(actions) {
  const items = [];
  actions.forEach(action => {
    if (action.outcome && !items.includes(action.outcome)) items.push(action.outcome);
  });
  return items;
}

// restatesTitle is a line that only says its step's title over again, as the
// words of a step's one action do ("Connects the tools to X" under "Connect
// the tools to X"): the same words but for the verb's ending.
function restatesTitle(title, line) {
  const words = value =>
    String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[.…]+$/, '')
      .split(/\s+/);
  const [said, again] = [words(title), words(line)];
  if (!said[0] || said.length !== again.length) return false;
  return said.every((word, k) => word === again[k] || (k === 0 && `${word}s` === again[k]));
}

// glyph is one of the shared tree icons, drawn beside its words, never alone.
function glyph(doc, name, size = 14) {
  const span = el(doc, 'span', 'folder-agent-card__glyph');
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = iconHTML(name, { size, className: 'folder-agent-card__icon' });
  return span;
}

// MAX_PLACE_DOTS bounds the dots a place's picture draws for its projects.
const MAX_PLACE_DOTS = 12;
// PLACE_FACE_SIZE is an agent's face on a Base set-up's picture.
const PLACE_FACE_SIZE = 32;

// renderPlacePicture draws what happens to this workspace when a linked folder
// of many projects gets a place (linked-folder-becomes-place PRD 31), in place
// of the reason line's words. Both tiles are a workspace, never the folder on
// its own, so the picture reads the way the change does: the workspace as it
// is now, holding the folder as a link with its projects hollow (no workspaces
// of their own), an arrow, and what there is after. Becoming: the same
// workspace under the name the rename tick gives it, with its lead and the
// folder as its own, the projects filled (each can get a workspace). A
// hand-off: a new workspace named after the folder. The after tile follows
// the rename tick through setRenamed, without a redraw. The host's sentence
// stays for screen readers.
//
// A Base set-up (base-setup-one-press, picture.base) is the same picture with
// the server's two sides: the workspace now with its agents and the linked
// folder, and the Base after with its team and the folder as its song list.
// Each agent is a face from the shared renderer, drawn from its saved role and
// appearance as the Base's Map draws it.
function renderPlacePicture(doc, picture, sentence, become, renamed, win = null) {
  const figure = el(doc, 'figure', 'folder-agent-card__place');
  figure.dataset.place = picture.base ? 'base' : picture.becomes ? 'become' : 'handoff';
  const dots = (lit, count = picture.count, noun = picture.noun) => {
    const row = el(doc, 'span', 'folder-agent-card__place-dots');
    row.setAttribute(
      'title',
      lit ? 'Each can get a workspace of its own' : 'No workspaces of their own'
    );
    for (let i = 0; i < Math.min(count, MAX_PLACE_DOTS); i++) {
      const dot = el(doc, 'span', 'folder-agent-card__place-dot' + (lit ? ' is-lit' : ''));
      // The filled dots arrive one after another (CSS).
      dot.setAttribute('style', `--i:${i}`);
      row.append(dot);
    }
    row.append(el(doc, 'span', 'folder-agent-card__place-count', `${count} ${noun}`));
    return row;
  };
  // One agent on a Base picture: its face, its name and what it does there.
  const person = agent => {
    const row = el(doc, 'span', 'folder-agent-card__place-person' + (agent.lead ? ' is-lead' : ''));
    const face = el(doc, 'span', 'folder-agent-card__place-face');
    const record = {
      name: agent.name,
      role: agent.agent_role || '',
      appearance: agent.appearance || { mode: 'generated', generated: {} }
    };
    const markup = faceMarkup(
      win,
      agentFace({ name: agent.name }, record, win),
      'folder-agent-card__place-avatar',
      PLACE_FACE_SIZE
    );
    if (markup) face.innerHTML = markup;
    else face.textContent = (String(agent.name || '?')[0] || '?').toUpperCase();
    const words = el(doc, 'span', 'folder-agent-card__place-person-words');
    words.append(el(doc, 'b', '', agent.name));
    if (agent.role) words.append(el(doc, 'small', '', agent.role));
    // A long name is cut in the tile; the whole of it reads on hover.
    row.title = [agent.name, agent.role].filter(Boolean).join(' · ');
    row.append(face, words);
    return row;
  };
  // An icon and a name on one line; the name is returned so the rename tick
  // can change it.
  const named = (icon, className, name) => {
    const head = el(doc, 'span', className);
    const words = el(doc, 'span', '', name);
    head.append(glyph(doc, icon, 15), words);
    return { head, words };
  };
  const folder = (lit, side) => {
    const box = el(doc, 'span', 'folder-agent-card__place-folder' + (lit ? ' is-own' : ''));
    const label = side?.folder?.detail || (lit ? 'Its own folder' : 'Linked folder');
    const count = side ? Number(side.folder?.count) || 0 : picture.count;
    box.append(
      named(
        lit ? 'folder' : 'linked',
        'folder-agent-card__place-folder-name',
        side?.folder?.name || picture.folder
      ).head,
      el(doc, 'span', 'folder-agent-card__place-label', label)
    );
    if (count > 0) box.append(dots(lit, count, side ? side.folder.noun || 'songs' : picture.noun));
    return box;
  };
  const tile = (when, icon, name, lead, lit, side = null) => {
    const box = el(doc, 'span', 'folder-agent-card__place-tile' + (lit ? ' is-to' : ''));
    const title = named(icon, 'folder-agent-card__place-name', name);
    box.append(el(doc, 'span', 'folder-agent-card__place-when', when), title.head);
    let who = null;
    if (side) (side.agents || []).forEach(agent => box.append(person(agent)));
    else if (lead) {
      who = named('agent', 'folder-agent-card__place-lead', lead);
      box.append(who.head);
    }
    box.append(folder(lit, side));
    return { box, name: title.words, lead: who?.words || null };
  };
  const lead = picture.becomes ? become?.lead || become?.managerFrom || '' : '';
  const now = picture.base
    ? tile('Now · workspace', 'workspace', picture.workspace, '', false, picture.now)
    : tile('Now', 'workspace', picture.workspace, lead, false);
  const after = picture.base
    ? tile('After · Base', SHAPE_ICONS.home, picture.workspace, '', true, picture.after)
    : picture.becomes
      ? tile('After', 'workspace', picture.workspace, lead, true)
      : tile('New workspace', 'newWorkspace', picture.newName, '', true);
  const setRenamed = on => {
    if (!picture.becomes) return;
    const to = on && become?.renameTo ? become.renameTo : picture.workspace;
    after.name.textContent = to;
    if (after.lead)
      after.lead.textContent =
        on && become?.renameTo && become.managerTo && lead === become.managerFrom
          ? become.managerTo
          : lead;
    figure.dataset.renamed = to === picture.workspace ? 'false' : 'true';
  };
  setRenamed(renamed);
  const arrow = glyph(doc, 'arrowRight', 18);
  arrow.className += ' folder-agent-card__place-arrow';
  const tiles = el(doc, 'span', 'folder-agent-card__place-tiles');
  tiles.setAttribute('aria-hidden', 'true');
  tiles.append(now.box, arrow, after.box);
  figure.append(
    tiles,
    el(doc, 'figcaption', 'folder-agent-card__place-caption visually-hidden', sentence)
  );
  return { figure, setRenamed };
}

// placeChips is a chosen place step's outcome as short marks in place of its
// sentence (PRD 32, 39): who stays in charge, that nothing is touched, and
// what agents can do in the folder; or, for a workspace of its own, what
// comes next and what this workspace keeps. The picture already names the
// workspaces. null for every other step. untouchedSaid leaves out the mark
// that nothing is touched, where the plan's closing note says it for every
// step at once.
function placeChips(doc, handle, plan, leadName = '', untouchedSaid = false) {
  const picture = plan?.picture;
  let chips = null;
  if (handle === 'become' && plan?.become) {
    chips = [
      ['agent', `${leadName || plan.become.lead || 'The lead'} stays in charge`],
      ...(untouchedSaid ? [] : [['lock', 'Nothing moved, copied or read']]),
      plan.become.writable
        ? ['pencil', 'Agents can still change files']
        : ['eye', 'Agents can still only read it']
    ];
  } else if (handle === 'place') {
    chips = [['agent', 'You choose its manager next']];
    if (picture?.workspace) chips.push(['lock', `${picture.workspace} keeps a read-only link`]);
  }
  if (!chips) return null;
  const list = el(doc, 'ul', 'folder-agent-card__place-chips');
  chips.forEach(([icon, words]) => {
    const item = el(doc, 'li', 'folder-agent-card__place-chip');
    item.append(glyph(doc, icon), el(doc, 'span', '', words));
    list.append(item);
  });
  return list;
}

// PLACE_HANDOFFS are the plans that give a linked folder a place: one step,
// alone, whose main button is not a setup run.
const PLACE_HANDOFFS = new Set(['become', 'place']);

// renderPlacePanel is a linked folder's place as one picture instead of a
// one-row list: the step's title once, the workspace now and after, the
// rename tick (the after tile shows the names it gives), and the short marks.
// The step has no box: it is the plan, and the other ways wait under it.
function renderPlacePanel(doc, view, plan, step, selecting) {
  const panel = el(doc, 'div', 'folder-agent-card__place-panel');
  panel.dataset.step = step.handle;
  panel.append(el(doc, 'h4', 'folder-agent-card__place-title', step.title));
  if (plan.defaultReason)
    panel.append(el(doc, 'p', 'folder-agent-card__degraded', plan.defaultReason));
  const become = step.handle === 'become' ? plan.become : null;
  // Without the host's picture the reason stays a line of words.
  const picture = plan.picture
    ? renderPlacePicture(doc, plan.picture, plan.placeReason, become, view.becomeRename !== false)
    : null;
  if (picture) panel.append(picture.figure);
  else if (plan.placeReason)
    panel.append(el(doc, 'p', 'folder-agent-card__degraded', plan.placeReason));
  const tick = renameTick(doc, view, become, selecting, checked => picture?.setRenamed(checked));
  if (tick) panel.append(tick);
  const chips = placeChips(doc, step.handle, plan);
  if (chips) panel.append(chips);
  return panel;
}

// renameTick is the one tick under a become step, while the names differ,
// ticked by default (linked-folder-becomes-place PRD 8). The names are the
// host's; the press sends only whether to rename. The choice outlives the
// card's redraws. full names the workspace and its manager in the words too,
// where no picture beside the tick shows them. null when nothing is renamed.
function renameTick(doc, view, become, selecting, onChange, full = false) {
  if (!become?.renameTo) return null;
  const manager = Boolean(become.managerFrom && become.managerTo);
  const label = el(doc, 'label', 'folder-agent-card__become-rename');
  const box = doc.createElement('input');
  box.type = 'checkbox';
  box.checked = view.becomeRename !== false;
  box.disabled = !selecting;
  box.dataset.becomeRename = 'true';
  box.addEventListener('change', () => {
    view.becomeRename = box.checked;
    return onChange?.(box.checked);
  });
  box.setAttribute(
    'aria-label',
    manager
      ? `Rename it ${become.renameTo}, and ${become.managerFrom} to ${become.managerTo}`
      : `Rename it ${become.renameTo}`
  );
  const words = el(doc, 'span', 'folder-agent-card__rename-word');
  if (full) {
    words.append(
      el(doc, 'span', '', 'Rename this workspace '),
      el(doc, 'strong', '', become.renameTo)
    );
    if (manager)
      words.append(
        el(doc, 'span', '', ' and its manager '),
        el(doc, 'strong', '', become.managerTo)
      );
  } else words.append(el(doc, 'span', '', 'Rename it '), el(doc, 'strong', '', become.renameTo));
  label.append(box, words);
  return label;
}

// renderCombined is a linked folder's become step and the plan that follows it
// as one plan under one button: what is being set up and why it takes the
// folder becoming the work folder, then the steps in the order one press runs
// them. The become step is the first row, always in: the steps after it need
// the folder to be the workspace's own. The rows after it are the plan the
// host worked out for the workspace once it is, drawn by renderPlan as it
// draws that plan on the workspace's own report: the two shapes as a choice,
// the installs, the hires, the picture of what is built.
function renderCombined(doc, view, plan, step, options) {
  const { selecting, onRename } = options;
  const become = plan.become;
  const renamed = Boolean(become?.renameTo) && view.becomeRename !== false;
  const lead = become?.lead || view.agent;
  const leadAfter =
    renamed && become.managerTo && lead === become.managerFrom ? become.managerTo : lead;
  const picture = plan.picture;
  const nodes = [
    el(
      doc,
      'h4',
      'folder-agent-card__place-title',
      // No possessive: a folder named "Night Songs" would read "Songs's".
      picture ? `Set up the ${picture.count} ${picture.noun} in ${picture.folder}` : step.title
    )
  ];
  // Why the folder becomes the work folder first, in sight: it is what the
  // rest of the plan stands on.
  if (plan.placeReason) nodes.push(el(doc, 'p', 'folder-agent-card__place-why', plan.placeReason));
  const item = el(doc, 'li', 'folder-agent-card__line folder-agent-card__line--become');
  item.dataset.state = 'waiting';
  item.dataset.chosen = 'true';
  item.dataset.step = step.handle;
  item.setAttribute('style', '--step:0');
  if (selecting) {
    // The other rows carry a box; this one's is ticked and locked.
    item.className += ' folder-agent-card__line--pick';
    const box = doc.createElement('input');
    box.type = 'checkbox';
    box.className = 'folder-agent-card__tool-pick';
    box.checked = true;
    box.disabled = true;
    box.setAttribute('aria-label', `Always first: ${step.title}`);
    item.append(box);
  }
  const mark = el(doc, 'span', 'folder-agent-card__line-mark', '1');
  mark.setAttribute('aria-hidden', 'true');
  const body = el(doc, 'span', 'folder-agent-card__line-body');
  body.append(el(doc, 'span', 'folder-agent-card__line-name', step.title));
  const tick = renameTick(doc, view, become, selecting, onRename, true);
  if (tick) body.append(tick);
  // The plan that follows ends on the note that nothing in the folder is moved,
  // copied or read: said once, there, for this step too.
  const noted = (plan.after.lines || []).some(line => line.kind === NOTE_LINE_KIND);
  const chips = placeChips(doc, step.handle, plan, leadAfter, noted);
  if (chips) body.append(chips);
  item.append(mark, body);
  // The plan after it names the workspace and its lead as the tick leaves them.
  const after = renderPlan(
    doc,
    {
      ...view,
      workspace: renamed ? become.renameTo : become?.workspace || view.workspace,
      agent: leadAfter,
      toolsSentence: ''
    },
    plan.after,
    plan.after.lines,
    'plan',
    { ...options, lead: item }
  );
  after.className += ' folder-agent-card__run--after';
  nodes.push(after);
  return nodes;
}

// The first time a workspace's plan shows a picture that builds (a group's
// members arriving one after another), and for a moment after, the picture
// plays; a redraw later (a tick, a swap back) shows it already built.
const BUILD_WINDOW_MS = 1500;
const firstBuilt = new Map();

function buildsNow(key, now = Date.now()) {
  if (!firstBuilt.has(key)) firstBuilt.set(key, now);
  return now - firstBuilt.get(key) < BUILD_WINDOW_MS;
}

// What each member's tile last showed and when a redraw first found its
// workspace made, so a tile lights up once: on that redraw, and on any other
// drawing of the same card within the moment after (a dialog and the page
// behind it draw one report each).
const memberStates = new Map();
const madeAt = new Map();
const MADE_WINDOW_MS = 1500;
// Tiles made between two looks light one after another, this far apart, and
// the last one starts within the span.
const MADE_STEP_MS = 110;
const MADE_SPAN_MS = 480;

const MEMBER_LINE_KINDS = new Set(['member', 'existing_member']);

// groupMembersOf are a step's lines that make or include a member the host
// named; none for any other step, or for a run saved before the host did.
function groupMembersOf(row) {
  return row.actions.filter(action => MEMBER_LINE_KINDS.has(action.kind) && action.member);
}

// renderGroupPicture draws the group a step builds: the workspace as a group
// with its lead, and one tile per member workspace under its own name. Before
// Set it up the tiles arrive one after another; during the run each follows
// its own line (waiting, working, made, did not finish), so the picture is
// the run's progress; after it the picture is what was built, each tile the
// way into its workspace. It is a list of names, read as one.
function renderGroupPicture(doc, view, row, phase, now = Date.now()) {
  const members = groupMembersOf(row);
  const figure = el(doc, 'span', 'folder-agent-card__group');
  figure.dataset.phase = phase;
  const key = `${view.workspaceID || ''}:${row.handle}`;
  if (phase === 'plan' && buildsNow(`${key}:${members.length}`, now)) figure.dataset.build = 'true';
  const promote = row.actions.find(action => action.kind === 'promote');
  const head = el(doc, 'span', 'folder-agent-card__group-head');
  head.dataset.state = phase === 'plan' ? 'planned' : promote?.state || 'waiting';
  const name = el(doc, 'span', 'folder-agent-card__group-name');
  name.append(glyph(doc, 'group', 15), el(doc, 'span', '', view.workspace || 'This workspace'));
  head.append(name, el(doc, 'span', 'folder-agent-card__group-label', 'Group'));
  if (view.agent) {
    const lead = el(doc, 'span', 'folder-agent-card__group-lead');
    lead.append(glyph(doc, 'agent', 13), el(doc, 'span', '', view.agent));
    head.append(lead);
  }
  const list = el(doc, 'span', 'folder-agent-card__group-members');
  list.setAttribute('role', 'list');
  // Once the run is over the tiles are the group's members as the host's
  // receipt names them, each the way into its workspace: a name that was taken
  // got another one when its workspace was made, and the receipt has it. A run
  // saved before the receipt named them keeps its lines' names, as words.
  const receipt = phase === 'done' ? view.setup?.receipt : null;
  const built = receipt?.group ? receipt.members : [];
  const shown = built.length
    ? built.map(ref => ({
        kind: 'member',
        state: 'done',
        member: ref.name,
        name: ref.name,
        route: ref.route
      }))
    : members;
  // A run quicker than the eye makes every workspace between two looks; the
  // tiles made since the last one still light up one after another.
  let lit = 0;
  shown.forEach((member, i) => {
    const state = phase === 'plan' ? 'planned' : member.state || 'waiting';
    const route = member.route || '';
    const tile = el(doc, route ? 'a' : 'span', 'folder-agent-card__group-member');
    if (route) tile.href = route;
    const item = route ? el(doc, 'span', 'folder-agent-card__group-seat') : tile;
    if (route) item.append(tile);
    item.setAttribute('role', 'listitem');
    tile.dataset.state = state;
    if (member.kind === 'existing_member') tile.dataset.existing = 'true';
    const seen = `${key}:${i}`;
    if (state === 'done' && memberStates.has(seen) && memberStates.get(seen) !== 'done')
      madeAt.set(seen, now);
    if (phase !== 'plan') memberStates.set(seen, state);
    const fresh = state === 'done' && now - (madeAt.get(seen) ?? -Infinity) < MADE_WINDOW_MS;
    if (fresh) tile.dataset.fresh = 'true';
    tile.setAttribute('style', fresh ? `--i:${i};--made:${lit++}` : `--i:${i}`);
    tile.setAttribute('title', member.kind === 'existing_member' ? member.detail : member.name);
    tile.append(
      glyph(doc, state === 'done' ? 'checkMark' : 'workspace', 13),
      el(doc, 'span', '', member.member)
    );
    // The tile's colour and mark carry its state for the eye; the words stay
    // for screen readers.
    const words =
      member.kind === 'existing_member' && phase === 'plan'
        ? 'already a workspace'
        : LINE_STATE_WORDS[state];
    if (words) tile.append(el(doc, 'span', 'visually-hidden', `, ${words}`));
    list.append(item);
  });
  // The whole row lights within the beat a watched run holds its finished
  // card before it opens the place (openFolderAgentPlace), however many.
  if (lit > 1)
    figure.setAttribute(
      'style',
      `--made-step:${Math.min(MADE_STEP_MS, Math.round(MADE_SPAN_MS / (lit - 1)))}ms`
    );
  figure.append(head, list);
  // What the picture leaves out, in the host's words: more projects than one
  // run makes, software set up when opened.
  row.actions
    .filter(action => action.kind === 'more_members' || action.kind === 'software_members')
    .forEach(action =>
      figure.append(el(doc, 'span', 'folder-agent-card__group-note', action.name))
    );
  return figure;
}

// renderShelfPicture draws what a chosen Home step makes, beside the group
// picture the other shape gets: the Home and, on its shelf, the folder with a
// mark per project it lists there. The Home's agents are in the hires block
// under the plan. It reads as one line of words.
function renderShelfPicture(doc, shelf) {
  const figure = el(doc, 'span', 'folder-agent-card__shelf');
  const head = el(doc, 'span', 'folder-agent-card__group-head');
  const name = el(doc, 'span', 'folder-agent-card__group-name');
  name.append(glyph(doc, SHAPE_ICONS.home, 15), el(doc, 'span', '', shelf.home));
  head.append(
    name,
    el(doc, 'span', 'folder-agent-card__group-label', shelf.isNew ? 'New Base' : 'Your Base')
  );
  const row = el(doc, 'span', 'folder-agent-card__shelf-row');
  const folder = el(doc, 'span', 'folder-agent-card__shelf-folder');
  folder.append(glyph(doc, 'folder', 14), el(doc, 'span', '', shelf.folder));
  const dots = el(doc, 'span', 'folder-agent-card__place-dots');
  for (let i = 0; i < Math.min(shelf.count, MAX_PLACE_DOTS); i++) {
    const dot = el(doc, 'span', 'folder-agent-card__place-dot is-lit');
    dot.setAttribute('style', `--i:${i}`);
    dot.setAttribute('aria-hidden', 'true');
    dots.append(dot);
  }
  dots.append(
    el(doc, 'span', 'folder-agent-card__place-count', `${shelf.count} ${shelf.noun} on its shelf`)
  );
  row.append(folder, dots);
  figure.append(head, row);
  return figure;
}

// SHAPE_KINDS are the steps that decide what the folder's workspace becomes:
// a group with a workspace per project, or a root on a Home's shelf. Where
// both are offered they exclude one another.
const SHAPE_ORDER = ['group', 'home'];
const SHAPE_KINDS = new Set(SHAPE_ORDER);
const SHAPE_ICONS = { group: 'group', home: 'homeShelf' };

// shapeChoiceOf is the pair the card draws as a choice: the chosen shape step
// and the shape steps offered instead of it. null when the plan offers one
// shape, or none.
function shapeChoiceOf(steps, alternatives) {
  const chosen = steps.find(step => step.chosen && SHAPE_KINDS.has(step.kind));
  if (!chosen) return null;
  const others = alternatives
    .map(alternative => ({
      alternative,
      step: steps.find(step => step.handle === alternative.step)
    }))
    .filter(entry => entry.step && SHAPE_KINDS.has(entry.step.kind));
  return others.length ? { chosen, others } : null;
}

// renderShapes draws the two shapes a folder of many projects can take side
// by side, the chosen one marked, so the other is seen without opening
// anything: each with its icon, its name and what it makes in a few words;
// the host's line on what it gives up is its description. Pressing the other
// takes the same path as "Use this instead": the re-plan puts it in place of
// the chosen one and every part of the card follows. With recommend, the shape
// in Ori's own plan carries "Recommended" whichever is chosen, so the owner
// who tries the other still sees which one Ori would take; an agent's plan
// says what it recommends in its own words above, so it gets no mark.
function renderShapes(doc, choice, steps, onTick, recommend = false) {
  const group = el(doc, 'div', 'folder-agent-card__shapes');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'What this folder becomes');
  const upper = words => (words ? words[0].toUpperCase() + words.slice(1) : '');
  const option = (step, tradeoff, isChosen) => {
    const box = el(doc, 'button', 'folder-agent-card__shape' + (isChosen ? ' is-chosen' : ''));
    box.type = 'button';
    box.setAttribute('role', 'radio');
    box.setAttribute('aria-checked', isChosen ? 'true' : 'false');
    box.dataset.shapeStep = step.handle;
    box.dataset.shapeKind = step.kind;
    const head = el(doc, 'span', 'folder-agent-card__shape-name');
    head.append(
      el(doc, 'span', 'folder-agent-card__shape-mark'),
      glyph(doc, SHAPE_ICONS[step.kind], 16),
      el(doc, 'span', '', upper(step.name) || step.title)
    );
    box.append(head);
    const gist = step.gist || tradeoff;
    if (gist) box.append(el(doc, 'span', 'folder-agent-card__shape-gist', gist));
    // Under the words, so the name keeps the tile's whole width.
    if (recommend && step.isDefault) {
      box.dataset.recommended = 'true';
      box.append(el(doc, 'span', 'folder-agent-card__shape-badge', 'Recommended'));
    }
    if (tradeoff && step.gist) box.setAttribute('title', tradeoff);
    if (isChosen) return box;
    // The same hook "Use this instead" carries, so whatever looks for the way
    // to another shape finds it here.
    box.dataset.altStep = step.handle;
    if (onTick) box.addEventListener('click', () => onTick(step.handle, true, step.excludes));
    else box.disabled = true;
    return box;
  };
  // Each shape keeps its seat whichever is chosen, so pressing one moves the
  // mark and not the boxes: the group first, then a Home.
  const seat = step => [SHAPE_ORDER.indexOf(step.kind), step.handle];
  [
    { step: choice.chosen, tradeoff: choice.chosen.tradeoff, isChosen: true },
    ...choice.others.map(({ alternative, step }) => ({
      step,
      tradeoff: alternative.tradeoff || step.tradeoff,
      isChosen: false
    }))
  ]
    .sort((a, b) => {
      const [rankA, handleA] = seat(a.step);
      const [rankB, handleB] = seat(b.step);
      return rankA - rankB || handleA.localeCompare(handleB);
    })
    .forEach(entry => group.append(option(entry.step, entry.tradeoff, entry.isChosen)));
  return group;
}

// Steps whose actions the owner opened stay open when the card redraws (a tick
// box or a swap re-plans); keyed by workspace and step.
const openActionLists = new Set();
let actionsSeq = 0;

// renderOutcomes is a chosen step before Set it up: its outcome line, and
// while some of its actions are not in it, a button that swaps the line for
// every action in run order (FR1, FR3). Closed by default.
function renderOutcomes(doc, view, row, shown, items, now, pictured = false) {
  const summary = el(doc, 'span', 'folder-agent-card__outcomes', items.join(' · '));
  // The line and its button share one row, the button wrapping below only
  // when the line leaves no room; a row of its own keeps the Home drawer's
  // broader "li > span" rule from running them into the step title.
  const line = el(doc, 'span', 'folder-agent-card__outcome-row');
  // A picture above the line already says the outcome: only the way to every
  // action stays under it.
  if (!pictured) line.append(summary);
  if (shown.length <= items.length) return pictured ? [] : [line];
  const all = el(doc, 'span', 'folder-agent-card__actions-line');
  shown.forEach((action, k) => {
    if (k) all.append(el(doc, 'span', 'folder-agent-card__action-sep', ' · '));
    all.append(renderAction(doc, action, now));
  });
  actionsSeq += 1;
  all.id = `folder-agent-actions-${actionsSeq}`;
  const toggle = el(doc, 'button', 'folder-agent-card__details-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-controls', all.id);
  const key = `${view.workspaceID || ''}:${row.handle}`;
  const show = open => {
    summary.hidden = open;
    all.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.textContent = open ? 'Show less' : `Show all ${shown.length} actions`;
  };
  show(openActionLists.has(key));
  toggle.addEventListener('click', () => {
    const open = Boolean(all.hidden);
    if (open) openActionLists.add(key);
    else openActionLists.delete(key);
    show(open);
  });
  line.append(all, toggle);
  return [line];
}

// renderPlan draws the plan as one list the owner can follow: the agent's
// words (or Ori's reason for its default), a headline for where things
// stand, one numbered row per chosen step with its actions under it, the
// steps offered but not chosen (while choosing, each with a box), and the
// assurance as a note. phase is 'plan' (before Set it up), 'running', 'done'
// or 'stopped'. The state words stay in the row for screen readers; the
// marker and the action glyphs carry them for the eye.
function renderPlan(
  doc,
  view,
  plan,
  lines,
  phase,
  {
    selecting = false,
    onTick,
    onPickFace,
    onEditHire,
    onRename,
    // Takes another way for a linked folder from under the one plan; the
    // ticks (onTick) are then the plan's that follows becoming.
    onWay,
    agentRecords,
    now = Date.now(),
    headFirst = false,
    // A row drawn by the caller that runs before this plan's own steps (a
    // linked folder becoming the work folder, renderCombined): it leads the
    // list as step 1, and the plan's steps count on from it.
    lead = null
  } = {}
) {
  const section = el(doc, 'section', 'folder-agent-card__run');
  section.dataset.phase = phase;
  const steps = plan?.steps || [];
  const offset = lead ? 1 : 0;
  const faceForAction =
    phase === 'plan'
      ? null
      : action => {
          if (!['hire', 'assistant'].includes(action.kind)) return null;
          const entry = (plan?.hires || []).find(
            hire =>
              action.name === `Hires ${hire.name}` && (!action.step || hire.step === action.step)
          );
          // Legacy saved lines predate agent_name. Their host-written hire prefix
          // is a display-only fallback, never an execution or identity authority.
          const name =
            action.agentName ||
            entry?.name ||
            (action.name.startsWith('Hires ') ? action.name.slice(6) : '');
          return name
            ? renderHiredFace(
                doc,
                name,
                entry?.character || '',
                agentRecords,
                action.state === 'done'
              )
            : null;
        };
  if (plan) {
    section.dataset.planSource = plan.source;
    // A linked folder of many projects whose plan gives it a place: drawn,
    // not told (linked-folder-becomes-place PRD 31). That step runs alone, so
    // the picture is the whole plan: the step's title once, the workspace now
    // and after, the rename tick and the short marks, with no one-row list and
    // no count of steps under it. The other ways wait below it as before.
    const placeStep =
      phase === 'plan' && PLACE_HANDOFFS.has(plan.handoff)
        ? steps.find(step => step.chosen && step.handle === plan.handoff)
        : null;
    if (placeStep) {
      section.dataset.place = plan.handoff;
      if (plan.source === 'agent' && plan.words) {
        section.append(
          el(doc, 'h4', 'folder-agent-card__heading', `${view.agent} recommends`),
          renderWords(doc, plan)
        );
        if (plan.reorderNote)
          section.append(el(doc, 'p', 'folder-agent-card__degraded', plan.reorderNote));
      }
      const combined = plan.handoff === 'become' && Boolean(plan.after);
      if (combined) {
        // One card, one press: becoming the work folder is the first step of
        // the plan that follows it, not a card of its own.
        section.dataset.combined = 'true';
        section.append(
          ...renderCombined(doc, view, plan, placeStep, {
            selecting,
            onTick,
            onPickFace,
            onEditHire,
            onRename,
            now
          })
        );
      } else section.append(renderPlacePanel(doc, view, plan, placeStep, selecting));
      if (plan.alternatives?.length) {
        const take = combined ? onWay || onTick : onTick;
        section.append(renderAlternatives(doc, plan.alternatives, steps, selecting ? take : null));
      }
      if (plan.excluded) section.append(el(doc, 'p', 'folder-agent-card__degraded', plan.excluded));
      if (view.toolsSentence)
        section.append(el(doc, 'p', 'folder-agent-card__degraded', view.toolsSentence));
      return section;
    }
    // Another way chosen (the tools here): the host's line on why the folder
    // would get a place stays, as words; a picture of the step that is not
    // chosen would say the opposite of the plan under it.
    const placeReason =
      phase === 'plan' && plan.placeReason
        ? el(doc, 'p', 'folder-agent-card__degraded', plan.placeReason)
        : null;
    if (plan.source === 'agent' && plan.words) {
      const verb = phase === 'plan' ? 'recommends' : 'recommended';
      section.append(el(doc, 'h4', 'folder-agent-card__heading', `${view.agent} ${verb}`));
      if (placeReason) section.append(placeReason);
      section.append(renderWords(doc, plan));
      // Ori ran the tools ahead of the agent's order; its words stand as written.
      if (plan.reorderNote)
        section.append(el(doc, 'p', 'folder-agent-card__degraded', plan.reorderNote));
    } else if (phase === 'plan') {
      // A plan that follows a caller's first step is headed by the caller.
      if (!lead)
        section.append(
          el(doc, 'h4', 'folder-agent-card__heading', view.asksWhere ? 'Remember' : 'Steps')
        );
      if (placeReason) section.append(placeReason);
      if (plan.defaultReason)
        section.append(el(doc, 'p', 'folder-agent-card__degraded', plan.defaultReason));
      if (plan.words) section.append(renderWords(doc, plan));
    }
  }
  const { rows, notes } = groupActions(lines, steps);
  const installs = plan?.installs || [];
  // An install the block lists is not repeated among its step's actions
  // (PRD FR18); its line still counts toward the step's state, which the run
  // moves. A step that installs carries a marker beside its title instead.
  const installsOf = new Map();
  installs.forEach(entry => {
    installsOf.set(entry.step, (installsOf.get(entry.step) || 0) + 1);
  });
  const covered = line =>
    installs.some(entry => entry.step === line.step && entry.line === line.kind);
  const chosen = new Set(rows.map(row => row.handle).filter(Boolean));
  // While choosing, a chosen step whose lines carry no step yet still has its
  // row. From Set it up on, the run's own lines are the steps: the plan's
  // current choice may differ from the one the run was confirmed on.
  steps.forEach(step => {
    if (phase !== 'plan' || !step.chosen || chosen.has(step.handle)) return;
    chosen.add(step.handle);
    rows.push({
      handle: step.handle,
      title: step.title,
      label: step.label,
      excludes: step.excludes,
      detail: '',
      state: 'waiting',
      actions: []
    });
  });
  // A step that cannot run with a chosen one is an alternative, not an
  // optional row: it waits under "Other ways to set this up".
  const alternatives = phase === 'plan' ? plan?.alternatives || [] : [];
  const alternativeHandles = new Set(alternatives.map(alternative => alternative.step));
  // Two shapes offered for one folder (a group, or a Home's shelf) are drawn
  // as a choice above the plan, both in sight; only the other ways that are
  // not a shape stay under the collapsed control.
  const shapes = phase === 'plan' ? shapeChoiceOf(steps, alternatives) : null;
  const otherWays = shapes
    ? alternatives.filter(
        alternative => !shapes.others.some(other => other.alternative === alternative)
      )
    : alternatives;
  const offered =
    phase === 'plan'
      ? steps.filter(step => !chosen.has(step.handle) && !alternativeHandles.has(step.handle))
      : [];
  const done = rows.filter(row => rowState(row) === 'done').length;
  const failedAt = rows.findIndex(row => rowState(row) === 'failed');
  const head = el(doc, 'p', 'folder-agent-card__run-head');
  head.setAttribute('role', 'status');
  if (phase === 'running') {
    // "Setting up · step X of Y · <what is happening> · m:ss": the step in
    // hand, the working action's live words (its name until it has some),
    // and the run's clock. The clock is hidden from the status region so it
    // is not announced every second; the words are.
    const units = rows.flatMap(rowUnits);
    const step = runStepOf(rows);
    const words = ['Setting up', `step ${step.step} of ${step.count}`, step.words].filter(Boolean);
    head.append(el(doc, 'span', 'folder-agent-card__run-head-text', words.join(' · ')));
    const started = view.setup?.startedAt || 0;
    if (started) {
      const clock = el(
        doc,
        'span',
        'folder-agent-card__run-clock',
        formatFolderAgentClock(now - started)
      );
      clock.dataset.startedAt = String(started);
      clock.setAttribute('aria-hidden', 'true');
      head.append(clock);
    }
    section.append(head);
    // A thin bar: done actions over all actions.
    const finished = units.filter(unit => unit.state === 'done').length;
    const bar = el(doc, 'div', 'folder-agent-card__progress');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', 'Setup progress');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(units.length));
    bar.setAttribute('aria-valuenow', String(finished));
    const fill = el(doc, 'span', 'folder-agent-card__progress-fill');
    fill.setAttribute(
      'style',
      `width:${units.length ? Math.round((finished / units.length) * 100) : 0}%`
    );
    bar.append(fill);
    section.append(bar);
    // In the balloon the run's headline and bar lead, above the agent's words.
    if (headFirst && typeof section.prepend === 'function') section.prepend(head, bar);
    startRunClock(section);
  } else {
    let words = runHeadline(phase, done, failedAt, rows.length + offset);
    const setup = view.setup;
    if (phase === 'done' && setup?.startedAt && setup?.finishedAt)
      words += ` · ${formatFolderAgentDuration(setup.finishedAt - setup.startedAt)}`;
    head.textContent = words;
    if (shapes)
      section.append(
        renderShapes(doc, shapes, steps, selecting ? onTick : null, plan?.source !== 'agent')
      );
    section.append(head);
    if (headFirst && phase !== 'plan' && typeof section.prepend === 'function')
      section.prepend(head);
  }
  // Once the run ends, what it made, with a link to check each: a stopped
  // run shows what finished above the line that failed.
  if (phase === 'done' || phase === 'stopped') {
    const receiptRows = folderAgentReceiptRows(view);
    if (receiptRows.length) section.append(renderReceipt(doc, receiptRows, view, agentRecords));
  }
  const list = el(doc, 'ol', 'folder-agent-card__plan');
  const renderRow = (row, index, isChosen) => {
    const item = el(doc, 'li', 'folder-agent-card__line');
    const state = isChosen ? rowState(row) : 'waiting';
    item.dataset.state = state;
    item.dataset.chosen = isChosen ? 'true' : 'false';
    if (row.handle) item.dataset.step = row.handle;
    // The final receipt reveals its checks one after another (CSS).
    item.setAttribute('style', `--step:${Math.max(index, 0)}`);
    if (selecting && row.handle) {
      item.className += ' folder-agent-card__line--pick';
      const box = doc.createElement('input');
      box.type = 'checkbox';
      box.className = 'folder-agent-card__tool-pick';
      box.setAttribute('aria-label', `Include: ${row.title}`);
      box.checked = isChosen;
      box.dataset.stepHandle = row.handle;
      box.addEventListener('change', () => onTick?.(row.handle, box.checked, row.excludes));
      item.append(box);
    }
    const mark = el(
      doc,
      'span',
      'folder-agent-card__line-mark',
      isChosen ? String(index + 1 + offset) : ''
    );
    mark.setAttribute('aria-hidden', 'true');
    const body = el(doc, 'span', 'folder-agent-card__line-body');
    // A finished run's steps collapse to their titles with their time; a
    // click shows what each step did.
    const collapsible = phase === 'done' && isChosen && row.actions.length > 0;
    if (collapsible) {
      item.dataset.collapsed = 'true';
      const toggle = el(
        doc,
        'button',
        'folder-agent-card__line-name folder-agent-card__line-toggle',
        row.title
      );
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.addEventListener('click', () => {
        const open = item.dataset.collapsed === 'true';
        item.dataset.collapsed = open ? 'false' : 'true';
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      // The title and its time share one line.
      const stepHead = el(doc, 'span', 'folder-agent-card__step-head');
      stepHead.append(toggle);
      const units = rowUnits(row).filter(unit => unit.startedAt && unit.finishedAt);
      if (units.length) {
        const start = Math.min(...units.map(unit => unit.startedAt));
        const end = Math.max(...units.map(unit => unit.finishedAt));
        stepHead.append(
          el(doc, 'span', 'folder-agent-card__step-time', formatFolderAgentDuration(end - start))
        );
      }
      body.append(stepHead);
    } else {
      body.append(el(doc, 'span', 'folder-agent-card__line-name', row.title));
    }
    if (phase === 'plan' && isChosen && row.handle === 'keep-rules' && plan.ruleChoices?.length) {
      const details = el(doc, 'details', 'folder-agent-card__rule-choices');
      details.append(el(doc, 'summary', '', 'Choose rules'));
      for (const rule of plan.ruleChoices) {
        const label = el(doc, 'label', 'd-block');
        const box = doc.createElement('input');
        const omit = `omit-rule:${rule.id}`;
        box.type = 'checkbox';
        box.checked = !plan.selected.includes(omit);
        box.disabled = !selecting;
        box.dataset.stepHandle = omit;
        box.addEventListener('change', () => onTick?.(omit, !box.checked));
        label.append(box, el(doc, 'span', '', ` ${rule.text}`));
        details.append(label);
      }
      body.append(details);
    }
    // A linked folder's Remember step shows the entry it would save on the
    // line under it while it is ticked (hire-starts-look PRD 32); unticked,
    // the offered row shows it as its detail.
    if (phase === 'plan' && isChosen && row.handle === 'remember-folder') {
      const entry = (plan?.steps || []).find(step => step.handle === 'remember-folder')?.why;
      if (entry) body.append(el(doc, 'span', 'folder-agent-card__line-detail', entry));
    }
    if (row.label) body.append(el(doc, 'span', 'folder-agent-card__tool-label', row.label));
    const installing = isChosen ? installsOf.get(row.handle) || 0 : 0;
    if (installing) {
      const marker = el(
        doc,
        'span',
        'folder-agent-card__tool-label folder-agent-card__install-marker',
        `Installs ${installing} ${plural(installing, 'plugin', 'plugins')}`
      );
      body.append(marker);
    }
    const shown = row.actions.filter(action => !covered(action));
    // Before Set it up a chosen step reads as its outcomes; from the moment
    // the run starts every action is shown with its live state (FR4).
    const teamCoversHires = (plan?.hires || []).some(entry => entry.step === row.handle);
    const summaryActions = teamCoversHires
      ? shown.filter(action => !['hire', 'assistant'].includes(action.kind))
      : shown;
    const outcomes = phase === 'plan' && isChosen ? outcomeItems(summaryActions) : [];
    // A step that builds a group is drawn: the group and a tile per member,
    // arriving before Set it up, following the run's lines during it, and
    // staying as what was built after it. A run that ended keeps its lines
    // under the picture: what failed for one that stopped, what each step
    // did (closed) for one that finished.
    const pictured =
      isChosen && groupMembersOf(row).length
        ? renderGroupPicture(doc, view, row, phase, now)
        : null;
    if (pictured) body.append(pictured);
    // The other shape, drawn too while it is the plan: the Home and the folder
    // on its shelf. The picture is the step's outcome; the way to every action
    // stays under it, since the Home step does more than the picture shows.
    const shelved =
      isChosen &&
      phase === 'plan' &&
      Boolean(plan?.shelf) &&
      steps.find(step => step.handle === row.handle)?.kind === 'home';
    if (shelved) body.append(renderShelfPicture(doc, plan.shelf));
    // Before Set it up, a step of one action whose words are its title over
    // again is said once: the line under the title is the action's detail,
    // which says something the title does not, or nothing.
    const echo =
      phase === 'plan' &&
      shown.length === 1 &&
      outcomes.length <= 1 &&
      restatesTitle(row.title, outcomes[0] || shown[0].name);
    if (pictured && (phase === 'plan' || phase === 'running')) {
      // The picture is the step's outcome and its progress.
    } else if (echo) {
      if (shown[0].detail) {
        const line = el(doc, 'span', 'folder-agent-card__outcome-row');
        line.append(el(doc, 'span', 'folder-agent-card__outcomes', shown[0].detail));
        body.append(line);
      }
    } else if (outcomes.length) {
      body.append(...renderOutcomes(doc, view, row, shown, outcomes, now, shelved));
    } else if (shown.length) {
      const actions = el(doc, 'span', 'folder-agent-card__actions-line');
      shown.forEach((action, k) => {
        if (k) actions.append(el(doc, 'span', 'folder-agent-card__action-sep', ' · '));
        actions.append(renderAction(doc, action, now, faceForAction));
      });
      body.append(actions);
    } else if (!row.actions.length) {
      // A step whose every action is in the install block shows none here.
      if (row.detail) body.append(el(doc, 'span', 'folder-agent-card__line-detail', row.detail));
      // A row that is its own action shows its live words and time too.
      if (row.line && phase !== 'plan') {
        const live = el(doc, 'span', 'folder-agent-card__line-live');
        if (row.line.progress && row.line.state !== 'waiting')
          live.append(el(doc, 'span', 'folder-agent-card__action-progress', row.line.progress));
        const time = actionTime(doc, row.line, now);
        if (time) live.append(time);
        if (live.children?.length) body.append(live);
      }
    }
    item.append(mark, body);
    const words = isChosen ? LINE_STATE_WORDS[state] : '';
    if (words) item.append(el(doc, 'span', 'folder-agent-card__line-state', words));
    return item;
  };
  if (lead) list.append(lead);
  rows.forEach((row, index) => list.append(renderRow(row, index, true)));
  offered.forEach(step =>
    list.append(
      renderRow(
        {
          handle: step.handle,
          title: step.title,
          label: step.label,
          excludes: step.excludes,
          detail: step.why,
          actions: []
        },
        -1,
        false
      )
    )
  );
  section.append(list);
  if (plan?.branches?.length) {
    const branches = el(doc, 'fieldset', 'folder-agent-card__branches');
    branches.append(
      el(doc, 'legend', '', 'Folders to review'),
      el(
        doc,
        'p',
        '',
        `The Base gets access to ${view?.folder || 'this folder'} and lists it one level down. These choices limit only the deeper listings in this setup; existing access and shelf entries stay unchanged.`
      )
    );
    for (const branch of plan.branches) {
      const row = el(doc, 'div', '');
      const label = el(doc, 'label', '');
      if (branch.id && phase === 'plan') {
        const box = doc.createElement('input');
        box.type = 'checkbox';
        box.checked = branch.included;
        box.disabled = !selecting;
        box.dataset.stepHandle = branch.id;
        box.addEventListener('change', () => onTick(branch.id, box.checked));
        label.append(box);
      }
      const state = branch.id ? (branch.included ? 'Included' : 'Not selected') : '';
      label.append(
        el(
          doc,
          'span',
          '',
          [
            branch.name,
            branch.summary,
            state,
            branch.id && branch.partial ? 'Partly inspected' : ''
          ]
            .filter(Boolean)
            .join(' · ')
        )
      );
      row.append(label);
      branches.append(row);
    }
    section.append(branches);
  }
  // After the plan and before the install block: the other ways in, collapsed.
  if (otherWays.length)
    section.append(renderAlternatives(doc, otherWays, steps, selecting ? onTick : null));
  // Before confirmation the team leads the plugins. Run/receipt ordering is
  // unchanged: the run's own lines say who was hired.
  if (phase === 'plan') {
    const hires = renderHires(
      doc,
      plan?.hires || [],
      plan?.hiresNote || '',
      onPickFace,
      onEditHire
    );
    if (hires) section.append(hires);
  }
  if (installs.length) section.append(renderInstalls(doc, installs, lines, phase));
  notes.forEach(line => {
    const note = el(doc, 'p', 'folder-agent-card__line folder-agent-card__line--note');
    note.dataset.state = line.state || 'waiting';
    note.dataset.kind = NOTE_LINE_KIND;
    note.append(
      el(
        doc,
        'span',
        'folder-agent-card__line-name',
        phase === 'plan' && plan?.assurance ? plan.assurance : line.name
      )
    );
    section.append(note);
  });
  if (plan?.excluded) section.append(el(doc, 'p', 'folder-agent-card__degraded', plan.excluded));
  if (phase === 'plan' && view.toolsSentence)
    section.append(el(doc, 'p', 'folder-agent-card__degraded', view.toolsSentence));
  return section;
}

// installState is an install row's state from the run's line for it: the
// line of its kind under its step. Before a run there is none.
function installState(entry, lines, phase) {
  if (phase === 'plan') return { state: '', words: '' };
  const line = lines.find(l => l.step === entry.step && l.kind === entry.line);
  const state = line?.state || 'waiting';
  const progress = String(line?.progress || '');
  switch (state) {
    case 'working':
      return { state, words: progress || 'Downloading' };
    case 'done': {
      // The runner's receipt words end with the installed version ("Installed
      // <plugin> 0.9.1"); the row already names the plugin, so it shows only
      // the version. A plugin that was already in place says Installed.
      const version = progress.startsWith('Installed')
        ? (progress.match(/(\d+\.\d+[\w.+-]*)$/) || [])[1]
        : '';
      return { state, words: version ? `Installed ${version}` : 'Installed' };
    }
    case 'failed':
      return { state, words: progress ? `Failed: ${progress}` : 'Failed' };
  }
  return { state: 'waiting', words: 'Waiting' };
}

// renderInstalls draws the install block (PRD FR13, FR14, FR19): one row per
// plugin the plan downloads and installs, in run order. Name and version;
// what it gives the owner; where the application and its tools stand; then
// muted attribution with links to the source and Plugins. While a run is under
// way and after it, each row shows its state from the run's own line.
function renderInstalls(doc, installs, lines, phase) {
  const n = installs.length;
  const block = el(doc, 'section', 'folder-agent-card__installs');
  const heading = el(
    doc,
    'h4',
    'folder-agent-card__heading',
    `Downloads and installs ${n} ${plural(n, 'plugin', 'plugins')}`
  );
  block.append(heading);
  const list = el(doc, 'ul', 'folder-agent-card__install-list');
  installs.forEach(entry => {
    const item = el(doc, 'li', 'folder-agent-card__install');
    item.dataset.step = entry.step;
    const { state, words } = installState(entry, lines, phase);
    if (state) item.dataset.state = state;
    const head = el(doc, 'span', 'folder-agent-card__install-head');
    head.append(
      el(doc, 'span', 'folder-agent-card__line-name', entry.name),
      el(
        doc,
        'span',
        'folder-agent-card__install-version',
        entry.version || 'latest reviewed release'
      )
    );
    if (words) head.append(el(doc, 'span', 'folder-agent-card__line-state', words));
    const source = el(doc, 'span', 'folder-agent-card__install-source');
    const part = node => {
      if (source.children.length)
        source.append(el(doc, 'span', 'folder-agent-card__install-sep', ' · '));
      source.append(node);
    };
    if (entry.search) {
      part(
        el(
          doc,
          'span',
          'folder-agent-card__tool-label',
          entry.marketplace ? `Found by search · ${entry.marketplace}` : 'Found by search'
        )
      );
    } else {
      part(el(doc, 'span', 'folder-agent-card__install-review', 'Reviewed release'));
      if (entry.publisher)
        part(el(doc, 'span', 'folder-agent-card__install-publisher', entry.publisher));
    }
    if (entry.sourceURL) {
      const link = el(doc, 'a', 'folder-agent-card__install-link', entry.sourceLabel || 'Source');
      link.href = entry.sourceURL;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      part(link);
    }
    const plugins = el(doc, 'a', 'folder-agent-card__install-link', 'Plugins');
    plugins.href = '/plugins';
    part(plugins);
    item.append(head);
    if (entry.why) item.append(el(doc, 'span', 'folder-agent-card__line-detail', entry.why));
    if (entry.appSentence)
      item.append(el(doc, 'span', 'folder-agent-card__line-detail', entry.appSentence));
    item.append(source);
    list.append(item);
  });
  block.append(list);
  return block;
}

// renderHires draws the hires block (setup-card-clarity FR6, FR7, FR9) before
// Set it up: the agents the ticked steps will hire, each with a changeable
// face, its name and wrapping job. The shared model appears once in the header.
// A muted note appears when one of the owner's own agents
// already holds the name. The one "Agents" link leads to where they can be
// changed after they are hired. When the host cannot tell who the Home will
// hire it says so in one sentence instead of rows; it draws nothing when
// nobody is hired. The children are divs on purpose: the Home drawer restyles
// the spans directly inside any list item.
function renderHires(doc, hires, note, onPickFace, onEditHire) {
  if (!hires.length && !note) return null;
  const block = el(doc, 'section', 'folder-agent-card__hires');
  if (!hires.length) {
    block.append(el(doc, 'p', 'folder-agent-card__hires-note', note));
    return block;
  }
  const n = hires.length;
  const head = el(doc, 'div', 'folder-agent-card__hires-head');
  const commonModel = hires.every(entry => entry.model === hires[0].model);
  head.append(
    el(doc, 'h4', 'folder-agent-card__heading', `Hires ${n} ${plural(n, 'agent', 'agents')}`),
    el(
      doc,
      'span',
      'folder-agent-card__install-version folder-agent-card__hire-model',
      commonModel ? hires[0].model || NO_MODEL_YET : 'Models chosen per agent'
    )
  );
  const agents = el(doc, 'a', 'folder-agent-card__install-link', 'Agents');
  agents.href = '/agents';
  head.append(agents);
  block.append(head);
  const list = el(doc, 'ul', 'folder-agent-card__hire-list');
  hires.forEach(entry => {
    const item = el(doc, 'li', 'folder-agent-card__hire');
    item.dataset.step = entry.step;
    const face = el(doc, onPickFace ? 'button' : 'div', 'folder-agent-card__hire-face');
    if (onPickFace) {
      face.type = 'button';
      face.dataset.hireFace = entry.name;
      face.setAttribute('aria-label', `Change face for ${entry.name}`);
    } else face.setAttribute('aria-hidden', 'true');
    const win = cardWindow(doc);
    const draw = () => {
      const markup = faceMarkup(
        win,
        hireFace(entry.name, win, entry.character),
        '',
        AGENT_FACE_SIZE
      );
      if (markup) face.innerHTML = markup;
      else face.textContent = (entry.name[0] || '?').toUpperCase();
    };
    draw();
    if (onPickFace) face.addEventListener('click', () => onPickFace(entry, face, draw));
    watchFaces(face, win, draw, doc);
    item.append(face);
    item.append(
      el(doc, 'div', 'folder-agent-card__line-name folder-agent-card__hire-name', entry.name)
    );
    if (entry.job)
      item.append(
        el(doc, 'div', 'folder-agent-card__line-detail folder-agent-card__hire-job', entry.job)
      );
    if (!commonModel)
      item.append(el(doc, 'div', 'folder-agent-card__hire-row-model', entry.model || NO_MODEL_YET));
    if (entry.note)
      item.append(
        el(doc, 'div', 'folder-agent-card__line-detail folder-agent-card__hire-note', entry.note)
      );
    if (onEditHire && entry.key && entry.roleID) {
      const edit = el(doc, 'button', 'folder-agent-card__hire-edit', 'Edit agent');
      edit.type = 'button';
      edit.dataset.hireEdit = entry.key;
      edit.setAttribute('aria-label', `Edit planned agent ${entry.name}`);
      edit.addEventListener('click', () => onEditHire(entry, edit, item));
      item.append(edit);
    }
    list.append(item);
  });
  block.append(list);
  return block;
}

// What a hire's model reads when the host sent none (the host says the same).
const NO_MODEL_YET = 'No model yet';

let alternativesSeq = 0;

// renderAlternatives draws "Other ways to set this up" (setup-card-clarity
// FR16, FR18): the steps that cannot run together with a chosen one, kept out
// of the main list so the list holds the path being recommended. A real button
// opens it (closed by default); each alternative shows its title, the host's one
// line on what taking it gives up, and "Use this instead", which takes the same
// path as ticking that step: the re-plan puts it in place of the step it
// excludes and every part of the card follows the new plan. The children are
// divs because the Home drawer restyles the spans directly inside any list item.
function renderAlternatives(doc, alternatives, steps, onTick) {
  const block = el(doc, 'section', 'folder-agent-card__alternatives');
  alternativesSeq += 1;
  const listId = `folder-agent-alternatives-${alternativesSeq}`;
  const toggle = el(
    doc,
    'button',
    'folder-agent-card__alternatives-toggle',
    'Other ways to set this up'
  );
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', listId);
  const list = el(doc, 'ul', 'folder-agent-card__alternative-list');
  list.id = listId;
  list.hidden = true;
  alternatives.forEach(alternative => {
    const item = el(doc, 'li', 'folder-agent-card__alternative');
    item.dataset.step = alternative.step;
    item.append(el(doc, 'div', 'folder-agent-card__line-name', alternative.title));
    if (alternative.tradeoff)
      item.append(el(doc, 'div', 'folder-agent-card__line-detail', alternative.tradeoff));
    if (onTick) {
      const use = el(doc, 'button', 'folder-agent-card__alternative-use', 'Use this instead');
      use.type = 'button';
      use.dataset.altStep = alternative.step;
      use.addEventListener('click', () => {
        const excludes = steps.find(step => step.handle === alternative.step)?.excludes || '';
        return onTick(alternative.step, true, excludes);
      });
      item.append(use);
    }
    list.append(item);
  });
  toggle.addEventListener('click', () => {
    const open = Boolean(list.hidden);
    list.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  block.append(toggle, list);
  return block;
}

const HANDLE_PATTERN = /\[([a-z0-9][a-z0-9-]*)\]/g;

// renderWords draws the agent's plan with each step it named as a chip
// carrying the step's name, so the reader sees which words became steps.
// Any other handle-shaped token is left out. prefix opens the paragraph
// ("Albums Manager recommended: ").
function renderWords(doc, plan, prefix = '') {
  const words = el(doc, 'p', 'folder-agent-card__words');
  const names = new Map(plan.steps.map(step => [step.handle, step.name || step.title]));
  const text = run => {
    if (run) words.append(el(doc, 'span', 'folder-agent-card__words-text', run));
  };
  text(prefix);
  const raw = plan.wordsRaw || plan.words;
  let last = 0;
  for (const match of raw.matchAll(HANDLE_PATTERN)) {
    text(raw.slice(last, match.index));
    const name = names.get(match[1]);
    if (name) {
      const chip = el(doc, 'span', 'folder-agent-card__step-chip', name);
      chip.dataset.step = match[1];
      words.append(chip);
    }
    last = match.index + match[0].length;
  }
  text(raw.slice(last));
  return words;
}

// runPhase is the setup run's phase for renderPlanSteps.
function runPhase(setup) {
  if (setup.status === 'running') return 'running';
  if (setup.status === 'stopped') return 'stopped';
  return 'done';
}

// songsOfferSection is the Commander offering to learn the songs once the
// place exists (learn-the-songs FR1, FR2): what it will read, then Learn them
// and Not now. It comes before the goal offer, which waits for the answer. The
// words are the host's and are drawn as text; nothing is read until Learn them.
function songsOfferSection(doc, offer, onAction) {
  const section = el(doc, 'section', 'folder-agent-card__songs-offer');
  section.setAttribute('aria-label', 'Learn the songs');
  section.append(el(doc, 'p', 'folder-agent-card__songs-lead', offer.ask));
  if (offer.update) {
    // An installed plugin that cannot read these songs yet: no Learn them, no
    // Not now, only the way to fix it. Never a silent blank.
    section.dataset.songsOffer = 'update';
    const updateRow = el(doc, 'div', 'folder-agent-card__actions folder-agent-card__songs-actions');
    const update = el(doc, 'a', 'btn btn-primary btn-sm', 'Update');
    update.href = '/plugins';
    updateRow.append(update);
    section.append(updateRow);
    return section;
  }
  if (offer.reads) section.append(el(doc, 'p', 'folder-agent-card__songs-reads', offer.reads));
  if (offer.notRead) {
    section.append(el(doc, 'p', 'folder-agent-card__songs-not-read', offer.notRead));
  }
  const row = el(doc, 'div', 'folder-agent-card__actions folder-agent-card__songs-actions');
  const button = (label, action, primary) => {
    const b = el(
      doc,
      'button',
      primary ? 'btn btn-primary btn-sm' : 'btn btn-sm folder-agent-card__secondary',
      label
    );
    b.type = 'button';
    b.dataset.folderAgentAction = action;
    b.addEventListener('click', () => onAction?.(action, b, {}));
    return b;
  };
  row.append(button('Learn them', 'learn_songs', true), button('Not now', 'dismiss_songs', false));
  section.append(row);
  return section;
}

// learningStopActions are the one thing to do about a reading that stopped for a
// named reason (FR35): fix it where it can be fixed, and Try again where a
// retry can help. There is no fallback reader behind any of them.
function learningStopActions(doc, learning, onAction, homeRoute) {
  const row = el(doc, 'div', 'folder-agent-card__actions folder-agent-card__learning-actions');
  const link = (text, href) => {
    const a = el(doc, 'a', 'btn btn-sm folder-agent-card__secondary', text);
    a.href = href;
    row.append(a);
  };
  const retry = () => {
    const b = el(doc, 'button', 'btn btn-primary btn-sm', 'Try again');
    b.type = 'button';
    b.addEventListener('click', () => onAction?.('retry_songs', b, {}));
    row.append(b);
  };
  switch (learning.action) {
    case 'choose_model':
      link('Choose a model', '/settings');
      retry();
      break;
    case 'add_assistant':
      if (homeRoute) link('Add it', homeRoute);
      retry();
      break;
    case 'update_plugin':
      link('Update', '/plugins');
      break;
    case 'update_home':
      if (/^\/workspaces\/[^/?#]+$/.test(homeRoute))
        link('Review the update', `${homeRoute}/assistant?upgrade=review`);
      break;
    case 'open_switch':
      if (homeRoute) link("Open the Base's switch", homeRoute);
      break;
    case 'retry':
      retry();
      break;
    default:
      break;
  }
  return row;
}

// learningSection is the reading of the songs as it runs and once it ended
// (FR14): the host's line ("Learning <song>… (2 of 7)", then "Learned 7 songs"),
// a progress bar while it runs, and the songs that cannot be read this way.
// announce:false leaves the line without its own role=status: the drawer says a
// change once from one persistent live region instead (redrawn nodes are missed).
function learningSection(doc, learning, onAction = null, homeRoute = '', { announce = true } = {}) {
  const section = el(doc, 'section', 'folder-agent-card__learning');
  section.dataset.learningStatus = learning.status;
  if (learning.reason) section.dataset.learningReason = learning.reason;
  section.setAttribute('aria-label', 'Learning the songs');
  const line = el(doc, 'p', 'folder-agent-card__learning-line', learning.line);
  section.append(line);
  if (learning.status === 'stopped' && learning.action) {
    section.append(learningStopActions(doc, learning, onAction, homeRoute));
  }
  if (announce && (learning.status === 'running' || learning.status === 'summarizing')) {
    // The poll redraws this card; role=status announces the line as it changes.
    line.setAttribute('role', 'status');
  }
  if (learning.status === 'running') {
    if (learning.total > 0) {
      const bar = doc.createElement('progress');
      bar.className = 'folder-agent-card__learning-bar';
      bar.max = learning.total;
      bar.value = Math.min(learning.done, learning.total);
      bar.setAttribute('aria-label', 'Songs learned so far');
      section.append(bar);
    }
  }
  // The agent's own summary of what it learned, as its words in text (never
  // markup), under the host's closing line and before the songs it could not read.
  if (learning.summary && learning.summaryBy === 'agent') {
    section.append(el(doc, 'p', 'folder-agent-card__learning-summary', learning.summary));
  }
  const ended = learning.status !== 'running' && learning.status !== 'summarizing';
  if (learning.notRead && ended) {
    section.append(el(doc, 'p', 'folder-agent-card__songs-not-read', learning.notRead));
  }
  // Songs the installed plugin cannot read yet: the way to fix it, with the
  // update, never a silent blank (FR49).
  if (learning.update && ended) {
    section.append(
      el(doc, 'p', 'folder-agent-card__songs-not-read', `Update ${learning.update} to read songs.`)
    );
    const row = el(doc, 'div', 'folder-agent-card__actions folder-agent-card__learning-actions');
    const update = el(doc, 'a', 'btn btn-sm folder-agent-card__secondary', 'Update');
    update.href = '/plugins';
    row.append(update);
    section.append(row);
  }
  return section;
}

// renderFolderAgentReport draws the receipt or the report. onAction(id,
// button, extra) posts one action; the caller refreshes. opening says the
// page is about to open the place: the link gives way to that word.
// goalOfferSection is the Commander offering the agent's suggested goal once
// the place exists (folder-setup-ends-in-home FR17, FR18): the sentence, then
// Use this goal, Edit and Not now. Edit turns the sentence into a one-line
// input (max_runes characters) with Save and Cancel, in place; Escape cancels.
// draft ({editing, text}) is the drawer's memory of an edit in progress, so an
// incidental redraw brings back the owner's words in the field, not the offer.
function goalOfferSection(doc, offer, onAction, draft = null) {
  const section = el(doc, 'section', 'folder-agent-card__goal-offer');
  section.setAttribute('aria-label', 'Suggested goal');
  // A goal the agent wrote after it learned the songs says so (FR17).
  const lead = el(
    doc,
    'p',
    'folder-agent-card__goal-lead',
    offer.basis === 'learned'
      ? 'A goal for this place, from what I learned?'
      : 'A goal for this place?'
  );
  const sentence = el(doc, 'p', 'folder-agent-card__goal-text', offer.goal);
  const row = el(doc, 'div', 'folder-agent-card__actions folder-agent-card__goal-actions');
  const button = (label, action, primary = false) => {
    const b = el(
      doc,
      'button',
      primary ? 'btn btn-primary btn-sm' : 'btn btn-sm folder-agent-card__secondary',
      label
    );
    b.type = 'button';
    b.dataset.folderAgentAction = action;
    return b;
  };
  const showOffer = () => {
    if (draft) draft.editing = false;
    const use = button('Use this goal', 'use_goal', true);
    use.addEventListener('click', () => onAction?.('use_goal', use, {}));
    const edit = button('Edit', 'edit_goal');
    edit.addEventListener('click', showEdit);
    const later = button('Not now', 'dismiss_goal');
    later.addEventListener('click', () => onAction?.('dismiss_goal', later, {}));
    section.replaceChildren(lead, sentence, row);
    row.replaceChildren(use, edit, later);
    return use;
  };
  function showEdit(from) {
    // A redraw restoring an edit in progress must not take focus from wherever
    // the owner is; only their own press of Edit moves it into the field.
    const restoring = from === 'restore';
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'folder-agent-card__goal-input';
    input.maxLength = offer.maxRunes;
    if (draft) {
      if (!restoring) draft.text = offer.goal;
      draft.editing = true;
      input.value = draft.text;
      input.addEventListener('input', () => {
        draft.text = input.value;
      });
    } else input.value = offer.goal;
    input.dataset.chatControl = 'goal-text';
    input.setAttribute('aria-label', 'Goal');
    const save = button('Save', 'use_goal', true);
    const cancel = button('Cancel', 'cancel_goal');
    const submit = () => {
      const goal = String(input.value || '').trim();
      if (goal) onAction?.('use_goal', save, { goal });
    };
    save.addEventListener('click', submit);
    cancel.addEventListener('click', () => showOffer().focus?.());
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') submit();
      if (event.key === 'Escape') {
        event.stopPropagation?.();
        showOffer().focus?.();
      }
    });
    section.replaceChildren(lead, input, row);
    row.replaceChildren(save, cancel);
    if (!restoring) input.focus?.();
  }
  if (draft?.editing) showEdit('restore');
  else showOffer();
  return section;
}

function renderProjectHolders(doc, view, fetchImpl) {
  const section = el(doc, 'section', 'folder-agent-card__project-holders');
  section.append(el(doc, 'h4', '', 'Projects inside'));
  const list = el(doc, 'ul', 'folder-agent-card__holder-list');
  section.append(list);
  for (const holder of view.projectHolders.rows.slice(0, 3)) {
    const row = el(doc, 'li', 'folder-agent-card__holder-row');
    row.append(el(doc, 'strong', '', String(holder.name)), el(doc, 'p', '', String(holder.kinds)));
    if (view.rootPolicy === 'downloads_inbox') {
      list.append(row);
      continue;
    }
    const setup = el(
      doc,
      'button',
      'btn btn-sm folder-agent-card__secondary',
      `Set up ${holder.name}`
    );
    setup.type = 'button';
    const choiceHost = el(doc, 'div', 'folder-agent-card__holder-choice');
    let active = true;
    setup.addEventListener('click', async () => {
      setup.disabled = true;
      choiceHost.replaceChildren();
      try {
        const { ok, payload } = await post(
          `${folderAgentRecordPath(view)}/project-holder`,
          { report_key: view.projectHolders.report_key, folder_index: holder.index },
          fetchImpl
        );
        if (!ok || !payload?.card) {
          choiceHost.append(
            el(
              doc,
              'p',
              'folder-agent-card__error',
              payload?.error || 'That project folder could not be chosen.'
            )
          );
          return;
        }
        active = true;
        const hireHost = el(doc, 'div', '');
        const cancel = el(doc, 'button', 'btn btn-sm folder-agent-card__secondary', 'Cancel');
        cancel.type = 'button';
        cancel.addEventListener('click', () => {
          active = false;
          choiceHost.replaceChildren();
          setup.focus?.();
        });
        choiceHost.append(hireHost, cancel);
        await mountFolderAgentChoice(hireHost, null, {
          doc,
          fetchImpl,
          initialCard: payload.card,
          isActive: () => active,
          onStarting: busy => {
            cancel.disabled = busy;
          },
          onStarted: view => {
            cancel.remove?.();
            const win = doc.defaultView || globalThis.window;
            if (win?.CustomEvent)
              win.dispatchEvent?.(
                new win.CustomEvent('ori:folder-agent-started', {
                  detail: { workspaceID: view?.workspace_id, built: true }
                })
              );
          }
        });
        hireHost.querySelector?.('.folder-agent-card__brief')?.focus?.();
      } catch (_) {
        choiceHost.append(
          el(
            doc,
            'p',
            'folder-agent-card__error',
            'That project folder could not be chosen right now.'
          )
        );
      } finally {
        setup.disabled = false;
      }
    });
    row.append(setup, choiceHost);
    list.append(row);
  }
  if (view.projectHolders.more > 0)
    section.append(el(doc, 'p', '', `and ${view.projectHolders.more} more`));
  return section;
}

function hireDraftPayload(drafts, selected) {
  if (!(drafts instanceof Map)) return {};
  const active = new Set(selected || []);
  const edits = Object.fromEntries(
    [...drafts]
      .filter(([, choice]) => active.has(choice.step))
      .map(([key, choice]) => [
        key,
        { name: choice.name, provider: choice.provider, model: choice.model }
      ])
  );
  return Object.keys(edits).length ? { hire_edits: edits } : {};
}

// The Base set-up card (base-setup-one-press). For a folder with no Base yet
// the report card is the review: it asks the server for the plan as soon as
// it is drawn (reading it writes nothing) and one press of Set up Base runs
// every step. Adding the folder to an existing Base keeps its own first
// press, because that review writes library receipts.
function renderMusicBaseCard(card, view, doc, options) {
  const { fetchImpl } = options;
  const redraw = () => card.replaceWith(renderFolderAgentReport(view, doc, options));
  const existing = view.existingMusicHome;
  const question = existing
    ? 'Add this folder to your Music Production Base?'
    : 'Turn this workspace into your Music Production Base?';
  const title = el(doc, 'h3', '', question);
  title.tabIndex = -1;
  const copy = el(doc, 'div', 'folder-agent-card__home-copy');
  const actions = el(doc, 'div', 'folder-agent-card__actions');
  const status = el(doc, 'p', 'folder-agent-card__note');
  status.setAttribute('role', 'status');
  const label = el(
    doc,
    'small',
    'folder-agent-card__label',
    existing ? 'Workspace setup' : 'Base setup'
  );
  card.append(label, title, copy, actions, status);
  let pressing = false;
  const button = (label, fn, primary = false) => {
    const btn = el(
      doc,
      'button',
      primary ? 'btn btn-sm btn-primary' : 'btn btn-sm folder-agent-card__secondary',
      label
    );
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      const controls = [...actions.querySelectorAll('button')];
      if (pressing || btn.disabled || !controls.includes(btn)) return;
      pressing = true;
      controls.forEach(control => {
        control.disabled = true;
      });
      status.textContent = '';
      try {
        await fn();
      } catch (e) {
        status.textContent = e.message || 'Reopen the report and try again.';
      } finally {
        pressing = false;
        controls.forEach(control => {
          control.disabled = false;
        });
      }
    });
    actions.append(btn);
    return btn;
  };
  // "A group" stays a separate choice beside set-up.
  const groupButton = () => {
    const after = view.plan?.after;
    const group = (after || view.plan)?.steps?.find(step => step.kind === 'group');
    if (!group) return;
    button('A group', async () => {
      const plan = await fetchFolderAgentPlan(
        view.workspaceID,
        [group.handle],
        fetchImpl,
        undefined,
        view.link,
        { after: Boolean(after), rename: true }
      );
      if (!plan?.steps.some(step => step.kind === 'group' && step.chosen))
        throw new Error('The group plan has changed. Reopen the report.');
      if (after) view.plan.after = plan;
      else view.plan = plan;
      view.showGroupPlan = true;
      redraw();
    });
  };
  const clear = () => {
    actions.replaceChildren();
    copy.replaceChildren();
    status.textContent = '';
    delete card.dataset.setupPhase;
    label.textContent = existing ? 'Workspace setup' : 'Base setup';
  };
  // One decision: a review (empty body) or a confirmation (a held review's
  // token, or a drawn plan's digest). focus is false only for the review the
  // card asks for by itself, so drawing it never moves the reader's focus.
  // The card's own first request is a draw: it writes nothing, so for a
  // folder whose Base already exists it only invites the review.
  const decide = async (body, focus = true, draw = false) => {
    const confirming = Boolean(body.review_token || body.plan_digest);
    const decision = confirming ? 'confirm' : draw ? 'draw' : 'review';
    const { ok, payload } = await post(
      `${folderRecordBase(view.workspaceID, view.link)}/music-home/${decision}`,
      body,
      fetchImpl
    );
    if (!ok)
      throw new Error(payload?.error || 'Base setup could not be verified. Review it again.');
    show(payload, confirming, focus);
  };
  const decline = (focus = true) => {
    view.baseSetupDeclined = true;
    clear();
    delete card.dataset.baseSetup;
    title.textContent = question;
    copy.append(el(doc, 'p', '', 'No changes made. You can review Base setup later.'));
    const again = button(
      'Review Base setup',
      () => {
        view.baseSetupDeclined = false;
        return decide({});
      },
      true
    );
    groupButton();
    if (focus) again.focus();
  };
  const stopped = (failure, focus) => {
    clear();
    card.dataset.baseSetup = 'stopped';
    title.textContent = question;
    // A refusal stands in place of the button: nothing can be confirmed.
    const line = el(doc, 'p', 'folder-agent-card__error', failure?.message || '');
    line.setAttribute('role', 'alert');
    copy.append(line);
    const retry = button('Review again', () => decide({}), true);
    button('Not now', existing ? redraw : decline);
    groupButton();
    if (focus) retry.focus();
  };
  // The plan's before → after picture: the #992 place picture, Base variant.
  const basePicture = plan => {
    const lead = (plan.after?.agents || []).find(agent => agent.lead)?.name;
    const roster = side =>
      (side?.agents || []).map(a => [a.name, a.role].filter(Boolean).join(', ')).join('. ');
    const sentence = `Now ${plan.workspace} is a workspace whose agents can open the files in ${plan.folder}. After set-up it is your Base${lead ? `, led by ${lead}` : ''}, and ${plan.folder} is its song list, read by name only. Team now. ${roster(plan.now)}. Team after setup. ${roster(plan.after)}.`;
    return renderPlacePicture(
      doc,
      {
        base: true,
        workspace: plan.workspace,
        folder: plan.folder,
        now: plan.now,
        after: plan.after
      },
      sentence,
      null,
      false,
      cardWindow(doc)
    ).figure;
  };
  // The Base's assistant (base-hires-assistant): its face as the picture draws
  // it, the server's words for what the approval covers, and the switch that
  // leaves it out. The switch is remembered on the view across redraws.
  const assistantRow = (assistant, on, toggled) => {
    if (!assistant) return null;
    const row = el(doc, 'label', 'music-setup-mate' + (on ? '' : ' is-off'));
    row.dataset.baseSetupAssistant = on ? 'on' : 'off';
    const face = el(doc, 'span', 'music-setup-mate__face');
    face.setAttribute('aria-hidden', 'true');
    const win = cardWindow(doc);
    const record = {
      name: assistant.name,
      role: assistant.agent_role || '',
      appearance: { mode: 'generated', generated: {} }
    };
    const markup = faceMarkup(
      win,
      agentFace({ name: assistant.name }, record, win),
      'folder-agent-card__place-avatar',
      PLACE_FACE_SIZE
    );
    if (markup) face.innerHTML = markup;
    else face.textContent = (String(assistant.name || '?')[0] || '?').toUpperCase();
    const words = el(doc, 'span', 'music-setup-mate__words');
    words.append(
      el(doc, 'b', '', on ? assistant.title : assistant.off_title),
      el(doc, 'small', '', on ? assistant.detail : assistant.off_detail)
    );
    const toggle = el(doc, 'input', 'form-check-input music-setup-mate__switch');
    toggle.type = 'checkbox';
    toggle.checked = on;
    toggle.setAttribute('role', 'switch');
    toggle.addEventListener('change', () => toggled(Boolean(toggle.checked)));
    // Bootstrap draws the switch inside .form-switch.
    const holder = el(doc, 'span', 'form-switch music-setup-mate__toggle');
    holder.append(toggle);
    row.append(face, words, holder);
    return row;
  };
  let shown = null;
  let watching = false;
  let phase = 'intro';
  const show = (payload, confirmed, focus) => {
    clear();
    if (payload !== shown) phase = 'intro';
    shown = payload;
    title.textContent = payload.title || 'Music Production Base';
    card.dataset.baseSetup = payload.plan ? 'plan' : 'step';
    const lifecycle = cardWindow(doc)?.PluginLifecycle;
    let picks = null;
    try {
      if (payload.plan) {
        // Switched off, the card draws the plan the press then runs: the
        // server's steps and faces without the ones it marked optional.
        const assistant = payload.plan.assistant || null;
        const on = !(assistant && view.baseAssistantOff);
        const plan = on ? payload.plan : planWithoutAssistant(payload.plan);
        const guided = Boolean(!existing && plan.intro && payload.digest);
        const comparison = !guided || phase === 'team';
        if (guided) {
          card.dataset.setupPhase = phase;
          const lead = plan.now?.agents?.find(person => person.lead);
          const number = { intro: 1, team: 2, review: 3 }[phase];
          label.textContent = [lead?.name, 'Base setup', `Step ${number} of 3`]
            .filter(Boolean)
            .join(' · ');
          const folder = plan.now?.folder;
          title.textContent =
            phase === 'intro'
              ? [
                  plan.folder,
                  folder?.count && folder.noun ? `${folder.count} ${folder.noun} found` : ''
                ]
                  .filter(Boolean)
                  .join(' · ')
              : phase === 'team'
                ? 'Your team and folder access'
                : 'Review plugins and setup';
        }
        renderBaseSetupPlan(doc, copy, on ? payload : { ...payload, plan }, lifecycle, {
          phase: guided ? phase : '',
          picture: comparison ? basePicture(plan) : null,
          assistantRow:
            comparison &&
            assistantRow(assistant, on, checked => {
              view.baseAssistantOff = !checked;
              show(shown, false, false);
              card.querySelector('.music-setup-mate__switch')?.focus?.();
            })
        });
        // A face is drawn in full once the role and character catalogs are
        // here; the plan is drawn again then, never while a press runs.
        if (comparison && !watching) {
          watching = true;
          watchFaces(
            card,
            cardWindow(doc),
            () => {
              if (
                card.dataset.baseSetup === 'plan' &&
                shown?.plan &&
                (!guided || phase === 'team')
              ) {
                const restore = doc.activeElement?.classList?.contains('music-setup-mate__switch');
                show(shown, false, false);
                if (restore) card.querySelector('.music-setup-mate__switch')?.focus?.();
              }
            },
            doc
          );
        }
        if (guided) {
          const move = next => {
            phase = next;
            show(payload, false, true);
          };
          if (phase !== 'intro') button('Back', () => move(phase === 'team' ? 'intro' : 'team'));
          if (phase !== 'review') {
            button('Not now', decline);
            if (phase === 'intro') groupButton();
            button(
              phase === 'intro' ? 'Review setup' : 'Review plugins',
              () => move(phase === 'intro' ? 'team' : 'review'),
              true
            );
            if (focus) title.focus();
            return;
          }
        }
      } else picks = renderHomeChoice(doc, copy, payload, lifecycle);
    } catch (failure) {
      if (payload.plan?.intro) return stopped(failure, focus);
      button('Back', redraw);
      throw failure;
    }
    if (payload.notice && !payload.sections && !payload.plan) status.textContent = payload.notice;
    if (payload.route?.startsWith('/workspaces/')) {
      // A redraw of this report's own copy never asks for a review again.
      if (confirmed) view.baseSetupDone = { route: payload.route, notice: payload.notice || '' };
      if (confirmed && !payload.notice) {
        const win = cardWindow(doc);
        win?.PersonalAssistantPanel?.close?.({ restoreFocus: false });
        win?.location.assign(payload.route);
        return;
      }
      card.dataset.baseSetup = confirmed ? 'done' : 'step';
      const link = el(doc, 'a', 'btn btn-primary btn-sm', 'Open Base');
      link.href = payload.route;
      actions.append(link);
      if (focus) link.focus?.();
      return;
    }
    // Nothing set-up may choose here: it says where a model is added.
    if (String(payload.settings || '').startsWith('/settings')) {
      const link = el(doc, 'a', 'btn btn-primary btn-sm', 'Open Settings');
      link.href = payload.settings;
      actions.append(link);
    }
    // A folder whose Base already exists: the drawn card only invites the
    // review that adds it, which is asked for by this press.
    if (payload.existing && payload.action) button(payload.action, () => decide({}), true);
    const asksModel = Boolean(payload.models?.length);
    if (card.dataset.setupPhase === 'review') button('Not now', decline);
    if (payload.action && (payload.token || payload.digest)) {
      const confirmButton = button(
        payload.action,
        async () => {
          const body = payload.token
            ? { review_token: payload.token }
            : { plan_digest: payload.digest };
          const model = asksModel ? picks?.pickedModel?.() : null;
          if (model?.model) {
            body.provider = model.provider;
            body.model = model.model;
          }
          // The switch only ever leaves the assistant out.
          if (payload.digest && payload.plan?.assistant && view.baseAssistantOff)
            body.without_assistant = true;
          if (payload.plan) {
            card.dataset.baseSetup = 'running';
            status.textContent = (payload.plan.steps || []).some(step => step.kind === 'tools')
              ? 'Setting up your Base… Installing the tools and listing the songs can take a minute or two.'
              : 'Setting up your Base… Listing the songs can take a minute.';
          }
          try {
            await decide(body);
          } catch (failure) {
            // A press is never resent: retry with a fresh review.
            stopped(failure, true);
          }
        },
        true
      );
      // The step that asks for a model waits for one to be picked.
      if (asksModel) {
        confirmButton.disabled = !picks?.pickedModel?.();
        picks?.onModelChange?.(model => {
          confirmButton.disabled = !model;
        });
      }
    }
    if (card.dataset.setupPhase !== 'review') button('Not now', existing ? redraw : decline);
    if (!existing && !payload.plan?.intro) groupButton();
    if (focus) title.focus();
  };
  if (existing) {
    copy.append(
      el(
        doc,
        'p',
        '',
        `Review adding ${view.folder} to your existing Base. This workspace stays here with its manager.`
      )
    );
    if (view.facts) copy.append(el(doc, 'p', 'folder-agent-card__facts', view.facts));
    copy.append(el(doc, 'p', 'folder-agent-card__note', 'Your music files stay where they are.'));
    const start = button('Review adding folder', () => decide({}), true);
    button('Not now', () => {
      copy.textContent = 'No changes made. You can review Base setup later.';
      actions.replaceChildren(start);
      start.focus();
    });
    groupButton();
    return card;
  }
  if (view.baseSetupDone) {
    card.dataset.baseSetup = 'done';
    title.textContent = 'Your workspace is now a Base';
    if (view.baseSetupDone.notice) copy.append(el(doc, 'p', '', view.baseSetupDone.notice));
    const link = el(doc, 'a', 'btn btn-primary btn-sm', 'Open Base');
    link.href = view.baseSetupDone.route;
    actions.append(link);
    return card;
  }
  if (view.baseSetupDeclined) {
    decline(false);
    return card;
  }
  card.dataset.baseSetup = 'reading';
  copy.append(el(doc, 'p', 'folder-agent-card__note', 'Reading what set-up would change…'));
  groupButton();
  decide({}, false, true).catch(failure => stopped(failure, false));
  return card;
}

export function renderFolderAgentReport(
  view,
  doc = document,
  {
    onAction,
    error = '',
    fetchImpl = globalThis.fetch,
    opening = false,
    now = Date.now(),
    compact = false
  } = {}
) {
  // compact is the Commander's balloon on the map: its header names the
  // speaker and carries the live line, so the card drops its title and the
  // looking receipt (one renderer, two shells).
  const card = el(
    doc,
    'article',
    'folder-agent-card folder-agent-card--report' + (compact ? ' folder-agent-card--compact' : '')
  );
  card.dataset.folderAgentCard = view.state;
  card.dataset.workspaceId = view.workspaceID;
  if (view.ticketID) card.dataset.lookTicket = view.ticketID;
  if (view.state === 'status_unavailable') {
    card.setAttribute('role', 'status');
    card.append(
      el(
        doc,
        'p',
        'folder-agent-card__note',
        'The current folder status could not be verified. Reload the workspace to check again. No setup was retried.'
      )
    );
    return card;
  }
  if (view.homeFirst && !view.showGroupPlan)
    return renderMusicBaseCard(card, view, doc, {
      onAction,
      error,
      fetchImpl,
      opening,
      now,
      compact
    });
  // The steps left ticked, and the plan they make: a tick asks the server
  // for the plan (and digest) with that choice.
  const selecting = Boolean(view.plan?.steps?.length) && view.actions.some(a => a.id === 'set_up');
  // A linked folder whose plan makes it the work folder, with the plan that
  // follows it in hand, is one plan under one press: the steps the owner
  // ticks, the agents they edit and what the press confirms are that plan's.
  // The become step is its first row and is always in.
  const combined = () => view.plan?.handoff === 'become' && Boolean(view.plan.after);
  const activePlan = () => (combined() ? view.plan.after : view.plan);
  const selected = new Set(activePlan()?.selected || []);
  let planHost = null;
  let setUpButton = null;
  let planRequest = 0;
  // Keep only user picks, not server suggestions. A temporary untick keeps a
  // step's picks; a renamed/removed hire discards them once that step returns.
  const faces = view.hireFaces instanceof Map ? view.hireFaces : new Map();
  const drafts = view.hireDrafts instanceof Map ? view.hireDrafts : new Map();
  view.hireFaces = faces;
  view.hireDrafts = drafts;
  const applyFaces = plan => {
    const offered = new Map((plan?.steps || []).map(step => [step.handle, step]));
    for (const [name, choice] of faces) {
      const step = offered.get(choice.step);
      if (!step || (step.chosen && !plan.hires.some(entry => (entry.key || entry.name) === name)))
        faces.delete(name);
    }
    (plan?.hires || []).forEach(entry => {
      const key = entry.key || entry.name;
      if (faces.has(key)) entry.character = faces.get(key).character;
    });
  };
  applyFaces(activePlan());
  const win = cardWindow(doc);
  let recordsReady = null;
  const agentRecords = () => (recordsReady ||= fetchAgentRecords(fetchImpl));
  let picking = false;
  const onPickFace =
    typeof win?.CharacterPicker?.open === 'function' && selecting
      ? async (entry, trigger, draw) => {
          if (picking) return;
          picking = true;
          const pickerFocus = event => {
            if (event.target?.closest?.('#charPickerHost')) event.stopImmediatePropagation();
          };
          try {
            const records = await agentRecords();
            if (card.isConnected === false || trigger.isConnected === false) return;
            const taken = [...(records?.values() || [])]
              .filter(record => record.appearance?.mode === 'character')
              .map(record => record.appearance.character?.catalog_id)
              .filter(Boolean);
            (activePlan()?.hires || []).forEach(other => {
              if (other.name !== entry.name && other.character) taken.push(other.character);
            });
            doc.addEventListener?.('focusin', pickerFocus, true);
            const answer = await win.CharacterPicker.open({
              selectedId: entry.character || '',
              taken: [...new Set(taken)],
              role: HIRED_AGENT_ROLE,
              trigger,
              showSkip: true
            });
            if (card.isConnected === false || trigger.isConnected === false) return;
            if (answer?.action === 'choose' || answer?.action === 'skip') {
              entry.character = answer.action === 'choose' ? String(answer.catalogId || '') : '';
              faces.set(entry.key || entry.name, { character: entry.character, step: entry.step });
              draw();
            }
          } finally {
            doc.removeEventListener?.('focusin', pickerFocus, true);
            picking = false;
            if (trigger.isConnected !== false) trigger.focus?.({ preventScroll: true });
          }
        }
      : null;
  let editing = false;
  const onEditHire =
    selecting && win?.AgentCreateForm?.mount && win?.AgentAppearanceEditor?.create
      ? async (entry, trigger, item) => {
          if (editing || picking) return;
          editing = true;
          ++planRequest;
          const suspended = ['button', 'input', 'select'].flatMap(tag =>
            Array.from(card.querySelectorAll(tag)).map(control => {
              const disabled = control.disabled;
              control.disabled = true;
              return [control, disabled];
            })
          );
          let editor = null;
          const close = (focus = true) => {
            editor?.destroy();
            if (editor) {
              editor.element.hidden = true;
              editor.element.remove?.();
            }
            suspended.forEach(([control, disabled]) => {
              control.disabled = disabled;
            });
            editing = false;
            if (focus && trigger.isConnected !== false) trigger.focus?.({ preventScroll: true });
          };
          try {
            const records = await agentRecords();
            if (card.isConnected === false || trigger.isConnected === false) return close(false);
            const taken = [...(records?.values() || [])]
              .filter(record => record.appearance?.mode === 'character')
              .map(record => record.appearance.character?.catalog_id)
              .filter(Boolean);
            (activePlan()?.hires || []).forEach(other => {
              if ((other.key || other.name) !== entry.key && other.character)
                taken.push(other.character);
            });
            editor = renderHireDraftEditor(doc, {
              entry,
              models: activePlan().hireModels,
              taken: [...new Set(taken)],
              onCancel: close,
              onSave: async (choice, character) => {
                const pending = new Map(drafts);
                pending.set(entry.key, { ...choice, step: entry.step });
                const asAfter = combined();
                const { ok, payload } = await post(
                  `${folderAgentRecordPath(view)}/plan`,
                  {
                    selected: [...selected],
                    ...hireDraftPayload(pending, [...selected]),
                    ...(asAfter ? { after: true, rename: view.becomeRename !== false } : {})
                  },
                  fetchImpl
                );
                if (!ok || !payload?.plan)
                  throw new Error(String(payload?.error || 'The draft could not be reviewed.'));
                if (card.isConnected === false || editor.element.isConnected === false)
                  return close(false);
                const plan = planView(payload.plan);
                const saved = plan.hires.find(hire => hire.key === entry.key);
                if (!saved)
                  throw new Error(
                    'That role is no longer planned. Cancel and review the current team.'
                  );
                drafts.set(entry.key, {
                  name: saved.name,
                  provider: saved.provider,
                  model: saved.modelID,
                  step: entry.step
                });
                faces.set(entry.key, { character, step: entry.step });
                close(false);
                acceptPlan(plan, asAfter);
                Array.from(planHost?.querySelectorAll('button') || [])
                  .find(button => button.dataset.hireEdit === entry.key)
                  ?.focus?.({ preventScroll: true });
              }
            });
            item.append(editor.element);
            editor.focus();
          } catch (failure) {
            close();
            const message = el(
              doc,
              'p',
              'folder-agent-card__error',
              failure?.message || 'The agent draft editor could not be opened.'
            );
            message.setAttribute('role', 'alert');
            item.append(message);
          }
        }
      : null;
  const onTick = (handle, checked, excludes) => {
    if (
      checked &&
      view.homeFirst &&
      activePlan()?.steps.some(step => step.handle === handle && step.kind === 'home')
    ) {
      view.showGroupPlan = false;
      card.replaceWith(
        renderFolderAgentReport(view, doc, { onAction, error, fetchImpl, opening, now, compact })
      );
      return;
    }
    if (checked) {
      selected.add(handle);
      // The owner's latest tick wins over every step it cannot run with: the
      // one it is the alternative of, and, where three exclude one another (a
      // linked folder's place, its hand-off and its tools), the others too.
      const step = (activePlan()?.steps || []).find(item => item.handle === handle);
      [excludes, ...(step?.excludesAlso || [])].forEach(other => {
        if (other) selected.delete(other);
      });
    } else selected.delete(handle);
    return refreshPlan();
  };
  // Another way for a linked folder, taken from under the one plan (a
  // workspace of its own, the tools on the folder as a link): the linked
  // report's own plan for that way alone. Its handle may also name a step of
  // the plan that follows becoming (the tools), so it never goes through the
  // ticks above.
  const onWay = (handle, checked) => (checked ? refreshPlan([handle]) : undefined);
  // The rename tick changes the names the plan after becoming is written
  // with, and so what the press confirms.
  const onRename = () => (combined() ? refreshPlan() : undefined);
  const refreshPlan = async way => {
    const request = ++planRequest;
    const asAfter = !way && combined();
    const chosen = way || [...selected];
    const edits = way ? undefined : hireDraftPayload(drafts, chosen).hire_edits;
    const plan = await fetchFolderAgentPlan(
      view.workspaceID,
      chosen,
      fetchImpl,
      edits,
      view.link,
      asAfter ? { after: true, rename: view.becomeRename !== false } : undefined
    );
    if (!plan || request !== planRequest) return;
    acceptPlan(plan, asAfter);
  };
  const acceptPlan = (plan, asAfter = false) => {
    if (asAfter && view.plan) view.plan = { ...view.plan, after: plan };
    else {
      view.plan = plan;
      // Back on the become way: the plan that came with it was written for
      // the rename tick ticked, which is how the tick starts.
      if (plan.after) view.becomeRename = undefined;
    }
    const active = activePlan();
    applyFaces(active);
    // The server may have set a step aside (two that cannot run together):
    // the boxes follow its choice.
    selected.clear();
    active.selected.forEach(handle => selected.add(handle));
    if (planHost) {
      // The box the owner just ticked keeps focus through the redraw (a
      // keyboard user would otherwise be dropped on the page body).
      const focused = doc.activeElement?.dataset?.stepHandle || '';
      const renaming = Boolean(doc.activeElement?.dataset?.becomeRename);
      // "Use this instead" is gone after the swap; focus goes to the control
      // that now holds the way the owner just left.
      const swapped = Boolean(doc.activeElement?.dataset?.altStep);
      const swappedShape = Boolean(doc.activeElement?.dataset?.shapeStep);
      planHost.replaceChildren(
        renderPlan(doc, view, view.plan, view.plan.lines, 'plan', {
          selecting,
          onTick,
          onWay,
          onRename,
          onPickFace,
          onEditHire
        })
      );
      if (renaming)
        Array.from(planHost.querySelectorAll?.('input[type="checkbox"]') || [])
          .find(box => box.dataset?.becomeRename)
          ?.focus?.({ preventScroll: true });
      // A shape taken from the choice above the plan keeps focus on the choice,
      // on the shape now chosen.
      if (swapped)
        (
          (swappedShape && planHost.querySelector?.('.folder-agent-card__shape.is-chosen')) ||
          planHost.querySelector?.('.folder-agent-card__alternatives-toggle')
        )?.focus?.({ preventScroll: true });
      if (focused) {
        const again = Array.from(planHost.querySelectorAll?.('input[type="checkbox"]') || []).find(
          box => box.dataset?.stepHandle === focused
        );
        const details = again?.closest?.('details');
        if (details) details.open = true;
        again?.focus?.({ preventScroll: true });
      }
    }
    if (setUpButton) {
      setUpButton.disabled = !active.runnable;
      // The label follows the install block (PRD FR16, FR21).
      setUpButton.textContent = view.asksWhere
        ? 'Save to Memory'
        : folderAgentSetUpLabel(view.plan);
    }
  };
  // What Set it up carries: only the steps the owner left selected, the faces
  // and the agents as edited. Under the one plan it is the become press that
  // carries it, with the digest of the plan that follows.
  const setUpExtra = () => {
    const active = activePlan();
    const choice = {
      selected: [...selected],
      hire_faces: Object.fromEntries(
        (active?.hires || []).map(entry => [entry.key || entry.name, entry.character || ''])
      ),
      ...hireDraftPayload(drafts, [...selected])
    };
    return combined() ? { then: { plan_digest: active.digest, ...choice } } : choice;
  };
  if (!compact) card.append(el(doc, 'h3', 'folder-agent-card__title', view.title));
  // In the balloon the header names the speaker, the new lead: a report
  // carried over from another workspace's look still says whose look it was
  // (linked-folder-becomes-place PRD 28).
  else if (view.lookedIn) card.append(el(doc, 'p', 'folder-agent-card__degraded', view.lookedIn));
  if (view.state === 'looking' && compact) {
    card.append(el(doc, 'p', 'folder-agent-card__workspace', `Workspace ${view.workspace}`));
    if (view.nested) card.append(el(doc, 'p', 'folder-agent-card__note', view.nested));
    return card;
  }
  if (view.state === 'looking') {
    const receipt = el(doc, 'p', 'folder-agent-card__receipt');
    receipt.setAttribute('role', 'status');
    receipt.textContent = view.progress || view.receipt;
    card.append(
      el(doc, 'p', 'folder-agent-card__workspace', `Workspace ${view.workspace}`),
      receipt
    );
    if (view.nested) card.append(el(doc, 'p', 'folder-agent-card__note', view.nested));
    return card;
  }
  const premise = view.premise;
  const openLink = () => {
    if (!view.route) return;
    const open = el(doc, 'a', 'folder-agent-card__open', `Open ${view.workspace}`);
    open.href = view.route;
    card.append(open);
  };
  const errorLine = () => {
    if (!error) return;
    const alert = el(doc, 'p', 'folder-agent-card__error', error);
    alert.setAttribute('role', 'alert');
    card.append(alert);
  };
  if (folderAgentPremiseAsked(view)) {
    // What the folder is comes first (FR1–FR4, FR12): the host's sentence, the
    // owner's own song names to check it by, what the plan after the answer
    // will make, that nothing happens yet, and two real buttons, in that
    // reading order. The recommendation, the plan, the install block and the
    // report's buttons wait for the answer. Every part but the sentence and the
    // buttons is optional: what the host did not send draws nothing, and the
    // "If that's right" label is drawn only with its sentence. All of it is
    // set as text, never as markup (the names come from folder names on disk).
    // When the look was comes first, under the title.
    const looked = lookedLineElement(doc, view, now);
    if (looked) card.append(looked);
    const ask = el(doc, 'section', 'folder-agent-card__premise');
    ask.append(el(doc, 'p', 'folder-agent-card__premise-text', premise.sentence));
    const namesLine = folderAgentPremiseNamesLine(premise);
    if (namesLine) ask.append(el(doc, 'p', 'folder-agent-card__premise-names', namesLine));
    if (premise.outcome || premise.nothingYet) {
      const rule = el(doc, 'hr', 'folder-agent-card__premise-rule');
      rule.setAttribute('aria-hidden', 'true');
      ask.append(rule);
    }
    if (premise.outcome) {
      ask.append(
        el(doc, 'p', 'folder-agent-card__premise-label', "If that's right"),
        el(doc, 'p', 'folder-agent-card__premise-outcome', premise.outcome)
      );
    }
    if (premise.nothingYet) {
      ask.append(el(doc, 'p', 'folder-agent-card__premise-nothing', premise.nothingYet));
    }
    const answers = el(doc, 'div', 'folder-agent-card__actions');
    [
      ['premise_confirm', premise.confirm, 'btn btn-primary btn-sm'],
      ['premise_other', premise.other, 'btn btn-sm folder-agent-card__secondary']
    ].forEach(([id, label, className]) => {
      const button = el(doc, 'button', className, label);
      button.type = 'button';
      button.dataset.folderAgentAction = id;
      button.addEventListener('click', () => onAction?.(id, button));
      answers.append(button);
    });
    ask.append(answers);
    card.append(ask);
    openLink();
    errorLine();
    return card;
  }
  if (premise?.withdrawn && !view.setup) {
    // "It's something else" (FR6): nothing is recommended. A plain workspace,
    // or the owner's own words for a fresh look.
    const looked = lookedLineElement(doc, view, now);
    if (looked) card.append(looked);
    card.append(el(doc, 'p', 'folder-agent-card__premise-text', premise.sentence));
    const row = el(doc, 'div', 'folder-agent-card__answer');
    const field = doc.createElement('input');
    field.type = 'text';
    field.maxLength = 200;
    field.className = 'folder-agent-card__answer-input';
    const label = `Tell ${view.agent} what it is`;
    field.setAttribute('aria-label', label);
    field.placeholder = label;
    const again = el(doc, 'button', 'btn btn-sm folder-agent-card__secondary', 'Look again');
    again.type = 'button';
    again.dataset.folderAgentAction = 'look_again';
    again.addEventListener('click', () => {
      const hint = String(field.value || '').trim();
      if (hint) onAction?.('look_further', again, { hint });
    });
    row.append(field, again);
    // The reply sends a look; the report has no look button in this case.
    if (view.lookSends) card.append(row);
    if (view.actions.some(action => action.id === 'keep')) {
      const actions = el(doc, 'div', 'folder-agent-card__actions');
      const keep = el(
        doc,
        'button',
        'btn btn-sm folder-agent-card__secondary',
        'Keep it as a plain workspace'
      );
      keep.type = 'button';
      keep.dataset.folderAgentAction = 'keep';
      keep.addEventListener('click', () => onAction?.('keep', keep));
      actions.append(keep);
      card.append(actions);
    }
    openLink();
    errorLine();
    return card;
  }
  if (view.failure) card.append(el(doc, 'p', 'folder-agent-card__failure', view.failure));
  if (view.modelSentence)
    card.append(el(doc, 'p', 'folder-agent-card__degraded', view.modelSentence));
  // Confirmed, the premise stays as one plain line in place of the agent's
  // own sentence and the facts line (FR5; open question 1: hide it).
  const premiseLine = premise?.state === 'confirmed';
  if (premiseLine) card.append(el(doc, 'p', 'folder-agent-card__premise-text', premise.sentence));
  const leftOut = section =>
    view.leftOut[section]
      ? el(doc, 'p', 'folder-agent-card__degraded', view.leftOut[section])
      : null;
  const whatItIs = premiseLine
    ? null
    : view.whatItIs
      ? el(doc, 'p', 'folder-agent-card__what', view.whatItIs)
      : leftOut('what_it_is');
  if (whatItIs) card.append(whatItIs);
  if (view.documentsFirstLook) {
    const page = doc.defaultView?.workspaceCommand?.page;
    const route = workspaceRoute(view.route);
    const label = 'Review Documents first look';
    if (page?.workspaceId === view.workspaceID && page.documentsManager?.ticket === view.ticketID) {
      const open = el(doc, 'button', 'btn btn-primary btn-sm', label);
      open.type = 'button';
      open.onclick = () => {
        if (
          page._destroyed ||
          page.workspaceId !== view.workspaceID ||
          page.documentsManager?.ticket !== view.ticketID
        )
          return;
        doc.defaultView.PersonalAssistantPanel?.close?.({ restoreFocus: false });
        page.documentsManager.open();
      };
      card.append(open);
    } else if (route) {
      const open = el(doc, 'a', 'btn btn-primary btn-sm', label);
      open.href = route + '#documents-first-look';
      card.append(open);
    }
  }
  // When the look was, beside the lead's words (look-further-with-a-job): the
  // walk's own time, never the record's. None while it looks, for a failed
  // look or a place receipt (the server sends none).
  const looked = lookedLineElement(doc, view, now);
  if (looked) card.append(looked);
  if (view.asksWhere && ['reported', 'kept', 'set_up'].includes(view.state)) {
    const block = el(doc, 'section', 'folder-agent-card__downloads');
    block.setAttribute('aria-live', 'polite');
    card.append(block);
  }
  // The host's facts line stands in for the agent's sentence when there is
  // none; beside it, it would only repeat the counts.
  if (
    !view.asksWhere &&
    !premiseLine &&
    view.facts &&
    (!view.whatItIs || view.policyNote || view.documentsFirstLook)
  )
    card.append(el(doc, 'p', 'folder-agent-card__facts', view.facts));
  // Keep the original setup and consent controls reachable without asking
  // for Filing, content access and setup alongside a names-only observation.
  const setupStart = card.childElementCount;
  if (view.filingRecommendationDone) {
    card.append(
      el(
        doc,
        'p',
        'folder-agent-card__note',
        'Your manager recommended Filing. That step did not build a station or scan the folder.'
      )
    );
  }
  if (hasStationContext(view)) card.append(filingStationOffer(doc, view));
  if (!view.stationOffer && view.organizationReview && fetchImpl)
    card.append(
      documentsOrganizationOffer(
        doc,
        `${FOLDER_AGENT_ENDPOINT}/${encodeURIComponent(view.workspaceID)}`,
        fetchImpl,
        workspaceRoute(view.route),
        view.filingReviewHint === 'eligible'
          ? 'Review filing suggestions'
          : view.filingReviewHint === 'history'
            ? 'Open saved filing reviews'
            : undefined
      )
    );
  else if (!view.stationOffer) {
    const note = {
      empty: 'This look found no loose documents supported for filing review.',
      partial:
        'This look covered only part of Documents. It does not give a verified count of loose files.',
      // No look reads the folder's top level again, so none is promised
      // (look-further-with-a-job).
      stale:
        'The folder has changed since this look, so filing suggestions are not offered from it.',
      unavailable:
        'Filing review needs the current manager and a scoped Documents read binding. Check the workspace’s access settings.'
    }[view.filingReviewHint];
    if (note) card.append(el(doc, 'p', 'folder-agent-card__note', note));
  }
  let inside = card;
  if (view.asksWhere && (view.insideProjects || view.projectHolders?.rows?.length)) {
    inside = el(doc, 'details', 'folder-agent-card__inside');
    inside.append(
      el(doc, 'summary', '', `Also inside: ${view.insideProjects || 'project folders'}`)
    );
    card.append(inside);
  }
  if (view.policyNote) inside.append(el(doc, 'p', 'folder-agent-card__note', view.policyNote));
  if (view.projectHolders?.rows?.length) {
    inside.append(renderProjectHolders(doc, view, fetchImpl));
  }
  if (view.rootPolicy === 'documents_inbox' && fetchImpl) {
    const protection = el(doc, 'p', 'folder-agent-card__protection');
    card.append(protection);
    // Same stored-only fact and navigation as the workspace's Protection
    // line: no scan, metadata refresh, provider read or folder path here.
    void fetchWorkspaceProtection(view.workspaceID, fetchImpl).then(fact => {
      const current = protectionFactView(fact);
      if (!current) return;
      protection.append(el(doc, 'span', '', current.sentence));
      if (current.route) {
        const link = el(doc, 'a', 'folder-agent-card__protection-link', current.routeLabel);
        link.href = current.route;
        protection.append(el(doc, 'span', '', ' '), link);
      }
    });
  }
  const downloadsReview =
    view.rootPolicy === 'downloads_inbox' &&
    view.route.startsWith('/workspaces/') &&
    ['reported', 'set_up'].includes(view.state);
  if (downloadsReview) {
    const actions = el(doc, 'div', 'folder-agent-card__actions');
    const review = el(doc, 'a', 'btn btn-primary btn-sm', 'Review where downloads belong');
    const route = new URL(view.route, 'http://ori.local');
    route.searchParams.set('panel', 'file-janitor');
    route.searchParams.set('review', 'downloads');
    review.href = route.pathname + route.search;
    actions.append(review);
    card.append(actions);
  }
  if (view.exploreFolder && view.rootPolicy !== 'downloads_inbox') {
    // The normal chooser performs a new explicit selection; opening it neither
    // reanchors this workspace nor consents to a look or structural setup.
    const explore = el(
      doc,
      'a',
      'folder-agent-card__open folder-agent-card__explore',
      'Explore a project folder…'
    );
    explore.href = '/?panel=today&folder=show';
    card.append(explore);
  }
  // One list for the plan: while choosing, the plan's lines under their
  // steps with a box each; from Set it up on, the run's lines in the same
  // shape, with the agent's words above saying why.
  const memoryReceipt = view.asksWhere && view.setup?.status === 'done';
  if (memoryReceipt) {
    for (const line of view.setup.lines) {
      if (line.state === 'done' && ['remember-folder', 'keep-rules'].includes(line.kind))
        card.append(
          el(
            doc,
            'p',
            'folder-agent-card__note',
            line.name.replace(/^Save /, 'Saved ').replace(' checked rule', ' rule')
          )
        );
    }
  }
  if (view.setup && !memoryReceipt) {
    const run = renderPlan(doc, view, view.plan, view.setup.lines, runPhase(view.setup), {
      now,
      agentRecords,
      headFirst: compact
    });
    // In the balloon the run leads (its headline is where the owner looks);
    // the agent's words follow it.
    if (compact && typeof card.prepend === 'function') card.prepend(run);
    else card.append(run);
    if (view.setup.status === 'stopped') {
      card.append(
        el(
          doc,
          'p',
          'folder-agent-card__failure',
          'A step did not finish. Set it up again carries on from there.'
        )
      );
    }
  } else if ((memoryReceipt && view.state === 'set_up') || (downloadsReview && !view.stationHire)) {
    // The Filing console owns the explicit install and folder-access steps.
  } else if (view.plan && (view.plan.steps.length || view.plan.runnable)) {
    planHost = el(doc, 'div', 'folder-agent-card__plan-host');
    planHost.append(
      renderPlan(doc, view, view.plan, view.plan.lines, 'plan', {
        selecting,
        onTick,
        onWay,
        onRename,
        onPickFace,
        onEditHire,
        now
      })
    );
    card.append(planHost);
    if (!view.plan.runnable && view.plan.unavailable)
      card.append(el(doc, 'p', 'folder-agent-card__note', view.plan.unavailable));
  } else {
    // No step list to show: Ori's one-line summary, and why it cannot run.
    if (view.stage) card.append(el(doc, 'p', 'folder-agent-card__stage', view.stage));
    if (view.plan?.unavailable)
      card.append(el(doc, 'p', 'folder-agent-card__note', view.plan.unavailable));
  }
  if (
    !view.asksWhere &&
    !view.plan?.steps.length &&
    (view.tools.length || view.toolsSentence) &&
    !view.setup
  ) {
    const tools = el(doc, 'section', 'folder-agent-card__tools');
    tools.append(el(doc, 'h4', 'folder-agent-card__heading', 'Tools'));
    const list = el(doc, 'ul', 'folder-agent-card__tool-list');
    view.tools.forEach(tool => {
      const item = el(doc, 'li', 'folder-agent-card__tool');
      if (tool.greyed) item.dataset.greyed = 'true';
      if (tool.required) item.dataset.required = 'true';
      // While Set it up is offered: required tools are checked and locked,
      // optional ones can be unticked, "already here" ones have no box.
      if (selecting && !tool.greyed) {
        const box = doc.createElement('input');
        box.type = 'checkbox';
        box.className = 'folder-agent-card__tool-pick';
        box.setAttribute('aria-label', `Include ${tool.name}`);
        box.checked = tool.required || selected.has(tool.id);
        box.disabled = tool.required;
        box.dataset.toolId = tool.id;
        if (!tool.required) {
          box.addEventListener('change', () => {
            if (box.checked) selected.add(tool.id);
            else selected.delete(tool.id);
            return refreshPlan();
          });
        }
        item.append(box);
      }
      item.append(el(doc, 'span', 'folder-agent-card__tool-name', tool.name));
      if (tool.detail) item.append(el(doc, 'span', 'folder-agent-card__tool-detail', tool.detail));
      if (tool.label) item.append(el(doc, 'span', 'folder-agent-card__tool-label', tool.label));
      if (tool.why) item.append(el(doc, 'span', 'folder-agent-card__tool-why', tool.why));
      list.append(item);
    });
    if (view.tools.length) tools.append(list);
    if (view.toolsSentence)
      tools.append(el(doc, 'p', 'folder-agent-card__degraded', view.toolsSentence));
    card.append(tools);
  }
  if (view.nextFolders.length && !view.documentsFirstLook) {
    card.append(
      el(doc, 'p', 'folder-agent-card__next', `Not opened yet: ${view.nextFolders.join(', ')}`)
    );
  }
  // A large folder is never opened by a look, so it is named apart from the
  // folders a press would open.
  if (view.largeFolders.length) {
    card.append(
      el(doc, 'p', 'folder-agent-card__next', `Too large to open: ${view.largeFolders.join(', ')}`)
    );
  }
  // The report card shows the steps and its actions only: the goal is offered
  // once the place exists (goalOffer, below the receipt) and the first ticket
  // appears in the receipt once it was added (folder-setup-ends-in-home FR14).
  // The one question, above the actions: pick a folder or answer in a line.
  // Its folders and answer line send the reply; the report draws no look
  // button beside them (look-further-with-a-job).
  if (view.question && view.lookSends) {
    const ask = el(doc, 'section', 'folder-agent-card__question');
    ask.append(el(doc, 'p', 'folder-agent-card__question-text', view.question));
    if (view.askFolders.length) {
      const chips = el(doc, 'div', 'folder-agent-card__chips');
      view.askFolders.forEach(folder => {
        const chip = el(doc, 'button', 'btn btn-sm folder-agent-card__secondary', folder.name);
        chip.type = 'button';
        chip.dataset.folderAgentChip = folder.name;
        chip.addEventListener('click', () =>
          onAction?.('look_further', chip, { folders: [folder.ref] })
        );
        chips.append(chip);
      });
      ask.append(chips);
    }
    const row = el(doc, 'div', 'folder-agent-card__answer');
    const answer = doc.createElement('input');
    answer.type = 'text';
    answer.maxLength = 200;
    answer.className = 'folder-agent-card__answer-input';
    answer.setAttribute('aria-label', 'Your answer');
    answer.placeholder = 'Or answer in one line';
    const send = el(doc, 'button', 'btn btn-sm folder-agent-card__secondary', 'Answer');
    send.type = 'button';
    send.dataset.folderAgentAction = 'answer';
    send.addEventListener('click', () => {
      const hint = String(answer.value || '').trim();
      if (hint) onAction?.('look_further', send, { hint });
    });
    row.append(answer, send);
    ask.append(row);
    card.append(ask);
  }
  if (view.nextTicket) {
    card.append(
      el(
        doc,
        'p',
        'folder-agent-card__next-ticket',
        view.nextTicket.started
          ? `Started: ${view.nextTicket.title}`
          : `First ticket: ${view.nextTicket.title}`
      )
    );
  }
  // The Commander asks one thing at a time: the songs first, then the goal
  // (learn-the-songs FR2, FR17). The reading's line stays once it ended.
  if (view.learning)
    card.append(
      learningSection(doc, view.learning, onAction, view.setup?.receipt?.home?.route || '')
    );
  if (view.songsOffer) card.append(songsOfferSection(doc, view.songsOffer, onAction));
  if (view.goalOffer) card.append(goalOfferSection(doc, view.goalOffer, onAction));
  // A running or waiting ticket keeps the group and Home steps from starting:
  // said above the button, before the press (linked-folder-becomes-place
  // PRD 18).
  if (view.ticketOpen && view.actions.some(action => action.id === 'set_up'))
    card.append(el(doc, 'p', 'folder-agent-card__degraded', view.ticketOpen));
  if (view.actions.length) {
    const actions = el(doc, 'div', 'folder-agent-card__actions');
    view.actions.forEach(action => {
      if (downloadsReview && !view.stationHire && !view.setup && action.id === 'set_up') return;
      const button = el(
        doc,
        'button',
        // Only Set it up (or Try again on a look that failed) is primary:
        // putting a report aside is never the suggested answer.
        action.id === 'set_up' ||
          action.id === 'start_next' ||
          (action.id === 'look_further' && view.lookOffer?.case === 'retry')
          ? 'btn btn-primary btn-sm'
          : 'btn btn-sm folder-agent-card__secondary',
        action.label
      );
      button.type = 'button';
      button.dataset.folderAgentAction = action.id;
      if (action.id === 'set_up') {
        setUpButton = button;
        button.disabled = !activePlan()?.runnable;
      }
      button.addEventListener('click', () =>
        onAction?.(action.id, button, action.id === 'set_up' ? setUpExtra() : undefined)
      );
      actions.append(button);
    });
    card.append(actions);
  }
  const destination = folderAgentDestination(view);
  if (opening && destination.route) {
    const status = el(doc, 'p', 'folder-agent-card__opening', folderAgentOpeningLine(view));
    status.setAttribute('role', 'status');
    card.append(status);
  } else if (
    view.route &&
    !(view.setup && folderAgentReceiptRows(view).some(row => row.link?.href === view.route))
  ) {
    // The receipt's Placed row already opens the place.
    const open = el(doc, 'a', 'folder-agent-card__open', `Open ${view.workspace}`);
    open.href = view.route;
    card.append(open);
  }
  if (view.documentsFirstLook && !view.setup && card.childElementCount > setupStart) {
    const options = el(doc, 'details', 'folder-agent-card__inside');
    options.open = Boolean(error);
    options.append(
      el(doc, 'summary', '', 'Optional setup and Filing'),
      ...Array.from(card.children).slice(setupStart)
    );
    card.append(options);
  }
  if (error) {
    const alert = el(doc, 'p', 'folder-agent-card__error', error);
    alert.setAttribute('role', 'alert');
    card.append(alert);
  }
  return card;
}

// The Commander's drawer draws a completed music setup as separate cards under
// the report's message: a short receipt, then the follow-up. The Map's balloon
// asks for the same report with compact:true, so the drawer asks for this
// presentation by name (card(true, {presentation: 'chat'})). Any report the
// view cannot show as a completed music setup gets null here and keeps the
// single card.
function chatCard(doc, part, label) {
  const card = el(
    doc,
    'article',
    `folder-agent-card folder-agent-card--chat folder-agent-card--chat-${part}`
  );
  card.dataset.folderAgentChatPart = part;
  card.setAttribute('aria-label', label);
  return card;
}

// chatReceiptCard is the compact receipt: where the folder was placed, the way
// to open that place, anything still needing attention, and the rest of what
// the run made behind one disclosure. Every word is the host's or built from
// its receipt; nothing is claimed that the receipt did not report.
function chatReceiptCard(doc, view, setup, { state, fetchImpl }) {
  const card = chatCard(doc, 'receipt', 'Setup receipt');
  card.dataset.workspaceId = view.workspaceID;
  card.append(el(doc, 'p', 'folder-agent-card__chat-line', chatPlacementLine(view, setup)));
  // The report's card in the drawer says when the look was, too.
  const looked = lookedLineElement(doc, view, Date.now());
  if (looked) card.append(looked);
  if (view.filingPermissionRequired) {
    card.append(el(doc, 'p', 'folder-agent-card__degraded', 'One step left: allow filing.'));
  }
  const destination = chatDestination(view);
  if (destination) {
    const open = el(doc, 'a', 'folder-agent-card__open', `Open ${destination.name || 'it'}`);
    open.href = destination.route;
    card.append(open);
  }
  const rows = folderAgentReceiptRows(view);
  if (!rows.length) return card;
  const panelID = `folder-agent-chat-details-${String(view.workspaceID).replace(/[^\w-]/g, '_')}`;
  const toggle = el(
    doc,
    'button',
    'btn btn-sm folder-agent-card__secondary folder-agent-card__details-toggle',
    'View setup details'
  );
  toggle.type = 'button';
  toggle.dataset.chatControl = 'setup-details';
  toggle.setAttribute('aria-controls', panelID);
  const panel = el(doc, 'div', 'folder-agent-card__chat-details');
  panel.id = panelID;
  // The agents' faces come from a read of the agent list; it is made only once
  // the owner opens the details.
  let recordsReady = null;
  const agentRecords = () => (recordsReady ||= fetchAgentRecords(fetchImpl));
  const show = open => {
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open && !panel.children.length) panel.append(renderReceipt(doc, rows, view, agentRecords));
  };
  show(state?.open?.has('setup-details') === true);
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    if (open) state?.open?.add('setup-details');
    else state?.open?.delete('setup-details');
    show(open);
  });
  card.append(toggle, panel);
  return card;
}

// The drawer's follow-up cards. Which ones, and in what order, is
// chatFollowUp's decision from the refreshed view; each is its own card under
// the receipt. A card's buttons are one decision: pressing any of them quiets
// the whole card while the answer is sent, and nothing here sends anything until
// the owner presses one.
function chatStepCard(doc, step, label) {
  const card = chatCard(doc, 'follow-up', label);
  card.dataset.chatStep = step;
  return card;
}

// The heading is where focus goes when the control that was pressed is gone.
function chatHeading(doc, text) {
  const heading = el(doc, 'h4', 'folder-agent-card__chat-heading', text);
  markChatTarget(heading);
  return heading;
}

// markChatTarget makes an element the place focus lands when the control the
// owner pressed is gone (the next heading or the card's first words).
function markChatTarget(node) {
  node.tabIndex = -1;
  node.dataset.chatTarget = '';
  return node;
}

function chatButton(doc, id, label, primary, onAction) {
  const button = el(
    doc,
    'button',
    primary ? 'btn btn-primary btn-sm' : 'btn btn-sm folder-agent-card__secondary',
    label
  );
  button.type = 'button';
  button.dataset.folderAgentAction = id;
  button.dataset.chatControl = id;
  button.addEventListener('click', () => onAction?.(id, button, {}));
  return button;
}

const LEARNING_HEADINGS = {
  running: 'Learning your songs',
  summarizing: 'Learning your songs',
  stopped: 'Learning stopped'
};

// questionCard is the one decision while the offer is open: learn the songs, or
// not now. The disclosure is the host's own words, drawn as text, and the
// exception (a format that cannot be read) is named by the host.
function chatQuestionCard(doc, step, onAction) {
  const { offer, stopped } = step;
  const card = chatStepCard(doc, 'question', 'Learn the songs');
  const format = offer.format ? `${offer.format} ` : '';
  card.append(chatHeading(doc, `Learn the ${offer.count} ${format}${offer.noun}?`));
  if (offer.reads) card.append(el(doc, 'p', 'folder-agent-card__songs-reads', offer.reads));
  if (offer.notRead) card.append(el(doc, 'p', 'folder-agent-card__songs-not-read', offer.notRead));
  const why = stopped?.reason || stopped?.line;
  if (why) card.append(el(doc, 'p', 'folder-agent-card__degraded', why));
  const row = el(doc, 'div', 'folder-agent-card__actions folder-agent-card__songs-actions');
  row.append(
    chatButton(doc, 'learn_songs', `Learn ${offer.count} ${offer.noun}`, true, onAction),
    chatButton(doc, 'dismiss_songs', 'Not now', false, onAction)
  );
  card.append(row);
  return card;
}

// learningCard shows the reading as it runs, what it actually read, or why it
// stopped with the one thing to do about it: the host's line and numbers, never
// a count the owner was told earlier.
function chatLearningCard(doc, step, onAction, home) {
  const card = chatStepCard(doc, 'learning', 'Learning the songs');
  card.append(chatHeading(doc, LEARNING_HEADINGS[step.learning.status] || 'What I learned'));
  card.append(learningSection(doc, step.learning, onAction, home, { announce: false }));
  return card;
}

function chatUpdateCard(doc, step, onAction) {
  const card = chatStepCard(doc, 'update', 'Update the plugin');
  card.append(songsOfferSection(doc, step.offer, onAction));
  return card;
}

// A notice that does not block the decision under it (a reading that stopped, a
// plugin to update) sits behind a disclosure in that decision's card, so it
// stays reachable without a second prompt.
function chatDetails(doc, notice, onAction, home, state) {
  const wrap = el(doc, 'div', 'folder-agent-card__chat-notice');
  const learning = notice.kind === 'learning';
  const panelID = `folder-agent-chat-notice-${++chatNoticeSeq}`;
  const toggle = el(
    doc,
    'button',
    'btn btn-sm folder-agent-card__secondary folder-agent-card__details-toggle',
    learning ? 'Learning details' : 'Plugin update'
  );
  toggle.type = 'button';
  toggle.dataset.chatControl = 'learning-details';
  toggle.setAttribute('aria-controls', panelID);
  const panel = el(doc, 'div', 'folder-agent-card__chat-details');
  panel.id = panelID;
  const show = open => {
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open && !panel.children.length)
      panel.append(
        learning
          ? learningSection(doc, notice.learning, onAction, home, { announce: false })
          : songsOfferSection(doc, notice.offer, onAction)
      );
  };
  show(state?.open?.has('learning-details') === true);
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    if (open) state?.open?.add('learning-details');
    else state?.open?.delete('learning-details');
    show(open);
  });
  wrap.append(toggle, panel);
  return wrap;
}
let chatNoticeSeq = 0;

function chatGoalCard(doc, step, onAction, state) {
  const card = chatStepCard(doc, 'goal', 'Suggested goal');
  // The owner's edit survives a redraw for as long as the same goal is offered.
  let draft = null;
  if (state) {
    draft = state.goal;
    if (!draft || draft.base !== step.offer.goal)
      draft = state.goal = { base: step.offer.goal, editing: false, text: '' };
  }
  card.append(goalOfferSection(doc, step.offer, onAction, draft));
  const lead = card.querySelector('.folder-agent-card__goal-lead');
  if (lead) markChatTarget(lead);
  return card;
}

// ticketCard is the first ticket once, with its real title and the answers the
// host allows; a ticket already started is shown as started. With no ticket and
// only a look to offer, it is that one quiet action, saying the look's job in
// the host's words (look-further-with-a-job): the folders not opened yet, or
// why the lead should look.
function chatTicketCard(doc, step, onAction) {
  const { ticket } = step;
  const card = chatStepCard(doc, ticket.title ? 'ticket' : 'further', 'Next step');
  if (ticket.title) {
    card.append(
      chatHeading(doc, ticket.started ? 'Ticket started' : 'First ticket'),
      el(doc, 'p', 'folder-agent-card__next-ticket', ticket.title)
    );
  } else {
    card.append(markChatTarget(el(doc, 'p', 'folder-agent-card__chat-line', ticket.furtherLine)));
  }
  if (ticket.start || ticket.further) {
    const row = el(doc, 'div', 'folder-agent-card__actions');
    if (ticket.start)
      row.append(chatButton(doc, 'start_next', 'Start this ticket', true, onAction));
    if (ticket.further)
      row.append(chatButton(doc, 'look_further', ticket.furtherLabel, false, onAction));
    card.append(row);
  }
  return card;
}

function chatStepElement(doc, step, { onAction, state }, home) {
  // One decision, one guard: pressing any button quiets every button of the card.
  let card = null;
  const guarded = (id, button, extra) => {
    card?.querySelectorAll('button').forEach(other => {
      other.disabled = true;
    });
    return onAction?.(id, button, extra);
  };
  switch (step.kind) {
    case 'question':
      card = chatQuestionCard(doc, step, guarded);
      break;
    case 'learning':
      card = chatLearningCard(doc, step, guarded, home);
      break;
    case 'update':
      card = chatUpdateCard(doc, step, guarded);
      break;
    case 'goal':
      card = chatGoalCard(doc, step, guarded, state);
      break;
    default:
      card = chatTicketCard(doc, step, guarded);
  }
  if (step.details) card.append(chatDetails(doc, step.details, guarded, home, state));
  // While an answer is in flight a redrawn card must not offer another write.
  if (state?.pending === true)
    card.querySelectorAll('button').forEach(button => {
      button.disabled = true;
    });
  return card;
}

export function renderFolderAgentChatThread(
  view,
  doc = document,
  { onAction, error = '', fetchImpl = globalThis.fetch, state = null } = {}
) {
  const setup = chatSetupOf(view);
  if (!setup) return null;
  const stack = el(doc, 'div', 'folder-agent-chat-stack');
  const receipt = chatReceiptCard(doc, view, setup, { state, fetchImpl });
  stack.append(receipt);
  const home = view.setup?.receipt?.home?.route || '';
  const steps = chatFollowUp(view).cards;
  // A goal edit belongs to the goal on offer; once it is gone so is the draft.
  if (state && !steps.some(step => step.kind === 'goal')) state.goal = null;
  const cards = steps.map(step => chatStepElement(doc, step, { onAction, state }, home));
  cards.forEach(card => stack.append(card));
  if (error) {
    // The error stays with the decision it is about: the first card that asks
    // something, else the last card, else the receipt.
    const owner =
      cards.find(card => card.querySelector('button')) || cards[cards.length - 1] || receipt;
    const alert = el(doc, 'p', 'folder-agent-card__error', error);
    alert.setAttribute('role', 'alert');
    owner.append(alert);
  }
  // What a status change would say, for the drawer's one live region: the
  // reading's own line, never a count the owner was told earlier.
  stack.dataset.announce = steps.find(step => step.kind === 'learning')?.learning.line || '';
  // After an explicit answer the pressed control may be gone: focus goes back to
  // it if the answer failed and it is still there, else to the new card's heading.
  // Only an answer sets this, so a background redraw never moves focus.
  const focus = state?.focusAfter;
  if (focus && state.pending !== true) {
    state.focusAfter = null;
    const again = focus.failed
      ? cards
          .flatMap(card => card.querySelectorAll('button'))
          .find(
            button =>
              (button.dataset.chatControl === focus.action ||
                button.dataset.folderAgentAction === focus.action) &&
              !button.disabled
          )
      : null;
    // The newest card is the one the answer revealed: a result the owner has
    // already read can sit above it, and focus must not jump back up to that.
    const target =
      again ||
      cards
        .map(card => card.querySelector('[data-chat-target]'))
        .filter(Boolean)
        .at(-1) ||
      cards
        .map(card => card.querySelector('button'))
        .filter(Boolean)
        .at(-1);
    if (target) target.dataset.chatFocus = '';
  }
  return stack;
}

async function readJSON(response) {
  try {
    return await response.json();
  } catch (_) {
    return null;
  }
}

async function post(url, body, fetchImpl) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body || {})
  });
  return { ok: response.ok, status: response.status, payload: await readJSON(response) };
}

// chooseFolder asks the server to choose a folder ({chip}, {picker:true} or
// {selection_token}) and returns {card} or {cancelled} or {error}.
export async function chooseFolder(body, fetchImpl = globalThis.fetch) {
  const { ok, payload } = await post(`${FOLDER_AGENT_ENDPOINT}/choose`, body, fetchImpl);
  if (!ok) return { error: String(payload?.error || 'That folder could not be chosen.') };
  if (payload?.cancelled) return { cancelled: true };
  return { card: payload?.card || null };
}

export async function startFolderAgent(token, brief, fetchImpl = globalThis.fetch, hire) {
  const body = { choice_token: token, brief };
  if (hire) body.hire = hire;
  const { ok, payload } = await post(`${FOLDER_AGENT_ENDPOINT}/start`, body, fetchImpl);
  if (!ok) {
    return {
      error: String(payload?.error || 'The agent could not be started.'),
      duplicate: payload?.duplicate || null,
      repick: payload?.repair === 'choose_folder'
    };
  }
  return { view: payload?.folder_agent || null };
}

export async function fetchFolderAgent(workspaceID, fetchImpl = globalThis.fetch, link = '') {
  const response = await fetchImpl(folderRecordBase(workspaceID, link), {
    headers: { Accept: 'application/json' }
  });
  const payload = await readJSON(response);
  return response.ok ? payload?.folder_agent || null : null;
}

// A plugin's source link: a plain https URL only.
function safeSourceURL(value) {
  const url = String(value || '');
  return /^https:\/\/[^\s"'<>\\]+$/.test(url) ? url : '';
}

// HANDOFF_LABELS are a linked folder's main button when its plan does
// something other than a setup run (link-folder-look): each names its result
// (linked-folder-becomes-place PRD 7, 21, 30).
const HANDOFF_LABELS = {
  // With the plan that follows it in hand, one press does both, and the button
  // says what that plan's own button would.
  become: plan =>
    plan?.after
      ? folderAgentSetUpLabel(plan.after)
      : `Make it ${plan?.become?.workspace || 'this workspace'}'s work folder`,
  place: () => 'Create its own workspace…',
  filing: () => 'Review station build'
};

// folderAgentSetUpLabel is the primary button's words for a plan (PRD FR20):
// "Install plugins & set up" while the ticked steps install plugins, else
// "Set it up". Every surface that offers the action uses it.
export function folderAgentSetUpLabel(plan) {
  if (HANDOFF_LABELS[plan?.handoff]) return HANDOFF_LABELS[plan.handoff](plan);
  const n = plan?.installs?.length || 0;
  return n > 0 ? 'Install plugins & set up' : ACTION_LABELS.set_up;
}

function planView(plan) {
  return {
    handoff: String(plan.handoff || ''),
    digest: String(plan.digest || ''),
    assurance: String(plan.assurance || ''),
    runnable: Boolean(plan.runnable),
    unavailable: String(plan.unavailable || ''),
    selected: Array.isArray(plan.selected) ? plan.selected.map(String) : [],
    branches: Array.isArray(plan.branches) ? plan.branches : [],
    ruleChoices: Array.isArray(plan.rule_choices) ? plan.rule_choices : [],
    lines: (plan.lines || []).map(line => lineView(line)),
    // Who chose the steps: the agent, in its own words, or Ori's default.
    source: String(plan.source || 'default'),
    words: String(plan.words || ''),
    wordsRaw: String(plan.words_raw || ''),
    excluded: String(plan.excluded || ''),
    defaultReason: String(plan.default_reason || ''),
    reorderNote: String(plan.reorder_note || ''),
    // The plugins the ticked steps download and install, in run order: the
    // visible install block and whether the button promises installation.
    installs: (Array.isArray(plan.installs) ? plan.installs : [])
      .map(entry => ({
        step: String(entry?.step || ''),
        line: String(entry?.line || ''),
        name: String(entry?.name || ''),
        version: String(entry?.version || ''),
        publisher: String(entry?.publisher || ''),
        sourceLabel: String(entry?.source_label || ''),
        sourceURL: safeSourceURL(entry?.source_url),
        search: Boolean(entry?.search),
        marketplace: String(entry?.marketplace || ''),
        why: String(entry?.why || ''),
        appSentence: String(entry?.app_sentence || '')
      }))
      .filter(entry => entry.name && entry.step),
    // The agents the ticked steps will hire, by the name each is hired under,
    // what it does and the model it runs on; or one sentence when the host
    // cannot tell yet. The host decides both, the card only draws them.
    hires: (Array.isArray(plan.hires) ? plan.hires : [])
      .map(entry => ({
        step: String(entry?.step || ''),
        key: String(entry?.key || ''),
        roleID: String(entry?.role_id || ''),
        provider: String(entry?.provider || ''),
        modelID: String(entry?.model_id || ''),
        name: String(entry?.name || ''),
        job: String(entry?.job || ''),
        character: String(entry?.character || ''),
        model: String(entry?.model || ''),
        note: String(entry?.note || '')
      }))
      .filter(entry => entry.name),
    hiresNote: String(plan.hires_note || ''),
    hireModels: Array.isArray(plan.hire_models) ? plan.hire_models : [],
    // The other ways to set this folder up: steps that cannot run with a chosen
    // one, each with the host's line on what taking it gives up.
    alternatives: (Array.isArray(plan.alternatives) ? plan.alternatives : [])
      .map(alternative => ({
        step: String(alternative?.step || ''),
        title: String(alternative?.title || ''),
        tradeoff: String(alternative?.tradeoff || '')
      }))
      .filter(alternative => alternative.step && alternative.title),
    // Every step Ori offered, chosen or not; the owner can tick any of them.
    steps: (Array.isArray(plan.steps) ? plan.steps : [])
      .map(step => ({
        handle: String(step.handle || ''),
        kind: String(step.kind || ''),
        name: String(step.name || ''),
        title: String(step.title || ''),
        why: String(step.why || ''),
        label: String(step.label || ''),
        chosen: Boolean(step.chosen),
        // In Ori's own plan for the folder, whoever chose the steps shown.
        isDefault: Boolean(step.default),
        excludes: String(step.excludes || ''),
        excludesAlso: (Array.isArray(step.excludes_also) ? step.excludes_also : []).map(String),
        // What the step makes of the folder in a few words, and what taking it
        // gives up: the shape choice shows the first and keeps the second as
        // its description.
        gist: String(step.gist || ''),
        tradeoff: String(step.tradeoff || '')
      }))
      .filter(step => step.handle),
    // The host's one line on why a linked folder of many projects gets a place
    // (linked-folder-becomes-place PRD 31), shown whoever chose the steps.
    placeReason: String(plan.place_reason || ''),
    // What becoming changes while it is offered: the workspace the button
    // names, and the rename tick under the step.
    become: plan.become
      ? {
          workspace: String(plan.become.workspace || ''),
          renameTo: String(plan.become.rename_to || ''),
          managerFrom: String(plan.become.manager_from || ''),
          managerTo: String(plan.become.manager_to || ''),
          lead: String(plan.become.lead || ''),
          writable: Boolean(plan.become.writable)
        }
      : null,
    // The place, drawn: the folder and its projects, and where they go.
    picture: plan.picture?.folder
      ? {
          folder: String(plan.picture.folder),
          count: Math.max(0, Number(plan.picture.count) || 0),
          noun: String(plan.picture.noun || 'projects'),
          workspace: String(plan.picture.workspace || ''),
          becomes: Boolean(plan.picture.becomes),
          newName: String(plan.picture.new_name || plan.picture.folder)
        }
      : null,
    // A Home's shelf, drawn: the Home, the folder on it and its projects.
    shelf: plan.shelf?.home
      ? {
          home: String(plan.shelf.home),
          folder: String(plan.shelf.folder || ''),
          count: Math.max(0, Number(plan.shelf.count) || 0),
          noun: String(plan.shelf.noun || 'projects'),
          isNew: Boolean(plan.shelf.new)
        }
      : null,
    // The plan Set it up runs once a linked folder is the workspace's work
    // folder: shown with the become step as one plan, confirmed by one press.
    after: plan.after && typeof plan.after === 'object' ? planView(plan.after) : null
  };
}

// fetchFolderAgentPlan asks for the plan of a selection of optional tools.
export async function fetchFolderAgentPlan(
  workspaceID,
  selected,
  fetchImpl = globalThis.fetch,
  hireEdits,
  link = '',
  // after: the plan that follows a linked folder becoming the work folder,
  // with the names the rename tick gives.
  { after = false, rename = false } = {}
) {
  if (!workspaceID || typeof fetchImpl !== 'function') return null;
  try {
    const { ok, payload } = await post(
      `${folderRecordBase(workspaceID, link)}/plan`,
      {
        selected,
        ...(hireEdits && Object.keys(hireEdits).length ? { hire_edits: hireEdits } : {}),
        ...(after ? { after: true, rename: Boolean(rename) } : {})
      },
      fetchImpl
    );
    return ok && payload?.plan ? planView(payload.plan) : null;
  } catch (_) {
    return null;
  }
}

export async function listFolderAgents(fetchImpl = globalThis.fetch) {
  try {
    const response = await fetchImpl(FOLDER_AGENT_ENDPOINT, {
      headers: { Accept: 'application/json' }
    });
    const payload = await readJSON(response);
    return response.ok && Array.isArray(payload?.folder_agents) ? payload.folder_agents : [];
  } catch (_) {
    return [];
  }
}

// postFolderAgentAction sends Set it up (with the plan digest the card
// showed), Keep or a look (look_further, whatever its button is named), and
// returns {view} or {error}.
export async function postFolderAgentAction(
  view,
  action,
  fetchImpl = globalThis.fetch,
  extra = {}
) {
  const url = folderAgentActionPath(view?.workspaceID, action, view?.link || '');
  if (!url) return { error: 'That action is not available.' };
  let body = extra;
  if (action === 'set_up')
    body = {
      plan_digest: view.plan?.digest || '',
      hire_faces: Object.fromEntries(
        (view.plan?.hires || []).map(entry => [entry.key || entry.name, entry.character || ''])
      ),
      ...hireDraftPayload(view.hireDrafts, view.plan?.selected),
      ...extra
    };
  else if (action === 'use_goal') {
    const goal = String(extra?.goal || '').trim();
    body = goal ? { answer: 'use', goal } : { answer: 'use' };
  } else if (action === 'dismiss_goal') body = { answer: 'dismiss' };
  else if (action === 'learn_songs') body = { answer: 'learn' };
  else if (action === 'dismiss_songs') body = { answer: 'dismiss' };
  else if (action === 'retry_songs') body = { answer: 'retry' };
  else if (action === 'premise_confirm') body = { answer: 'confirmed' };
  else if (action === 'premise_other') body = { answer: 'something_else' };
  const { ok, payload } = await post(url, body, fetchImpl);
  if (!ok) {
    let refused = payload?.folder_agent || null;
    // A plan that changed after it was shown (an agent took a name, a model was
    // set) is redrawn on the owner's own choice of steps, not on Ori's default
    // for the folder, so what changed is on the card to read before they press
    // again. The server's own view stands if the re-plan cannot be had.
    if (payload?.plan_changed && action === 'set_up' && refused && Array.isArray(extra?.selected)) {
      try {
        const again = await post(
          `${folderAgentRecordPath(view)}/plan`,
          {
            selected: extra.selected,
            ...(body.hire_edits ? { hire_edits: body.hire_edits } : {})
          },
          fetchImpl
        );
        if (again.ok && again.payload?.plan) refused = { ...refused, plan: again.payload.plan };
      } catch (_) {
        // keep the server's view
      }
    }
    if (refused?.plan?.hires && body?.hire_faces) {
      refused.plan.hires = refused.plan.hires.map(entry =>
        Object.hasOwn(body.hire_faces, entry.key || entry.name)
          ? { ...entry, character: String(body.hire_faces[entry.key || entry.name] || '') }
          : entry
      );
    }
    if (refused && view.hireFaces instanceof Map) refused.hireFaces = view.hireFaces;
    if (refused && view.hireDrafts instanceof Map) refused.hireDrafts = view.hireDrafts;
    return { error: String(payload?.error || 'That did not go through.'), view: refused };
  }
  // Home's map follows: a Set it up can turn a tile into a district or move
  // it into a Home.
  globalThis.window?.dispatchEvent?.(
    new globalThis.CustomEvent('ori:folder-agent-changed', {
      detail: { workspaceID: view.workspaceID, action }
    })
  );
  return { view: payload?.folder_agent || null };
}

// setupFinished says whether next ends the run previous was in: the place is
// set up and every step is done. A run that stopped is not finished.
export function setupFinished(previous, next) {
  return (
    previous?.state === 'setting_up' && next?.state === 'set_up' && next?.setup?.status === 'done'
  );
}

// landingOf keeps a server landing only when it is one of the app's own
// workspace pages, with the Home's name for the "Opening …" line.
function landingOf(raw) {
  const route = String(raw?.route || '');
  if (!route.startsWith('/workspaces/')) return null;
  return { route, name: String(raw?.name || '').trim() };
}

// folderAgentDestination is where a run the user watched goes once it
// finished: the Home's Map with its projects sheet when the run included the
// Home step (the server's landing), else the folder's own workspace. Every
// follower (the card's loop, Needs you, the Create Workspace pane, the map's
// balloons and the Home drawer) goes through openFolderAgentPlace, which asks
// this, so they all land the same way. Takes a report view or a raw view.
export function folderAgentDestination(view) {
  const landing = view?.landing ? landingOf(view.landing) : null;
  const folder = String(view?.workspace || view?.workspace_name || view?.folder_name || '');
  if (landing) return { route: landing.route, name: landing.name || folder, landing: true };
  return { route: String(view?.route || ''), name: folder, landing: false };
}

// folderAgentOpeningLine is the line a follower shows while it leaves for the
// destination: "Opening Music Production Home…" (PRD FR8).
export function folderAgentOpeningLine(view) {
  const name = folderAgentDestination(view).name;
  return name ? `Opening ${name}…` : 'Opening…';
}

// openFolderAgentPlace takes the user where a run they watched has set up
// (folderAgentDestination: the Home it joined, or the folder's workspace). The
// beat before leaving lets the finished list be seen. navigate is the page's
// own way there; the default is the link's. Returns whether it will go.
// On Home it also waits for the map behind the card to finish building the
// place, or one second, whichever is first (PRD FR20).
export function openFolderAgentPlace(
  view,
  { navigate, delayMs = 900, motion = globalThis.window?.OriWorkspaceMap } = {}
) {
  const route = folderAgentDestination(view).route;
  if (!route) return false;
  const go =
    typeof navigate === 'function' ? navigate : target => globalThis.location?.assign?.(target);
  const settled =
    typeof motion?.whenMotionSettled === 'function' ? motion.whenMotionSettled(1000) : null;
  if (!settled && delayMs <= 0) {
    go(route);
    return true;
  }
  const beat = new Promise(resolve => (delayMs > 0 ? setTimeout(resolve, delayMs) : resolve()));
  Promise.all([beat, settled ? settled.catch(() => {}) : null]).then(() => go(route));
  return true;
}

// The lines whose finish changes what Home's map draws: a Home created, the
// workspace placed, the folder turned into a group, a member made or moved in.
const PLACEMENT_LINE_KINDS = new Set(['home', 'place', 'promote', 'member', 'existing_member']);

// placementLinesDone says whether next shows a placement line done that was
// not done in previous.
export function placementLinesDone(previous, next) {
  const before = new Map((previous?.setup?.lines || []).map(line => [line.name, line.state]));
  return (next?.setup?.lines || []).some(
    line =>
      PLACEMENT_LINE_KINDS.has(line.kind) &&
      line.state === 'done' &&
      before.get(line.name) !== 'done'
  );
}

// notifyPlacement tells Home's map to build the place when a poll shows a
// placement line newly done. Every follower of a run calls it with each pair
// of views (this module's own loop and the Home drawer's), before it opens
// the place, so the map is already expecting its motion. Returns whether it
// fired.
export function notifyPlacement(previous, next) {
  if (!placementLinesDone(previous, next)) return false;
  globalThis.window?.dispatchEvent?.(
    new globalThis.CustomEvent('ori:folder-agent-changed', {
      detail: { workspaceID: String(next?.workspace_id || ''), placement: true }
    })
  );
  return true;
}

// folderAgentLive says the agent is working in the background and a card should
// keep following it: looking, setting up, or reading the songs after "Learn
// them". Takes the server's view.
export function folderAgentLive(view) {
  return view?.state === 'looking' || view?.state === 'setting_up' || folderAgentReading(view);
}

// folderAgentReading says the agent is still on the songs: reading them, or
// writing up what it learned. Takes the server's view.
export function folderAgentReading(view) {
  return view?.learning?.status === 'running' || view?.learning?.status === 'summarizing';
}

// Drop stale progress and actions on a refused status read. Keep only the
// identity needed to replace the card in its original conversation.
export function unavailableFolderStatus(current) {
  const ref = chatRefOf(current);
  return {
    workspace_id: current.workspace_id,
    state: 'status_unavailable',
    ...(ref && { chat: { session_id: ref.sessionID, message_id: ref.messageID } })
  };
}

// followFolderAgent polls one folder agent while it looks, sets up or reads the
// songs, and hands each fresh view to onView(next, finished), finished marking
// the end of a run it watched. Returns a stop function.
export function followFolderAgent(
  view,
  { fetchImpl = globalThis.fetch, isActive = () => true, pollMs = 1500, onView } = {}
) {
  let timer = 0;
  let current = view;
  let stopped = false;
  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = 0;
  };
  const tick = () => {
    if (stopped || !current?.workspace_id || !folderAgentLive(current)) return;
    timer = setTimeout(async () => {
      timer = 0;
      if (!isActive()) return;
      const next = await fetchFolderAgent(
        current.workspace_id,
        fetchImpl,
        current.link || ''
      ).catch(() => null);
      if (stopped || !isActive()) return;
      if (
        !next ||
        next.workspace_id !== current.workspace_id ||
        (next.link || '') !== (current.link || '')
      ) {
        onView?.(unavailableFolderStatus(current), false);
        return;
      }
      const finished = setupFinished(current, next);
      // Home's map builds the place behind the card as it is made: it
      // refreshes, animated, on placement lines only, never on every poll.
      notifyPlacement(current, next);
      current = next;
      onView?.(next, finished);
      tick();
    }, pollMs);
  };
  tick();
  return stop;
}

// Each Needs you host's follows, by workspace: a look or a run in progress is
// polled until it is final, across the list's redraws.
const reportFollows = new WeakMap();
const workspacePermissionWatches = new WeakMap();

export function unmountWorkspaceFolderAgent(host) {
  workspacePermissionWatches.get(host)?.();
  workspacePermissionWatches.delete(host);
}

// mountFolderAgentReports draws every folder agent report among Today items
// into host, wiring the actions. onDone runs after an action posted and when
// a followed look or run ends. A run watched to its end opens the place.
export function mountFolderAgentReports(
  host,
  items,
  { doc = document, onDone, fetchImpl, pollMs, navigate, openDelayMs } = {}
) {
  if (!host) return 0;
  const fetcher = fetchImpl || globalThis.fetch;
  const entries = (Array.isArray(items) ? items : [])
    .filter(item => item?.kind === FOLDER_AGENT_REPORT_KIND)
    .map(item => ({ raw: item.folder_agent, view: folderAgentNeedsView(item) }))
    .filter(entry => entry.view);
  let follows = reportFollows.get(host);
  if (!follows) {
    follows = new Map();
    reportFollows.set(host, follows);
  }
  // replaceCard swaps one workspace's card in place, wherever the list put it.
  const replaceCard = (workspaceID, card) => {
    const current = Array.from(host.children || []).find(
      node => node?.dataset?.workspaceId === workspaceID
    );
    if (current) current.replaceWith(card);
  };
  const draw = (view, error = '', opening = false) =>
    renderFolderAgentReport(view, doc, {
      error,
      opening,
      onAction: async (action, button, extra) => {
        button.disabled = true;
        const result = await postFolderAgentAction(view, action, fetcher, extra);
        if (result.error) {
          const next = result.view ? folderAgentReportView(result.view) : view;
          const card = draw(next, result.error);
          button.closest?.('.folder-agent-card')?.replaceWith?.(card);
          return;
        }
        // Set it up starts a run: the card follows it here until it ends.
        if (result.view) {
          replaceCard(view.workspaceID, draw(folderAgentReportView(result.view)));
          follow(result.view);
        }
        onDone?.();
      }
    });
  const follow = raw => {
    const id = String(raw?.workspace_id || '');
    if (!id) return;
    follows.get(id)?.();
    follows.delete(id);
    if (!folderAgentLive(raw)) return;
    const options = {
      fetchImpl: fetcher,
      isActive: () => host.isConnected !== false,
      onView: (next, finished) => {
        let opening = false;
        if (finished) {
          const open = { navigate };
          if (openDelayMs !== undefined) open.delayMs = openDelayMs;
          opening = openFolderAgentPlace(next, open);
        }
        replaceCard(id, draw(folderAgentReportView(next), '', opening));
        if (folderAgentLive(next)) return;
        follows.delete(id);
        // The list's counts follow, unless the page is about to leave.
        if (!opening && next.state !== 'status_unavailable') onDone?.();
      }
    };
    if (pollMs) options.pollMs = pollMs;
    follows.set(id, followFolderAgent(raw, options));
  };
  // A listed agent's follow restarts from the list's own view, so a redraw
  // never doubles one. A run that left the list (Today shows it among the
  // working) is still followed to its end: the place opens all the same.
  host.replaceChildren(...entries.map(entry => draw(entry.view)));
  entries.forEach(entry => follow(entry.raw));
  return entries.length;
}

// mountWorkspaceFolderAgent shows a folder workspace's own report on its
// page: the receipt while the agent looks (polled), then the report and its
// actions. A run watched to its end opens the place (openPlace), the way the
// card's link would; navigate is the page's own way there. A workspace not
// started from a folder leaves the host hidden.
export async function mountWorkspaceFolderAgent(
  host,
  workspaceID,
  {
    doc = document,
    fetchImpl = globalThis.fetch,
    isActive = () => true,
    pollMs = 1500,
    openPlace = true,
    navigate,
    openDelayMs,
    presenter,
    // onOwnPage: the host is on this workspace's own page, where the card
    // offers no "Open" of the workspace it is already in
    // (linked-folder-becomes-place PRD 34). A run watched to its end still
    // opens the place.
    onOwnPage = false
  } = {}
) {
  if (!host || !workspaceID) return null;
  workspacePermissionWatches.get(host)?.();
  let raw;
  try {
    raw = await fetchFolderAgent(workspaceID, fetchImpl);
  } catch (_) {
    raw = null;
  }
  if (!isActive()) return null;
  if (!raw) {
    host.hidden = true;
    presenter?.present(null);
    return null;
  }
  // previous and followed feed the map presenter's auto-open rule: what the
  // last view said, and whether the owner acted on this page.
  let previous = null;
  let followed = false;
  // The look's report reaches the Commander's conversation a moment after the
  // view says "reported" (workspace chat sync): until the view names a message
  // newer than the one current while the agent looked, ask again a few times.
  let lookMessage = null;
  let chatRetries = 0;
  const awaitChat = current => {
    const state = String(current?.state || '');
    const id = String(current?.chat?.message_id || '');
    if (state === 'looking') {
      lookMessage = id;
      chatRetries = 0;
      return;
    }
    if (lookMessage === null || (state !== 'reported' && state !== 'failed')) return;
    if ((id && id !== lookMessage) || chatRetries >= CHAT_RETRIES) {
      lookMessage = null;
      return;
    }
    chatRetries += 1;
    setTimeout(async () => {
      if (!isActive() || lookMessage === null) return;
      let next = null;
      try {
        next = await fetchFolderAgent(workspaceID, fetchImpl);
      } catch (_) {
        next = null;
      }
      if (next && isActive()) draw(next);
      else lookMessage = null;
    }, pollMs);
  };
  let latestRaw = raw;
  // What the owner opened in the drawer's cards, kept across the page's redraws,
  // and whether an answer is in flight (a redrawn card must not offer another).
  const chatState = {
    messageID: '',
    open: new Set(),
    pending: false,
    goal: null,
    focusAfter: null
  };
  let acting = false;
  // refreshRun asks for the run again a few times; null when it cannot be had.
  const refreshRun = async () => {
    for (let attempt = 0; attempt <= CHAT_RETRIES; attempt += 1) {
      const fresh = await fetchFolderAgent(workspaceID, fetchImpl).catch(() => null);
      if (fresh || !isActive()) return fresh;
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
    return null;
  };
  // A reply that arrives late (a poll that began before an answer, an answer
  // for a report since replaced) must not draw over what is newer. Views are
  // ordered by the record's own updated_at, which every write moves forward;
  // an equal one still draws (the offer also depends on state outside the
  // record). Another workspace's view is never drawn here.
  const staleView = next => {
    if (!next || !latestRaw || next === latestRaw) return false;
    if (next.workspace_id && String(next.workspace_id) !== String(workspaceID)) return true;
    const drawn = Date.parse(latestRaw.updated_at);
    const incoming = Date.parse(next.updated_at);
    return Number.isFinite(drawn) && Number.isFinite(incoming) && incoming < drawn;
  };
  const draw = (current, error = '', opening = false) => {
    if (staleView(current)) return;
    latestRaw = current;
    const view = folderAgentReportView(current);
    if (onOwnPage && view && view.workspaceID === workspaceID) view.route = '';
    const onAction = async (action, button, extra) => {
      // One write at a time for the workspace: a second press while one is in
      // flight (a double click, or a card redrawn under the first) is dropped.
      if (acting) return;
      acting = true;
      chatState.pending = true;
      if (button) button.disabled = true;
      if (action === 'set_up' || action === 'look_further' || action === 'start_next')
        followed = true;
      let result;
      try {
        result = await postFolderAgentAction(view, action, fetchImpl, extra);
      } catch (_) {
        result = { error: 'That did not go through.' };
      }
      // A refusal that carried no view leaves it unknown whether the server
      // recorded the answer. Ask what it holds before offering another write, so
      // a repeat press cannot answer twice.
      let next = result.view || null;
      if (!next && result.error) next = await refreshRun();
      if (!isActive()) {
        acting = false;
        return;
      }
      acting = false;
      // Still unknown: keep the controls quiet rather than offer a blind write.
      chatState.pending = !next && Boolean(result.error);
      const error =
        chatState.pending && result.error
          ? `${result.error} Reload to see where this stands.`
          : result.error || '';
      // The answer is explicit, so focus may follow it (see the thread renderer).
      chatState.focusAfter = { action, failed: Boolean(result.error) };
      draw(next || latestRaw, error);
      follow(latestRaw);
    };
    // What the owner opened inside the drawer's cards belongs to one report: a
    // newer report starts closed again.
    const messageID = String(current?.chat?.message_id || '');
    if (messageID !== chatState.messageID) {
      chatState.messageID = messageID;
      chatState.open.clear();
    }
    // The drawer asks for the chat presentation by name; the Map's balloon and
    // the page ask for the one card, which is also what the drawer gets for a
    // report that is not a completed music setup.
    const card = (compact, { presentation } = {}) =>
      (presentation === 'chat' &&
        renderFolderAgentChatThread(view, doc, {
          error,
          onAction,
          fetchImpl,
          state: chatState
        })) ||
      renderFolderAgentReport(view, doc, { error, opening, onAction, compact });
    // The drawer draws the same report under its message in the Commander's
    // conversation (workspace chat sync).
    publishFolderAgentChat({ workspaceID: view.workspaceID, raw: current, card, error });
    host.hidden = false;
    // A presenter (the Map tab's Commander) may draw the card in its balloon
    // and shrink this host to one line; otherwise the full card shows here.
    const shown = presenter?.present({
      view,
      raw: current,
      previous,
      followed,
      error,
      opening,
      host,
      doc,
      card
    });
    if (!shown) host.replaceChildren(card(false));
    previous = view;
    awaitChat(current);
  };
  let stop = () => {};
  const follow = current => {
    stop();
    stop = followFolderAgent(current, {
      fetchImpl,
      isActive,
      pollMs,
      onView: (next, finished) => {
        // A fresh view from the server settles an answer whose outcome was unknown.
        if (!acting) chatState.pending = false;
        let opening = false;
        if (finished && openPlace && !next.filing_recommendation_done) {
          const open = { navigate };
          if (openDelayMs !== undefined) open.delayMs = openDelayMs;
          opening = openFolderAgentPlace(next, open);
        }
        draw(next, '', opening);
      }
    });
  };
  draw(raw);
  follow(raw);
  // The install finishes before consent. Follow only an actual saved-grant
  // transition, not every scan/count notification, to refresh the banner.
  let stopped = false;
  let checking = false;
  const permissionChanged = async event => {
    const state = event.detail?.state?.actionState;
    if (
      stopped ||
      checking ||
      !isActive() ||
      host.isConnected === false ||
      state?.workspaceId !== workspaceID ||
      state.status?.state !== 'ready' ||
      latestRaw?.setup?.status !== 'done' ||
      !latestRaw?.plan?.steps?.some(step => step.kind === 'file_curator' && step.chosen) ||
      state.configured === !latestRaw.filing_permission_required
    )
      return;
    checking = true;
    try {
      const next = await fetchFolderAgent(workspaceID, fetchImpl).catch(() => null);
      if (next && !stopped && isActive()) draw(next);
    } finally {
      checking = false;
    }
  };
  const documentsChanged = async event => {
    if (event.detail?.workspaceID !== workspaceID || !latestRaw?.documents_first_look) return;
    const before = latestRaw;
    const next = await fetchFolderAgent(workspaceID, fetchImpl).catch(() => null);
    if (next && !stopped && isActive() && latestRaw === before) draw(next);
  };
  doc.addEventListener?.('ori:documents-look-changed', documentsChanged);
  doc.addEventListener?.('ori:file-janitor-changed', permissionChanged);
  workspacePermissionWatches.set(host, () => {
    stop();
    stopped = true;
    doc.removeEventListener?.('ori:documents-look-changed', documentsChanged);
    doc.removeEventListener?.('ori:file-janitor-changed', permissionChanged);
  });
  return raw;
}

// mountFolderAgentChoice is the whole card for an entry that is not Home's
// conversation (Create Workspace's pane): the server chooses the folder from
// body ({chip}, {picker:true} or {selection_token}), the card asks what the
// agent should do, Start creates it, and the receipt then follows the look in
// the same host. Resolves to {card} once the card is shown, {cancelled} for a
// closed dialog, or {error} with the server's sentence; nothing is drawn for
// the last two. onStarted(view) runs once Start succeeds. A run watched to its
// end opens the place unless openPlace is false; navigate is the page's way.
export async function mountFolderAgentChoice(
  host,
  body,
  {
    doc = document,
    fetchImpl = globalThis.fetch,
    isActive = () => true,
    onStarted,
    onStarting,
    chooseLocation,
    chooseCopy,
    initialCard = null,
    pollMs,
    openPlace,
    navigate,
    openDelayMs
  } = {}
) {
  if (!host) return { error: 'That folder could not be chosen.' };
  let chosen;
  try {
    chosen = initialCard ? { card: initialCard } : await chooseFolder(body, fetchImpl);
  } catch (_) {
    chosen = { error: 'That folder could not be chosen right now.' };
  }
  if (!isActive()) return { cancelled: true };
  if (chosen.error || chosen.cancelled || !chosen.card) {
    return chosen.error ? { error: chosen.error } : { cancelled: true };
  }
  const card = folderAgentCardView(chosen.card);
  if (chooseLocation) {
    card.action = card.actionExisting = 'Choose map location';
    card.note =
      'Preview the building on the map. Confirm an open spot to hire or assign your agent and build there.';
  }
  let busy = false;
  const draw = (error = '', duplicate = null) => {
    host.hidden = false;
    host.replaceChildren(renderFolderAgentCard(card, doc, { error, onStart }));
    if (chooseCopy) {
      const choices = el(doc, 'div', 'workspace-project-choice-options');
      const keep = el(doc, 'button', 'modern-btn modern-btn-secondary', 'Use folder where it is');
      const copy = el(
        doc,
        'button',
        'modern-btn modern-btn-secondary',
        'Create workspace and copy folder'
      );
      keep.type = copy.type = 'button';
      keep.onclick = () => host.querySelector('textarea')?.focus();
      copy.onclick = () => {
        if (!busy && isActive()) chooseCopy(card);
      };
      choices.append(keep, copy);
      host.prepend(choices);
    }
    if (duplicate?.route?.startsWith('/workspaces/') && !duplicate.route.includes('\\')) {
      const open = el(doc, 'a', 'folder-agent-card__open', 'Open it');
      open.href = duplicate.route;
      host.append(open);
    }
  };
  const onStart = (brief, button, hire) => {
    const confirm = () => start(brief, button, hire);
    if (chooseLocation) return chooseLocation(card.folder, hire, confirm);
    return confirm();
  };
  const start = async (brief, button, hire) => {
    if (busy || !isActive() || button?.isConnected === false) return;
    busy = true;
    onStarting?.(true);
    if (button) button.disabled = true;
    let result;
    try {
      result = await startFolderAgent(card.token, brief, fetchImpl, hire);
    } catch (_) {
      result = { error: 'The agent could not be started right now.' };
    }
    onStarting?.(false);
    if (!isActive()) return;
    if (result.error || !result.view?.workspace_id) {
      busy = false;
      card.brief = brief;
      const error = result.error || 'The agent could not be started right now.';
      draw(error, result.duplicate);
      return;
    }
    // Placement owns the receipt and announcement after it saves the position.
    // Keep this successful choice latched even if layout persistence fails.
    if (chooseLocation) return result.view;
    onStarted?.(result.view);
    const options = { doc, fetchImpl, isActive, navigate };
    if (pollMs) options.pollMs = pollMs;
    if (openPlace !== undefined) options.openPlace = openPlace;
    if (openDelayMs !== undefined) options.openDelayMs = openDelayMs;
    await mountWorkspaceFolderAgent(host, result.view.workspace_id, options);
  };
  draw();
  return { card };
}

if (typeof window !== 'undefined') {
  window.FolderAgentCard = {
    savedReviews: (doc, id) =>
      documentsOrganizationOffer(
        doc,
        `${FOLDER_AGENT_ENDPOINT}/${encodeURIComponent(id)}`,
        window.fetch.bind(window),
        window.location.pathname,
        'Earlier Documents reviews',
        true
      ),
    folderAgentReportView,
    folderAgentTileLine,
    listFolderAgents,
    mountFolderAgentChoice,
    mountFolderAgentReports
  };
}
