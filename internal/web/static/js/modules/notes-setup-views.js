// Shared disclosure, validation and request helpers. No drawer state or DOM initialization.
// The HQ Notes panel polls a running look the same way, so both surfaces give
// up at the same moment.
export const LOOK_POLL_MS = 1000;
// A look reads within five seconds and its headline model has 45 more; the
// poll gives up after the server's own bound and says so, so the turn never
// hangs.
export const LOOK_POLL_LIMIT = 75;

// The one label for setting up a folder Ori writes, wherever it is offered.
export const SET_UP_NOTES_LABEL = 'Set up my notes';

export const DEFAULT_SECOND_BRAIN_NAME = 'My Notes';

// secondBrainFolderNameProblem is the one sentence for a name that is not one
// plain folder name, or '' when it is fine. The server checks it again.
export function secondBrainFolderNameProblem(name) {
  const text = String(name ?? '').trim();
  if (!text) return 'Give the folder a name.';
  if (
    new TextEncoder().encode(text).length > 255 ||
    text === '.' ||
    text === '..' ||
    text.startsWith('.') ||
    text.endsWith('.') ||
    /[/\\:]/.test(text) ||
    /\p{Cc}/u.test(text)
  ) {
    return 'Choose a simple folder name, without slashes.';
  }
  return '';
}

// secondBrainSetupSeedLine says what the new folder starts with, from the
// server's setup_preview and whether the user named a project (FR7). It never
// promises a note the setup will not write.
export function secondBrainSetupSeedLine(preview, hasProject = false) {
  const followUps = Math.max(0, Number(preview?.follow_ups) || 0);
  const people = Math.max(0, Number(preview?.people) || 0);
  const seeds = [];
  if (followUps) seeds.push(followUps === 1 ? '1 follow-up' : `${followUps} follow-ups`);
  if (people) seeds.push(people === 1 ? '1 person' : `${people} people`);
  const list = seeds.join(' and ');
  if (hasProject) {
    return list
      ? `It starts with your project note, ${list}.`
      : 'It starts with your project note.';
  }
  return list ? `It starts with ${list}.` : "It starts empty; I'll fill it as I learn.";
}

// What Ori says it will write, before it writes anything.
export function secondBrainSetupLines(preview, hasProject = false) {
  return [
    "I'll keep Inbox, Daily, People, a note per project and what I know about you up to date; everything else is yours.",
    secondBrainSetupSeedLine(preview, hasProject),
    'Plain Markdown that opens in Obsidian or any editor, and stays yours if you stop using Ori.'
  ];
}

// secondBrainSetupDefaultView is the one-click setup: the place is already
// decided, so there is nothing to pick or name, and Somewhere else is the way
// to choose another. Back returns to the project question with the answer kept.
export function secondBrainSetupDefaultView(place, { preview = null, hasProject = false } = {}) {
  return {
    title: `Set up your notes in ${String(place?.parent_name || 'your workspaces')}?`,
    path: String(place?.path || ''),
    lines: secondBrainSetupLines(preview, hasProject),
    actions: [
      { id: 'create', label: 'Set it up', style: 'primary' },
      { id: 'elsewhere', label: 'Somewhere else…', style: 'outline' },
      { id: 'back', label: 'Back', style: 'link' },
      { id: 'later', label: 'Not now', style: 'link' }
    ]
  };
}

// secondBrainSetupWhereView is the step for choosing another place. Only
// a parent is picked here, through the same folder dialog or typed path as
// connecting a folder (FR4).
export function secondBrainSetupWhereView({ pickerOff = '', message = '' } = {}) {
  return {
    title: 'Where should I set up your notes?',
    note: 'Pick the folder it goes in.',
    pickLabel: 'Choose where…',
    pickerOff: String(pickerOff || ''),
    message: String(message || '')
  };
}

// secondBrainSetupConfirmView is the second step: the name, and one sentence
// saying what Ori will write, before it writes anything (FR4, design).
export function secondBrainSetupConfirmView(
  parent,
  name,
  { message = '', preview = null, hasProject = false } = {}
) {
  const folder = String(parent?.name || 'that folder');
  const named = String(name ?? DEFAULT_SECOND_BRAIN_NAME).trim() || DEFAULT_SECOND_BRAIN_NAME;
  return {
    title: `Set up "${named}" in ${folder}?`,
    path: String(parent?.path || ''),
    nameLabel: 'Folder name',
    name: String(name ?? DEFAULT_SECOND_BRAIN_NAME),
    lines: secondBrainSetupLines(preview, hasProject),
    message: String(message || ''),
    actions: [
      { id: 'create', label: 'Set it up', style: 'primary' },
      { id: 'back', label: 'Back', style: 'outline' },
      { id: 'later', label: 'Not now', style: 'link' }
    ]
  };
}

// secondBrainChooserView lists the detected vaults (name and the folder they
// sit in; the full path is detail, never a button label) and the other ways to
// name a folder (FR12).
export function secondBrainChooserView(secondBrain, { pickerOff = '', message = '' } = {}) {
  const vaults = (Array.isArray(secondBrain?.detected) ? secondBrain.detected : [])
    .filter(vault => vault?.id && vault?.name)
    .map(vault => ({
      id: vault.id,
      label: vault.name,
      detail: vault.parent ? `in ${vault.parent}` : '',
      path: String(vault.path || '')
    }));
  return {
    title: vaults.length ? 'Which notes should I read?' : 'Where do you keep your notes?',
    // Read-only, said before anything is picked, with the one-folder rule.
    note: `Ori only reads this folder and never writes to it. ${ONE_NOTES_FOLDER_LINE}`,
    vaults,
    // "another" only when a vault is listed above it (FR21).
    pickLabel: vaults.length ? 'Pick another folder…' : 'Pick a folder…',
    setUp: { id: 'setup', label: SET_UP_NOTES_LABEL, style: 'outline' },
    pickerOff: String(pickerOff || ''),
    message: String(message || '')
  };
}

function machineName(platform) {
  return /mac/i.test(String(platform || '')) ? 'your Mac' : 'this computer';
}

// secondBrainConsentView says, before anything is read, which folder, that it
// is read-only, what is read, what leaves the machine and what Ori keeps
// (FR14). It names the model the summary goes to, or says there is none.
export function secondBrainConsentView(chosen, model, platform = '') {
  const name = String(chosen?.name || 'this folder');
  const configured = model?.configured === true && model?.provider && model?.model;
  return {
    title: `Read ${name}?`,
    path: String(chosen?.path || ''),
    lines: [
      'Read-only. Nothing is moved, edited, or deleted.',
      "Ori won't save notes, journal entries or project notes here; that needs a folder Ori set up.",
      'Ori reads the Markdown notes in it: up to 300 of the most recent, none over 256 KB.',
      configured
        ? `Short excerpts go to your model, ${model.provider}/${model.model}, to write the summary. Nothing else leaves ${machineName(platform)}.`
        : 'No model is set, so the summary is counts only.',
      'Ori keeps the folder path and the list of open items in Personal HQ, not your notes.'
    ],
    actions: [
      { id: 'connect', label: 'Connect and look', style: 'primary' },
      { id: 'back', label: 'Back', style: 'outline' },
      { id: 'later', label: 'Not now', style: 'link' }
    ]
  };
}

// One notes folder at a time: said wherever a second one could be expected.
export const ONE_NOTES_FOLDER_LINE = 'One notes folder can be connected at a time.';

// secondBrainError reads the one sentence from either error shape the server
// writes ({error} or {message}).
export function secondBrainError(payload, fallback = 'That did not work. Try again.') {
  return String(payload?.error || payload?.message || '').trim() || fallback;
}

export function newRequestID(prefix = 'sb') {
  const random =
    globalThis.crypto?.randomUUID?.() ||
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`;
}
