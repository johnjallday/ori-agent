import { button, node } from './personal-vault.js';
import { checkDestination, recheckDestination } from './workspace-destination.js';

const music = { id: 'audio', name: 'Music Production' };
const readiness = {
  ready: 'Enabled and ready',
  install: 'Download and enable during setup',
  update: 'Update required',
  enable: 'Installed but disabled'
};

export function musicCopy(idea) {
  return {
    title: 'Music Production Base',
    why: idea.confirmed
      ? 'You confirmed ' + idea.category + '.'
      : 'You chose to keep track of songs you’re making.'
  };
}

export async function previewMusic({
  host,
  idea,
  hq,
  back,
  check,
  active,
  canReview,
  hide,
  controls,
  focus
}) {
  const { title, why } = musicCopy(idea);
  const heading = node('h4', title);
  const benefit = node(
    'p',
    'See your songs together, track the next session and pick a mix to finish. You choose which folders to link separately.'
  );
  const note = node('small', 'Preview only. No download, setup, hiring or folder access.');
  const state = node('div', '', 'pa-ideas-notice');
  const later = button('Not now', back);
  const unavailable = () =>
    state.replaceChildren(
      node('p', 'Couldn’t verify a single destination. Check your map and try again.'),
      later
    );
  host.replaceChildren(
    heading,
    node('p', why),
    benefit,
    node('strong', 'Music Project Management'),
    node('small', readiness[idea.music] || 'Plugin check unavailable'),
    note,
    state,
    controls
  );
  focus(heading);
  state.append(node('p', 'Checking your map…'));
  try {
    const target = await checkDestination(music, hq);
    if (!active()) return;
    const visit = target.kind === 'music';
    if (!visit && target.kind !== 'new-music') return unavailable();
    if (!visit && !readiness[idea.music]) {
      state.replaceChildren(node('p', 'Check your plugin settings before reviewing setup.'), later);
      return;
    }
    const action = button(visit ? 'Open ' + target.name : 'Review setup', () => {
      if (!canReview()) {
        state.replaceChildren(
          node('p', 'Finish your draft, review or attachment first. Your chat is unchanged.'),
          later
        );
        return;
      }
      action.disabled = true;
      void check(idea, async fresh => {
        try {
          if (!visit && fresh.music !== idea.music) throw Error();
          const setup = !visit && (await import('./first-interview-discovery.js'));
          const latest = await recheckDestination(music, hq, target);
          if (!active() || !action.isConnected || !canReview()) return;
          if (visit) window.location.assign(latest.url);
          else setup.addMusicBase({ close: hide });
        } catch {
          if (active()) unavailable();
        }
      });
    });
    state.replaceChildren(
      node(
        'p',
        visit
          ? 'Already on your map.'
          : 'Review setup checks the plugin release and shows what would change.'
      ),
      later,
      action
    );
  } catch {
    if (active()) unavailable();
  }
}
