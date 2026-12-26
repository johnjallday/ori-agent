import { node, button } from './personal-vault.js';
import { workspaceRootURL } from './workspace-routes.js';

const hidden = new Set();
const key = view => 'ori.music.later.' + view.workspace_id + '.' + view.music_tools.key;
// The authenticated experience checks the complete set of listed formats,
// installed providers and platform. The UI has only a bounded song preview.
export function musicPlugin(view) {
  const offer = view?.music_tools;
  if (
    view?.studio_setup !== 'edit' ||
    view.read_only ||
    view.details ||
    (view.setup && view.setup !== 'result') ||
    !view.library?.total ||
    !offer?.key ||
    offer.quest_id !== `install_${offer.key}` ||
    !offer.format ||
    !offer.display_name ||
    !offer.plugin_name
  )
    return null;
  return offer;
}
export function deferPlugin(view) {
  if (!musicPlugin(view)) return;
  hidden.add(key(view));
  try {
    localStorage.setItem(key(view), 'later');
  } catch {
    /* in-memory only */
  }
}
export function showPlugin(view) {
  if (!musicPlugin(view)) return false;
  if (hidden.has(key(view))) return false;
  try {
    return localStorage.getItem(key(view)) !== 'later';
  } catch {
    return true;
  }
}

// Settings is a standalone page. The reviewed installer lives in the Base.
// A return link opens the explanation only, after a fresh eligibility check.
export async function pluginSettings(page, host) {
  const { currentExperience } = await import('./home-experience.js');
  const offer = musicPlugin(await currentExperience(page.workspaceId));
  if (!offer || !host.isConnected) return;
  const link = node(
    'a',
    'Explore ' + offer.display_name + ' plugin',
    'modern-btn modern-btn-secondary'
  );
  link.href = workspaceRootURL(page.workspaceSlug, {
    search: 'mode=details',
    hash: 'music-plugin'
  });
  host.replaceChildren(
    node('h3', 'Optional plugin'),
    node('p', 'See what the plugin adds and review installation in Music Production.'),
    link
  );
  host.hidden = false;
}

export function explainPlugin(offer) {
  const dialog = node('dialog', '', 'home-review music-plugin');
  const body = node('section');
  const title = node('h2', offer.display_name + ' plugin');
  title.id = 'music-plugin-title';
  dialog.setAttribute('aria-labelledby', title.id);
  body.append(
    node('small', 'Optional plugin'),
    title,
    node(
      'p',
      'You can already list songs, choose active projects and plan sessions without this plugin.'
    ),
    node('h3', 'Song details'),
    node('p', 'With permission, see project tempo and track information alongside your songs.'),
    node('h3', 'Project templates'),
    node('p', 'You can separately review access to template names in Your studio.'),
    node('p', 'Installing and enabling the plugin grants neither permission.', 'home-review-hint')
  );
  const footer = node('footer');
  const later = button('Maybe later', () => dialog.close('later'));
  const review = button('Review installation', () => dialog.close('review'));
  review.type = 'submit';
  footer.append(later, review);
  dialog.append(body, footer);
  return new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
