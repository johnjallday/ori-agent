import { node, button } from './personal-vault.js';

// Between screens the preceding dialog is already closed. Block re-entry
// through Overview until the next screen has finished loading.
const loading = new WeakSet();
const steps = ['folders', 'studio', 'goal', 'review'];
const key = id => 'ori.music.setup.' + id;

// Only a navigation hint lives in this browser. Never recover paths, permissions,
// song selections or answers from it. Each screen reads its own saved state.
export function studioStep(id, store) {
  try {
    const value = (store || localStorage).getItem(key(id));
    if (value === 'songs') return 'studio'; // Resume older setups after the saved listing.
    return steps.includes(value) ? value : '';
  } catch {
    return '';
  }
}
function remember(id, step) {
  try {
    if (step) localStorage.setItem(key(id), step);
    else localStorage.removeItem(key(id));
  } catch {
    // The library and profile draft still survive blocked browser storage.
  }
}

export function studioHeader(header, close, step, trigger) {
  const lead = trigger.closest('.home-experience')?.querySelector('.home-experience-lead');
  close.className = 'studio-later';
  close.textContent = 'Finish later';
  close.removeAttribute('aria-label');
  const progress = node('ol', '', 'studio-progress');
  progress.setAttribute('aria-label', 'Studio setup');
  for (const [i, name] of steps.entries()) {
    const passed = i < steps.indexOf(step);
    const item = node('li', '', passed ? 'complete' : '');
    item.append(node('span', passed ? '✓' : String(i + 1)), name[0].toUpperCase() + name.slice(1));
    if (step === name) item.setAttribute('aria-current', 'step');
    progress.append(item);
  }
  header.replaceChildren(lead?.cloneNode(true) || node('strong', 'Studio setup'), close, progress);
  header.closest('dialog').classList.add('music-journey');
}

const explanations = {
  folders:
    'Linking remembers only the folders you approve. Listing songs is optional. You can skip both and save an idea instead. Unconfirmed folder selections won’t follow you into chat.',
  main_daw:
    'A DAW is your recording and editing app. I’ll use your choice when suggesting how to work on a song. It won’t install anything.',
  other_daws:
    'Choose other apps you regularly use so I can account for mixed sessions. Leave out apps you only have installed.',
  templates:
    'This tells me whether to suggest starting from scratch or using your usual tracks and routing. Templates stay private unless you grant access separately.',
  resources:
    'I can suggest where to start a session, like building a verse around a loop. Your answer doesn’t link or scan any files.',
  workflow:
    'These defaults help me plan new songs. Leave anything you decide song by song empty. Existing projects keep their own settings.',
  goal: 'I can suggest this goal when a song has no next step. A goal on a particular song takes priority.',
  review:
    'I can use your preferences after you confirm. Your song list and permissions are managed separately.'
};

export function matchesGuide(options, id, name) {
  return Boolean(
    name &&
    options?.some(
      entry =>
        entry.kind === 'workspace_entry' &&
        entry.available &&
        !entry.disabled &&
        entry.workspaceId === id &&
        entry.name === name
    )
  );
}

// The manager's existing chat is opened by identity only. No draft, prompt
// or folder selection is sent to the conversation.
function guideHelp(id, guide, topic, ask) {
  const details = node('details', '', 'studio-help');
  details.append(node('summary', 'Why this step?'), node('p', explanations[topic]));
  if (canAsk(id, guide)) {
    details.append(
      button('Ask ' + guide, ask),
      node('small', 'Pauses setup and opens chat. Your draft stays private.')
    );
  }
  return details;
}
function canAsk(id, guide) {
  return (
    window.PersonalAssistantPanel?.openManager &&
    matchesGuide(window.PersonalAssistantRecipient?.resolution()?.options, id, guide)
  );
}

export function startStudioJourney({ view, trigger, current, read, done }) {
  const id = view.workspace_id;
  const guide = view.lead?.name;
  const guideRevision = view.guide_revision;
  const header = (el, close, step) => studioHeader(el, close, step, trigger);
  const leave = (message = '') => done(message);
  const help = (topic, ask) => guideHelp(id, guide, topic, ask);
  async function ask() {
    await leave('Setup paused. You can continue from Overview.');
    if (!current()) return;
    const fresh = await read();
    if (!current()) return;
    if (fresh?.lead?.name !== guide || fresh?.guide_revision !== guideRevision)
      return leave('Your manager changed. Reopen setup to continue.');
    const opener = trigger.ownerDocument.querySelector('[data-home-press="music-setup"]');
    if (
      !opener ||
      !canAsk(id, guide) ||
      !window.PersonalAssistantPanel.openManager(opener, id, guide)
    )
      await leave(
        'Setup paused. Finish any pending chat review, then try asking your manager again.'
      );
  }
  async function go(step, message = '') {
    const doc = trigger.ownerDocument;
    if (!current() || loading.has(doc) || doc.querySelector('dialog.home-review[open]')) return;
    loading.add(doc);
    remember(id, step);
    try {
      const fresh = await read();
      if (!current()) return;
      if (!fresh?.studio_setup || fresh.studio_setup === 'edit') {
        await leave('Studio setup changed. Check the latest settings.');
        return;
      }
      if (
        fresh.workspace_id !== id ||
        fresh.lead?.name !== guide ||
        fresh.guide_revision !== guideRevision
      ) {
        await leave('Your manager changed. Reopen setup to continue with your saved answers.');
        return;
      }
      const journey = {
        guide,
        guideRevision,
        help,
        ask,
        header,
        go,
        leave,
        message,
        remember: value => remember(id, value)
      };
      if (step === 'folders') {
        const { openMusicLinks } = await import('./music-links.js');
        openMusicLinks({ id, trigger, active: current, journey });
        return;
      }
      const { openStudioPreferences } = await import('./music-studio-preferences.js');
      if (current())
        await openStudioPreferences({ id, step, journey, current, read, library: fresh.library });
    } catch {
      if (current())
        await leave('Couldn’t load studio setup. Check your saved changes and try again.');
    } finally {
      loading.delete(doc);
    }
  }
  const step = studioStep(id);
  return go(step || (view.studio_setup === 'resume' ? 'studio' : 'folders'));
}
