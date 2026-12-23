/*
 * hq-labels.js — the plain names the Personal HQ Details page uses.
 *
 * Everything the HQ branch of workspace-command.js renders, in visible text or
 * in an aria-label, takes its words from here. The rest of the Command view
 * still speaks its tactical vocabulary (Outpost, Commander, Garrison, ...);
 * keeping the HQ words in one map means that vocabulary can later be offered
 * back as an optional skin without hunting through the renderer.
 *
 * Pure: no DOM. The work words come from work-labels.js, the one vocabulary
 * every branch of the Command view shares.
 */

import { WORK_LABELS } from './work-labels.js';

export const HQ_LABELS = Object.freeze({
  // People
  lead: 'Lead',
  team: 'Team',
  // The product calls work a ticket, never a task (PRD 760 FR-3), and the
  // agent's action is the existing "Give work" flow; the keys keep the PRD's
  // working names.
  giveTask: WORK_LABELS.giveWork,

  // Work
  tasks: WORK_LABELS.tickets,
  openTasks: WORK_LABELS.openTickets,
  backlog: WORK_LABELS.backlog,
  workspaceNotes: 'Workspace notes',
  sessions: 'Sessions',
  files: 'Files',

  // Page structure
  yourHQ: 'Your HQ',
  setup: 'Setup',
  stations: 'Stations',
  needsYou: 'Needs you',
  ticket: WORK_LABELS.ticket,
  anAgent: 'An agent',
  answer: 'Answer',
  review: 'Review',
  ticketWaiting: '{agent} is waiting on you{title}.',
  ticketReadyForReview: 'Ready for review: {title}.',
  followUps: 'Follow-ups',
  notes: 'Notes',
  goal: 'Goal',
  portability: 'Portability',
  moreViews: 'More views',
  showAll: 'Show all',
  nothingNeedsYou: 'Nothing needs you right now.',

  // Setup rows
  linkedFolders: 'Linked folders',
  schedules: 'Schedules',
  tools: 'Tools',
  capabilities: 'Capabilities',
  triggers: 'Triggers and automation',

  // The Map (PRD 767): the Flow arrangement's lanes and nodes, the
  // arrangement switch, and the belt's plain names.
  mapArrangement: 'Map arrangement',
  flow: 'Flow',
  grounds: 'Grounds',
  whatOriReads: 'What Ori reads',
  yourLeadAgent: 'Your lead agent',
  whatNeedsYou: 'What needs you',
  email: 'Email',
  calendar: 'Calendar',
  contacts: 'Contacts',
  memory: 'Agent memory',
  otherWorkspaces: 'Other workspaces',
  todaysBrief: "Today's brief",
  waitingOnYou: 'Waiting on you',
  specialists: 'Specialists',
  noSpecialists: 'No specialists yet',
  workspaceGoal: 'Workspace goal',
  inventory: 'Inventory',
  // "New task" in the PRD; work is a ticket on the HQ page.
  newTask: WORK_LABELS.newTicket,

  // The Quests panel: the same list as Home's Quests button, opened from the
  // HQ header (quests-one-list FR19-FR21). Existing surfaces own every action.
  // "Quests" names the list; a single one is a "quest" or its title, never
  // "Quest" alone (FR27).
  firstVisitTitle: 'Quests',
  firstVisitHeading: 'What would you like to do next?',
  firstVisitLead: 'Pick one whenever it feels useful.',
  firstVisitReopen: 'Come back anytime: open {title} at the top of Personal HQ.',
  firstVisitClose: 'Close Quests',
  firstNoteTitle: 'Save an idea',
  firstNoteHint: 'A quick note in your Inbox.',
  firstNoteDone: 'Your first note is in your Inbox.',
  firstNotesSetupTitle: 'Set up your notes',
  firstNotesSetupHint: 'Plain Markdown, in a folder you own.',
  firstNotesOwnVault: 'Your own vault is connected. Ori does not write there.',
  firstBriefTitle: 'Read your Daily Brief',
  firstBriefHint: 'A little perspective on your day.',
  firstBriefDone: 'Your first brief is ready.',
  firstFolderTitle: 'Explore a folder with Ori',
  firstFolderHint: 'On Home, choose Add folder to review Documents.',
  firstFolderChoose: 'Choose another folder',
  firstFolderDocuments: 'Create a workspace from Documents',
  firstFolderDone: 'Your folder is on the map.',
  firstVisitHide: 'Hide suggestions',
  firstVisitCompleted: 'Completed',
  firstVisitSkipped: 'Skipped',
  firstVisitLoading: 'Loading quests…',
  // Where a quest pressed on HQ leads, when that is not HQ itself (FR21).
  questOnHomeFolder: 'On Home, choose Add folder.',
  questOnHome: 'Opens on Home.',
  firstVisitLoadError: 'Your progress could not be loaded. Try again.',
  firstVisitRetry: 'Try again',
  firstNoteEmpty: 'Write something to save, or go back.',
  firstNoteChanged:
    'Your Notes connection changed or is not writable. Your draft is still here; check Notes before saving.',
  firstNoteUncertain:
    'Ori could not confirm the note was saved. Save again: the same note is never saved twice.',
  firstNoteError: 'Ori could not save the note. Your text is still here.',
  firstNoteReceiptError:
    'Ori could not confirm the saved note. Retry the same save; your draft is still here.',
  firstVisitFinishError: 'Your suggestions could not be dismissed. Try again.',
  // First-visit tips: one sentence per part, in the assistant's voice. A tip says
  // what the part is, never its state ("All clear", "being prepared"): the card
  // already shows that. The Email and Calendar sentences are for a part that is
  // not set up; a connected one has nothing to explain here.
  tipWatchtower: 'Watches your other workspaces and tells you when one needs you.',
  tipDailyBrief: 'A short read of your day, on the schedule you chose.',
  tipMemory: 'Decisions, preferences, and rules agents should follow in this workspace.',
  tipNotesCreated:
    'A folder you own. I write there, you edit, and I never read your own notes back.',
  tipNotesOwn: 'Your own vault. I read it and never write there.',
  tipNotesUnset: 'Off for now. Set it up and I keep what I learn in plain Markdown you own.',
  tipEmail: 'Off for now. Set it up and your brief shows what is waiting on you.',
  tipCalendar: "Off for now. Connect it and your brief prepares you for today's meetings.",
  tipContacts: 'Off for now. Connect Beeper here to keep in touch with the people you talk to.',
  tipNeedsYou: 'Anything waiting on your answer or review lands here.',
  tipFollowUps: 'Replies and promises to keep. I collect them so nothing slips.',
  tipTickets: 'Work handed to an agent. Open one to run it or review it.',
  tipMapHint: "Point at any part of the map and I'll tell you what it does.",
  // The assistant's greeting in the drawer on a first visit (host-written, no
  // model call). Line 2 and 4 name the parts that run and the parts that are off.
  greetingTitle: 'Your HQ is ready.',
  greetingRunningMany: '{names} are already running.',
  greetingRunningOne: '{name} is already running.',
  greetingPoint: "Point at one on the page and I'll tell you what it does.",
  greetingOffMany: '{names} are off until you set them up.',
  greetingOffOne: '{name} is off until you set it up.',
  greetingAsk: 'Where would you like to start?',
  greetingFooter: 'Or just ask me. These stay under Quests.',
  tipWhatIs: 'What is {part}?',
  tipMapHintClose: 'Close',
  tipMapHintCloseName: 'Close the hint',

  more: 'More',
  moreCount: 'and {count} more',
  stationsUnused: 'Not in use yet',
  stationsUnusedHint: 'Set them up when you want them.',

  // Station state words
  notSetUp: 'Not set up',
  ready: 'Ready',
  running: 'Running',
  error: 'Error'
});

/**
 * The tactical words the HQ page must never show. The tests and the a11y spec
 * assert against this list, so it is the one place to extend.
 */
export const TACTICAL_TERMS = Object.freeze([
  'Outpost',
  'Commander',
  'Garrison',
  'Quest Board',
  'Loadout',
  'Keeper'
]);

/**
 * The header's one-word portability state, from WorkspaceContinuity's
 * describeStatus view. Never a timestamp: the full status stays in the rail's
 * Portability row (PRD 766 FR5). '' while the status is unknown.
 */
export function portabilityWord(view) {
  if (!view || !view.state) return '';
  if (view.imported && !view.backgroundAllowed) return 'Imported · routines off';
  switch (view.state) {
    case 'ready':
      return view.imported ? 'Imported · ready to move' : 'Ready to move';
    case 'preparing':
      return 'Preparing';
    case 'update_needed':
      return 'Saving latest work';
    default:
      return 'Not ready to move';
  }
}

/** The plain label for `key`, or `fallback` (default: the key) when unknown. */
export function hqLabel(key, fallback) {
  if (Object.prototype.hasOwnProperty.call(HQ_LABELS, key)) return HQ_LABELS[key];
  return fallback === undefined ? String(key) : fallback;
}

/** The tactical terms that appear in `text`, case-insensitively; [] when clean. */
export function tacticalTermsIn(text) {
  const haystack = String(text || '').toLowerCase();
  return TACTICAL_TERMS.filter(term => haystack.includes(term.toLowerCase()));
}
