import { node } from './personal-vault.js';

// Between screens the preceding dialog is already closed. Block re-entry
// through Overview until the next screen has finished loading.
const loading = new WeakSet();
const steps = ['folders', 'songs', 'studio', 'goal'];
const key = id => 'ori.music.setup.' + id;

// Only a navigation hint lives in this browser. Never recover paths, permissions,
// song selections or answers from it. Each screen reads its own saved state.
export function studioStep(id, store) {
  try {
    const value = (store || localStorage).getItem(key(id));
    return steps.includes(value) || value === 'review' ? value : '';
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
    const passed = step === 'review' || i < steps.indexOf(step);
    const item = node('li', '', passed ? 'complete' : '');
    item.append(node('span', passed ? '✓' : String(i + 1)), name[0].toUpperCase() + name.slice(1));
    if (step === name) item.setAttribute('aria-current', 'step');
    progress.append(item);
  }
  header.replaceChildren(lead?.cloneNode(true) || node('strong', 'Studio setup'), close, progress);
  header.closest('dialog').classList.add('music-journey');
}

export function startStudioJourney({ view, trigger, current, read, done }) {
  const id = view.workspace_id;
  const header = (el, close, step) => studioHeader(el, close, step, trigger);
  const leave = (message = '') => done(message);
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
      const journey = { header, go, leave, message, remember: value => remember(id, value) };
      if (step === 'folders') {
        const { openMusicLinks } = await import('./music-links.js');
        openMusicLinks({ id, trigger, active: current, journey });
        return;
      }
      if (step === 'songs' && fresh.library.total) {
        const { openActiveSongs } = await import('./home-active-songs.js');
        openActiveSongs({
          view: fresh,
          offer: { label: 'Which songs are you working on?' },
          trigger,
          current,
          journey
        });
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
  // An unlinked last folder leaves no song picker to resume.
  if (step === 'songs' && !view.library.total && !view.library.linked_folders) return go('folders');
  return go(step || (view.studio_setup === 'resume' ? 'studio' : 'folders'));
}
