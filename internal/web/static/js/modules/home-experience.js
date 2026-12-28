// Host-owned presentation. A contribution is inert copy, a checked PNG and
// an ordered selection of native reviews. It has no window or event channel.
import { roomHTML, studioObjects } from './base-room.js';
import { openManagerReview } from './home-manager-review.js';
import { chromeText as text } from './workspace-command-chrome.js';
import { OPEN_SONGS_EVENT } from './home-songs.js';
import { lowerNoun, songFactsLabel } from './library-open.js';
import { deferPlugin, explainPlugin, musicPlugin, showPlugin } from './music-plugin-setup.js';
import { materials } from './studio-setup.js';
import { startStudioJourney, studioStep } from './music-studio-journey.js';
import { OPEN_FILL_EVENT } from './base-fill-events.js';
import { saveStar } from './library-stars.js';
import {
  addMenu,
  collectedPanel,
  isMusicBase,
  libraryPanel,
  libraryLead,
  highlightRows,
  shortlistPanel
} from './music-base-overview.js';

function png(bytes) {
  return typeof bytes === 'string' &&
    bytes.startsWith('iVBORw0KGgo') &&
    bytes.length <= 1398104 &&
    /^[a-zA-Z0-9+/]+={0,2}$/.test(bytes)
    ? 'data:image/png;base64,' + bytes
    : '';
}

export function setupIntroElement(doc, intro) {
  const src = png(intro?.artwork);
  if (!src || !intro.alt || !intro.title || !intro.benefits?.length) return null;
  const element = (tag, words) => {
    const node = doc.createElement(tag);
    if (words) node.textContent = words;
    return node;
  };
  const section = element('section');
  section.className = 'home-experience-intro';
  const image = element('img');
  image.src = src;
  image.alt = intro.alt;
  const body = element('div');
  const benefits = element('ul');
  for (const line of intro.benefits) benefits.append(element('li', line));
  body.append(element('h3', intro.title), element('p', intro.intro), benefits);
  section.append(image, body);
  return section;
}

export async function currentExperience(id) {
  try {
    const response = await fetch(
      '/api/workspaces/' + encodeURIComponent(id) + '/assistant-program/experience',
      { cache: 'no-store', headers: { Accept: 'application/json' } }
    );
    if (!response.ok) return null;
    const { experience } = await response.json();
    return experience?.workspace_id === id &&
      experience.overview &&
      experience.library &&
      png(experience.artwork)
      ? experience
      : null;
  } catch (_) {
    return null;
  }
}

function eligible(c) {
  return (
    c.viewMode === 'details' &&
    c.groupTemplateStatus?.home_experience === true &&
    c.groupTemplateStatus.kind === 'managed_home' &&
    c.groupTemplateStatus.workspace_id === c.workspaceId()
  );
}

// A late result must never draw in a different workspace. Discard notes on
// leaving Overview, and refresh after each native review closes.
export async function refreshExperience(c) {
  const token = Symbol();
  c.experienceRequest = token;
  if (!eligible(c)) {
    c.homeExperience = null;
    return;
  }
  const id = c.workspaceId();
  const view = await currentExperience(id);
  if (token !== c.experienceRequest || !eligible(c) || id !== c.workspaceId()) return;
  c.homeExperience = view;
  if (c.active) c.render();
}

function evidence(offer, intro) {
  const project = offer?.project;
  const session = offer?.session;
  switch (offer?.evidence) {
    case 'open_goal':
      return [project?.name, session?.goal, session?.time_minutes && session.time_minutes + ' min'];
    case 'recap':
      return [
        project?.name,
        session?.recap && '“' + session.recap + '”',
        session?.next_action || project?.next_action
      ];
    case 'priority':
      return [project?.name, 'Saved priority ' + project?.priority, project?.next_action];
    case 'next_action':
      return [project?.name, project?.next_action];
    case 'active':
      return [project?.name, 'You marked this as active.'];
    default:
      return [intro];
  }
}

const count = n => (Number.isInteger(n) && n > 0 ? n : 0);
const plural = (words, n) => lowerNoun(words, { plural: n !== 1 });
// "Active songs" → "Change active songs", in the package's own label.
const changeLabel = overview =>
  'Change ' + String(overview.active || '').replace(/^\p{Lu}(?!\p{Lu})/u, x => x.toLowerCase());

/**
 * detailsLine is the Overview's one line about reading song details, or null:
 * the question (one press opens Ori's own review of it), the reading while it
 * runs, what it read, or that it stopped. Pure; every word is the host's.
 */
export function detailsLine(details, words) {
  const noun = lowerNoun(words);
  const rows = count(details?.rows);
  switch (details?.state) {
    case 'offer':
      return rows
        ? {
            state: 'offer',
            press: 'details',
            label: `Read ${noun} details`,
            text: 'Optional tempo and track info'
          }
        : null;
    case 'reading': {
      const who = String(details.filler || '').trim() || 'Your assistant';
      return {
        state: 'reading',
        text: `${who} is reading details for ${rows} ${plural(words, rows)}…`
      };
    }
    case 'read': {
      const read = count(details.read);
      return {
        state: 'read',
        text: read
          ? `Details read for ${read} ${plural(words, read)}`
          : `No ${noun} details could be read`,
        press: 'details-status',
        label: 'View details'
      };
    }
    case 'stopped':
      return {
        state: 'stopped',
        text: `Reading ${noun} details stopped.`,
        press: 'details-status',
        label: 'See why'
      };
    default:
      return null;
  }
}

function detailsHTML(view) {
  const line = detailsLine(view.details, view.words);
  if (!line) return '';
  const button = line.press
    ? `<button type="button" data-home-press="${line.press}">${text(line.label)}</button>`
    : '';
  const words = `<span>${text(line.text)}</span>`;
  return `<p class="home-experience-details" data-details="${line.state}" role="status">${
    line.state === 'offer' ? button + '<span aria-hidden="true">·</span>' + words : words + button
  }</p>`;
}

/**
 * heroLines is what the hero says before its buttons: the one count of the
 * songs, or that they are on hold, then the package's own intro. Pure.
 */
export function heroLines(view, offer) {
  const { library, overview, words } = view;
  if (view.setup && view.setup !== 'result') return ['Continue from the last completed step.'];
  if (offer && offer.action !== 'choose_active') return evidence(offer, overview.intro);
  const total = count(library.total);
  if (!total) return [overview.empty || overview.intro];
  if (!count(library.active) && count(library.held)) {
    const held = count(library.held);
    return [
      `${held === total ? 'Your' : held} ${plural(words, held)} ${held === 1 ? 'is' : 'are'} on hold. Nothing about them was removed.`
    ];
  }
  const found = `I found ${total} ${plural(words, total)}${view.partial ? ', though some folders weren’t checked' : ''}.`;
  return [found + ' ' + overview.intro];
}

function projectPanel(view, listed = true) {
  const { library, overview, words } = view;
  const labels = new Map(overview.stages.map(stage => [stage.id, stage.label]));
  const active = count(library.active) > 0;
  const rows = (library.projects || [])
    .map(project => {
      const offline = ['unavailable', 'revoked_source'].includes(project.availability);
      const detail = [
        offline && 'Folder unavailable',
        active && labels.get(project.stage),
        project.app || project.format,
        songFactsLabel(project.facts, words)
      ]
        .filter(Boolean)
        .join(' · ');
      const date = project.last_saved_at
        ? new Date(project.last_saved_at).toLocaleDateString()
        : '';
      const side = active ? (project.on_map ? 'On the Map' : 'Not on the Map') : date;
      return `<li><button type="button" data-home-press="project-${text(project.id)}">
      <span class="home-experience-project"><strong>${text(project.name)}</strong><small>${text(detail)}</small></span>
      <small>${text(side)}</small>
      <span aria-hidden="true">›</span></button></li>`;
    })
    .join('');
  const heading = active ? overview.active : overview.recent;
  const more =
    listed && library.total
      ? `<button type="button" data-home-press="list">All ${text(library.total)} ${text(plural(words, library.total))} <span aria-hidden="true">→</span></button>`
      : '';
  const mapped = active && (library.projects || []).some(project => project.on_map);
  const foot =
    (mapped
      ? '<p class="home-experience-foot"><button type="button" data-home-press="map">View on Map <span aria-hidden="true">→</span></button></p>'
      : '') + (active ? detailsHTML(view) : '');
  return `<section class="home-experience-panel"><header><h3>${text(heading)}</h3>${more}</header>
    ${rows ? '<ul>' + rows + '</ul>' : '<p>' + text(library.total ? 'No saved dates available.' : overview.empty) + '</p>'}
    ${foot}</section>`;
}

// The hero's choices, in order: the lead, then the others. Reading details has
// its own line, never a button among these.
function actions(view) {
  const offers = (view.library.offers || []).filter(o => o.action !== 'review_details');
  const add = (action, label) => {
    if (label && view.library.total && !offers.some(o => o.action === action))
      offers.push({ action, label });
  };
  if (count(view.library.active)) {
    // Once songs are active the lead is a session; changing them is the next
    // choice, in the package's own words.
    add('plan_session', view.manual?.plan_session);
    if (view.manual?.choose_active) add('choose_active', changeLabel(view.overview));
  } else {
    add('choose_active', view.manual?.choose_active);
    add('plan_session', view.manual?.plan_session);
  }
  return offers;
}

function offersHTML(view) {
  if (view.read_only) return '<p>This Base is read-only.</p>';
  if (view.setup && view.setup !== 'result') {
    return '<button type="button" data-home-press="continue">Continue setup on the Map</button>';
  }
  const offers = actions(view);
  if (!offers.length) return '';
  const button = (offer, i) =>
    `<button type="button" data-home-press="offer-${i}">${text(offer.label)}${i === 0 ? ' <span aria-hidden="true">→</span>' : ''}</button>`;
  // The lead's partner sits beside it: "Change active songs" next to a session,
  // "View all songs" next to choosing them.
  const second = offers.findIndex(
    (o, i) => i > 0 && o.action === 'choose_active' && count(view.library.active)
  );
  const beside =
    second > 0
      ? button(offers[second], second)
      : offers[0].action === 'choose_active' && view.library.total
        ? `<button type="button" data-home-press="list">View all ${text(plural(view.words, 2))}</button>`
        : '';
  const rest = offers.map((offer, i) => [offer, i]).filter(([, i]) => i > 0 && i !== second);
  const other = rest.length
    ? `<details><summary>${text(view.overview.other)}</summary>${rest
        .map(([offer, i]) => button(offer, i))
        .join('')}</details>`
    : '';
  return `<div class="home-experience-actions">${button(offers[0], 0)}${beside}${other}</div>`;
}

const settled = view => !view.setup || view.setup === 'result';
function canLinkMusic(c, view) {
  return !view.read_only && settled(view) && isMusicBase(c.groupTemplateStatus);
}
// The Music Base draws its own panels, and places the workspaces among them.
export function musicOverview(c) {
  const view = c.homeExperience;
  return Boolean(
    view &&
    eligible(c) &&
    view.workspace_id === c.workspaceId() &&
    settled(view) &&
    isMusicBase(c.groupTemplateStatus)
  );
}
// A verified manager vacancy is actionable even when the owner chose to
// work alone. Keep it with the team, below the welcome. Provider problems,
// migration and incomplete Map setup stay in the header.
export function studioVacancy(c) {
  const view = c.homeExperience;
  const status = c.groupTemplateStatus;
  return Boolean(
    view?.studio_setup &&
    !view.lead &&
    eligible(c) &&
    view.workspace_id === c.workspaceId() &&
    canLinkMusic(c, view) &&
    status.integration?.state === 'available' &&
    status.team?.state === 'incomplete' &&
    status.team.required_home_roles?.verification === 'verified'
  );
}

function musicActions(c, view) {
  if (!canLinkMusic(c, view)) return '';
  const resume = view.studio_setup === 'resume' || studioStep(view.workspace_id);
  const first = !view.library.total && !view.library.linked_folders;
  const setup =
    view.studio_setup && view.studio_setup !== 'edit'
      ? '<button type="button" data-home-press="music-setup">' +
        (resume ? 'Continue setup' : 'Set up my studio') +
        ' <span aria-hidden="true">→</span></button>'
      : '';
  const controls =
    '<div class="home-experience-actions music-actions">' +
    setup +
    addMenu() +
    '</div>' +
    (setup && first ? '<small class="music-setup-hint">You can finish later.</small>' : '');
  const tools = view.music_tools;
  if (
    view.studio_setup ||
    c.musicOffer !== view.workspace_id ||
    !tools?.display_name ||
    !tools.plugin_name ||
    view.details
  )
    return controls;
  return (
    controls +
    `<div class="music-tools"><h3>Want to see song details?</h3><p>Your songs are listed. The optional ${text(tools.plugin_name)} can show tempo and track information with your permission.</p><div class="home-experience-actions"><button type="button" data-home-press="music-tools">Review ${text(tools.display_name)} plugin</button><button type="button" data-home-press="music-names">Just list my songs</button></div></div>`
  );
}

function pluginCard(view) {
  if (!showPlugin(view)) return '';
  const name = text(view.music_tools.display_name);
  return `<section class="music-tools music-plugin-card"><div>
    <small>Optional plugin</small>
    <h3>Explore your ${name} projects</h3>
    <p>See tempo and track details with your permission. Your songs stay listed either way.</p>
    </div><div class="home-experience-actions">
    <button type="button" data-home-press="music-tools">Explore ${name} plugin</button>
    <button type="button" data-home-press="music-names">Maybe later</button>
    </div></section>`;
}

// Use the same reviewed actions as the song console. A recommendation does
// not activate a song, start a session or create a workspace.
function savedStudio(view) {
  const studio = view.studio_summary;
  if (view.studio_setup !== 'edit' || !studio) return '';
  const { library } = view;
  const start = {
    scratch: 'Start from scratch',
    uses_templates: 'Use templates',
    preferred: 'Saved templates',
    wants_to_try_templates: 'Interested in templates'
  }[studio.templates];
  const items = [
    studio.main,
    ...(studio.others || []),
    start,
    ...(studio.resources || []).map(id => materials[id]),
    studio.tempo && studio.tempo + ' BPM'
  ].filter(Boolean);
  let next = '';
  if (!library.total) {
    next = library.linked_folders
      ? '<button type="button" data-home-press="music-folders">List songs from your folders</button>'
      : '<button type="button" data-home-press="music-idea">Capture a song idea</button>';
  } else {
    const plan = count(library.active) > 0;
    const i = actions(view).findIndex(
      offer => offer.action === (plan ? 'plan_session' : 'choose_active')
    );
    if (i >= 0 && !library.offers?.some(o => o.action === 'recap'))
      next = `<button type="button" data-home-press="offer-${i}">${plan ? 'Plan your next session' : 'Pick a song to work on'}</button>`;
  }
  return `<div class="studio-saved">
    <div><strong>${text(items.join(' · ') || 'Studio preferences saved')}</strong>
    ${studio.goal ? `<p>Session goal · ${text(studio.goal)}</p>` : ''}</div>
    <div class="home-experience-actions">${next}<button type="button" data-home-press="music-edit-studio">Edit studio setup</button></div>
  </div>`;
}

export function experienceHTML(c, teamHTML, more = '', workspaces = '') {
  const view = c.homeExperience;
  if (!view || !eligible(c) || view.workspace_id !== c.workspaceId()) return '';
  const { overview, library, lead } = view;
  const pending = view.setup && view.setup !== 'result';
  const offer = view.read_only || pending ? null : actions(view)[0];
  const music = canLinkMusic(c, view);
  const discovery = music && libraryLead(view);
  const welcome = music && !library.total && !library.linked_folders && view.studio_setup;
  const saved = music && savedStudio(view);
  const heading =
    saved && !library.total
      ? 'Your studio is ready'
      : pending
        ? 'Finish setting up your Base'
        : welcome === 'resume' || (welcome === 'start' && studioStep(view.workspace_id))
          ? 'Pick up where you left off'
          : discovery?.heading || offer?.title || overview.welcome;
  const lines =
    saved && !library.total
      ? ''
      : canLinkMusic(c, view) && !library.total
        ? library.linked_folders
          ? 'Your folders are linked. Open Manage folders to list their songs whenever you’re ready.'
          : welcome && welcome !== 'edit'
            ? lead
              ? 'I’ll guide you through your song library, studio and first session goal. You can skip folders and finish later.'
              : studioVacancy(c)
                ? 'Hire a manager below for guided setup, or choose your studio preferences yourself. No manager required.'
                : 'Choose your studio preferences at your own pace. No manager required.'
            : 'Link folders to list your projects where they are, or start with an idea.'
        : discovery
          ? text(discovery.copy) + (discovery.shortcut ? ' · ' + discovery.shortcut : '')
          : heroLines(view, offer).filter(Boolean).map(text).join(' · ');
  const face = lead
    ? c.agentCharacterHTML({ name: lead.name, tone: 'idle', appearance: lead.appearance }, 'roster')
    : '';
  const who = lead
    ? `<div class="home-experience-lead">${face}<span><strong>${text(lead.name)}</strong><small>${music && view.studio_setup ? 'Music Portfolio Manager' : 'Lead manager'}</small></span></div>`
    : '';
  // The separate song-details consent moves below the active list once a focus exists.
  const details = pending || view.read_only || count(library.active) ? '' : detailsHTML(view);
  const own = musicOverview(c);
  const emptyMusic = own && !library.total;
  const active = own && count(library.active) > 0;
  const panels = overview.panels
    .filter(kind => !((emptyMusic || active) && kind === 'projects'))
    .map(kind => (kind === 'projects' ? projectPanel(view, !own) : teamHTML(overview.team)))
    .join('');
  const art = `<img src="${png(view.artwork)}" alt="${text(view.alt)}">`;
  const base = own
    ? `<div class="music-base"><div>${libraryPanel(view, music, c.musicWatch?.id === view.workspace_id)}${shortlistPanel(view, music)}</div><div>${workspaces}${collectedPanel(view, 'Ideas & references', music)}</div></div>`
    : '';
  const room = own
    ? roomHTML({
        title: 'Studio',
        art,
        markers: view.studio_layout === true,
        objects: studioObjects,
        actions: musicActions(c, view)
      })
    : '';
  // A recent song is not necessarily active. Keep the actual session choices
  // with the console, even before the owner has picked a first song.
  const choices = discovery
    ? actions(view)
        .map((o, i) =>
          ['choose_active', 'plan_session'].includes(o.action)
            ? `<button type="button" data-home-press="offer-${i}">${text(o.label)}</button>`
            : ''
        )
        .join('')
    : '';
  const consolePanel = own
    ? `<div class="music-console">
    ${active ? projectPanel(view, false) : '<section class="home-experience-panel"><h3>Active songs</h3><p>No active songs yet. Choosing a song is separate from creating a workspace.</p></section>'}
    ${choices ? `<div class="music-focus">${choices}</div>` : active && music ? offersHTML(view) : ''}
  </div>`
    : '';
  const primary = discovery?.controls || (active && music ? '' : offersHTML(view));
  return `<div class="ws-cmd-layout ws-cmd-overview home-experience" ${view.studio_setup ? `data-music-overview="${text(view.studio_setup)}"` : ''} ${emptyMusic ? 'data-empty-music' : ''} data-first="${text(overview.panels[0])}">
    <section class="home-experience-hero${own ? ' studio-welcome' : ''}"><div>${who}<h2>${text(heading)}</h2>${lines ? `<p>${lines}</p>` : ''}${saved || ''}${details}${primary}<p role="status" class="home-experience-status"></p></div>
    ${own ? '' : art}</section>
    ${room}${music ? pluginCard(view) : ''}${base}${consolePanel}${panels}${studioVacancy(c) ? c.groupTemplateStatusHTML() : ''}${more}</div>`;
}

async function finishMusic(c, workspaceId, message, listed = false) {
  const current = () => eligible(c) && c.active && c.workspaceId() === workspaceId;
  if (!current()) return;
  c.musicOffer = listed ? workspaceId : null;
  await refreshExperience(c);
  if (!current()) return;
  const note = c.container.querySelector('.home-experience-status');
  if (note) note.textContent = message;
  const prompt = c.container.querySelector('[data-home-press="music-tools"]');
  const focus =
    c.container.querySelector('.studio-saved button') ||
    prompt ||
    c.container.querySelector('[data-home-press="details"]') ||
    c.container.querySelector('[data-home-press="music-setup"], .music-add > summary');
  focus?.focus({ preventScroll: true });
  prompt?.closest('.music-tools')?.scrollIntoView({ block: 'nearest' });
}

async function reviewPlugin(c, view) {
  const id = view.workspace_id;
  const current = () => eligible(c) && c.active && c.workspaceId() === id;
  const plugin = musicPlugin(view);
  if (!plugin || c.experienceChecking) return;
  c.experienceChecking = true;
  try {
    const choice = await explainPlugin(plugin);
    if (!current()) return;
    if (choice === 'later') {
      deferPlugin(view);
      await finishMusic(c, id, 'Your songs stay listed. Find the plugin in Team and settings.');
      return;
    }
    if (choice !== 'review') return;
    const { reviewMusicTools } = await import('./music-links.js');
    const fresh = await currentExperience(id);
    await reviewMusicTools(plugin, musicPlugin(fresh), current);
    await finishMusic(
      c,
      id,
      'Your songs stay listed. Reading project details is a separate choice.'
    );
  } catch (error) {
    await finishMusic(c, id, error.message);
  } finally {
    c.experienceChecking = false;
  }
}

// Takes one song off the shortlist. Focus stays in the panel: on the star now
// in its place, or on the panel's own title.
async function unstar(c, project) {
  const id = c.workspaceId();
  let message = `${project.name} is off the shortlist.`;
  c.experienceChecking = true;
  try {
    await saveStar(id, project.id, false);
  } catch (error) {
    message = error.message;
  } finally {
    c.experienceChecking = false;
  }
  const panel = () => c.container.querySelector('.music-base-shortlist');
  const stars = () => [...(panel()?.querySelectorAll('button.music-star') || [])];
  const at = stars().findIndex(star => star.dataset.homePress === 'unstar-' + project.id);
  if (c.workspaceId() !== id || !c.active) return;
  await refreshExperience(c);
  if (c.workspaceId() !== id || !panel()) return;
  panel().querySelector('.music-shortlist-status').textContent = message;
  const left = stars();
  (left[Math.min(Math.max(at, 0), left.length - 1)] || panel().querySelector('h3')).focus({
    preventScroll: true
  });
}

// After an idea or reference was saved or changed: the panel is read again and
// the item takes the focus.
async function finishCollected(c, id, message, itemId) {
  const current = () => eligible(c) && c.active && c.workspaceId() === id;
  if (!current()) return;
  await refreshExperience(c);
  const panel = c.container.querySelector('.music-base-collected');
  if (!current() || !panel) return;
  panel.querySelector('.music-collected-status').textContent = message;
  const rows = [...panel.querySelectorAll('li [data-home-press]')];
  const row = rows.find(b => b.dataset.homePress === 'collected-' + itemId);
  (row || panel.querySelector('h3')).focus({ preventScroll: true });
  (row || panel).scrollIntoView({ block: 'nearest' });
}

// A choice from Add to Base closes the menu; its button is where focus returns.
function closeAddMenu(button) {
  const menu = button.closest('.music-add');
  if (!menu) return button;
  menu.open = false;
  return menu.querySelector('summary');
}

function watchFolders(c, id, shown, watch) {
  const entry = { id };
  const stop = () => {
    entry.cancel?.();
    if (c.musicWatch === entry) c.musicWatch = null;
  };
  c.musicWatch?.cancel();
  c.musicWatch = entry;
  entry.cancel = watch({
    id,
    shown,
    stop,
    current: () =>
      c.musicWatch === entry &&
      eligible(c) &&
      c.active &&
      c.workspaceId() === id &&
      c.homeExperience &&
      canLinkMusic(c, c.homeExperience),
    idle: () =>
      !document.hidden &&
      !!c.container.querySelector('.home-experience .music-base-library')?.getClientRects()
        .length &&
      !c.experienceChecking &&
      !document.querySelector('dialog[open],.modal.show'),
    done: async (message, updated) => {
      if (updated || !c.musicWatch) await refreshExperience(c);
      if (c.workspaceId() !== id) return;
      const status = c.container.querySelector('.music-check-result');
      if (status) status.textContent = message;
    }
  });
}

export function bindExperience(c, root) {
  if (!c.homeExperience || !root.matches?.('.home-experience')) return;
  const fromSettings = globalThis.location?.hash === '#music-plugin';
  if (fromSettings) {
    history.replaceState(history.state, '', location.pathname + location.search);
    if (musicPlugin(c.homeExperience) && canLinkMusic(c, c.homeExperience)) {
      void reviewPlugin(c, c.homeExperience);
    } else {
      const status = root.querySelector('.home-experience-status');
      if (status) status.textContent = 'Plugin setup is no longer available for these songs.';
    }
  }
  root.addEventListener('keydown', event => {
    const menu = event.key === 'Escape' && event.target.closest('.music-add[open]');
    if (!menu) return;
    event.stopPropagation();
    menu.open = false;
    menu.querySelector('summary').focus();
  });
  root.addEventListener('click', async event => {
    const button = event.target.closest('[data-home-press]');
    if (!button || c.experienceChecking) return;
    const press = button.dataset.homePress;
    if (press === 'music-stop' && c.musicWatch) {
      c.musicWatch.cancel();
      c.musicWatch = null;
      c.render();
      c.container.querySelector('[data-home-press="music-check"]')?.focus();
      return;
    }
    const previous = c.homeExperience;
    const workspaceId = c.workspaceId();
    const revision = c.experienceRequest;
    c.experienceChecking = true;
    button.setAttribute('aria-busy', 'true');
    const fresh = await currentExperience(workspaceId);
    c.experienceChecking = false;
    button.removeAttribute('aria-busy');
    if (c.workspaceId() !== workspaceId || !eligible(c)) return;
    if (!root.isConnected || revision !== c.experienceRequest) {
      // Closing the library refreshes this same Overview. A quick Browse songs
      // can race that redraw. Only a fresh, read-only navigation to the same
      // list survives it. Never replay a stale offer or a write.
      if (
        press === 'list' &&
        c.active &&
        musicOverview(c) &&
        fresh?.library.total &&
        settled(fresh) &&
        c.homeExperience.library.total
      )
        root.ownerDocument.dispatchEvent(
          new CustomEvent(OPEN_SONGS_EVENT, { detail: { view: 'all' } })
        );
      return;
    }
    if (press === 'continue' && fresh?.setup && fresh.setup !== 'result' && !fresh.read_only) {
      c.setCommandViewMode('map');
      return;
    }
    if (press === 'map' && fresh?.library.projects?.some(project => project.on_map)) {
      c.setCommandViewMode('map');
      return;
    }
    if (press === 'music-workspace' && fresh && canLinkMusic(c, fresh)) {
      c.openGroupCreator({ entryPoint: 'group_overview', invoker: closeAddMenu(button) });
      return;
    }
    const current = () => eligible(c) && c.active && c.workspaceId() === workspaceId;
    if (press === 'music-edit-studio' && fresh && canLinkMusic(c, fresh)) {
      if (fresh.studio_setup !== 'edit')
        return finishMusic(c, workspaceId, 'Studio setup changed. Review the latest settings.');
      try {
        const { HomeProfilePanel } = await import('./home-profile.js');
        const { interview } = await import('./studio-setup.js');
        const panel = new HomeProfilePanel({ workspaceId });
        panel.view = await panel.request();
        if (!current() || !root.isConnected || document.querySelector('dialog[open]')) return;
        if (
          !panel.view.studio_listing ||
          !panel.view.studio_answers ||
          panel.view.read_only ||
          panel.view.profile?.studio_draft
        )
          return finishMusic(c, workspaceId, 'Studio setup changed. Review the latest settings.');
        await interview(panel);
        await finishMusic(c, workspaceId, '');
      } catch {
        if (current()) await finishMusic(c, workspaceId, 'Couldn’t open your studio. Try again.');
      }
      return;
    }
    if (press === 'music-project' && fresh && canLinkMusic(c, fresh)) {
      const { openMusicProject } = await import('./music-project.js');
      if (!current() || !root.isConnected) return;
      const selector = button.closest('.music-add')
        ? '.music-add > summary'
        : '.music-base-shortlist [data-home-press="music-project"]';
      openMusicProject({
        restoreFocus: () => c.container.querySelector(selector)?.focus(),
        id: workspaceId,
        trigger: closeAddMenu(button),
        active: current,
        songs: count(fresh.library.total) > 0
      });
      return;
    }
    const adds = { 'music-idea': 'idea', 'music-reference': 'reference' };
    if (adds[press] && fresh && canLinkMusic(c, fresh)) {
      const { openCollectedForm } = await import('./music-collected.js');
      if (!current() || !root.isConnected) return;
      openCollectedForm({
        id: workspaceId,
        kind: adds[press],
        songs: count(fresh.library.total) > 0,
        trigger: closeAddMenu(button),
        active: current,
        done: (message, itemId) => finishCollected(c, workspaceId, message, itemId)
      });
      return;
    }
    // A read-only Base still shows what was saved in it.
    if (/^collected(-|$)/.test(press) && fresh?.collected) {
      const { openCollected } = await import('./music-collected.js');
      if (!current() || !root.isConnected) return;
      await openCollected({
        id: workspaceId,
        slug: c.workspaceSlug(),
        itemId: press.slice('collected-'.length),
        writable: canLinkMusic(c, fresh) && count(fresh.library.total) > 0,
        trigger: button,
        active: current,
        openSong: song =>
          root.ownerDocument.dispatchEvent(new CustomEvent(OPEN_SONGS_EVENT, { detail: { song } })),
        done: (message, itemId) => finishCollected(c, workspaceId, message, itemId)
      });
      return;
    }
    if (press.startsWith('music-') && fresh && canLinkMusic(c, fresh)) {
      const links = await import('./music-links.js');
      if (!current() || !root.isConnected) return;
      const trigger = closeAddMenu(button);
      const folders =
        press === 'music-folders' || press === 'music-add-folders' || press === 'music-check';
      const done = (message, listed) => finishMusic(c, workspaceId, message, listed);
      const reviewTools = async () => {
        if (!current() || c.experienceChecking) return;
        c.experienceChecking = true;
        try {
          const updated = await currentExperience(workspaceId);
          if (!current()) return;
          const shown = folders ? fresh : previous;
          await links.reviewMusicTools(shown.music_tools, updated?.music_tools, current);
          await done('Your songs stay listed. Reading project details is a separate choice.');
        } catch (e) {
          await done(e.message, true);
        } finally {
          c.experienceChecking = false;
        }
      };
      if (press === 'music-setup') {
        if (!fresh.studio_setup || fresh.studio_setup === 'edit') return done('');
        if (
          fresh.lead?.name !== previous.lead?.name ||
          fresh.guide_revision !== previous.guide_revision
        )
          return done('Your manager changed. Reopen setup to continue.');
        return startStudioJourney({
          view: fresh,
          trigger,
          current,
          done,
          read: async () => {
            const next = await currentExperience(workspaceId);
            return next && canLinkMusic(c, next) ? next : null;
          }
        });
      }
      if (folders)
        links.openMusicLinks({
          id: workspaceId,
          trigger,
          offer: fresh.studio_setup ? null : fresh.music_tools,
          checkAll: press === 'music-check',
          watch: shown => watchFolders(c, workspaceId, shown, links.watchMusicFolders),
          active: current,
          done,
          reviewTools
        });
      if (press === 'music-tools') {
        if (previous.studio_setup) {
          if (!musicPlugin(fresh))
            return done('Plugin availability changed. Check your songs again.');
          await reviewPlugin(c, fresh);
        } else await reviewTools();
      }
      if (press === 'music-names') {
        deferPlugin(previous);
        await done(
          previous.studio_setup
            ? 'Your songs stay listed. Find the plugin in Team and settings.'
            : 'Your song list is ready. Revisit the plugin in Manage folders.'
        );
      }
      return;
    }
    const starred = fresh?.library.shortlist?.projects || [];
    if (press.startsWith('unstar-') && fresh && canLinkMusic(c, fresh)) {
      const project = starred.find(p => p.id === press.slice(7));
      if (project) return void (await unstar(c, project));
    }
    let review = null;
    // The suggestion count is a shortcut to the same list as Browse songs.
    // If someone finished reviewing meanwhile, show the refreshed library.
    if (fresh && canLinkMusic(c, fresh) && press === 'review-tags' && fresh.library.total)
      review = {
        type: OPEN_SONGS_EVENT,
        detail: { view: fresh.library.highlights?.suggested ? 'suggested' : 'all' }
      };
    if (fresh && canLinkMusic(c, fresh) && press.startsWith('highlight-')) {
      const song = press.slice('highlight-'.length);
      if (highlightRows(fresh.library).some(p => p.id === song))
        review = { type: OPEN_SONGS_EVENT, detail: { song } };
    }
    if (fresh && press === 'list' && fresh.library.total)
      review = { type: OPEN_SONGS_EVENT, detail: musicOverview(c) ? { view: 'all' } : {} };
    if (fresh && press === 'shortlist' && starred.length)
      review = { type: OPEN_SONGS_EVENT, detail: { view: 'shortlist' } };
    // The question opens Ori's own review of it, where Not now is an answer;
    // a reading's result opens Ori's line about it and its one action.
    const line = fresh && !fresh.read_only ? detailsLine(fresh.details, fresh.words) : null;
    if (
      line &&
      line.press === press &&
      line.state === detailsLine(previous?.details, previous?.words)?.state
    )
      review = { type: OPEN_FILL_EVENT, detail: { workspaceId, overview: press === 'details' } };
    if (fresh && press.startsWith('project-')) {
      const project = [...(fresh.library.projects || []), ...starred].find(
        p => p.id === press.slice(8)
      );
      if (project) review = { type: OPEN_SONGS_EVENT, detail: { song: project.id } };
    }
    if (
      fresh &&
      !fresh.read_only &&
      (!fresh.setup || fresh.setup === 'result') &&
      /^offer-\d+$/.test(press)
    ) {
      const index = Number(press.slice(6));
      const offer = actions(fresh)[index];
      if (offer && JSON.stringify(actions(previous)[index]) === JSON.stringify(offer)) {
        if (['choose_active', 'plan_session', 'recap'].includes(offer.action)) {
          const current = () => eligible(c) && c.workspaceId() === workspaceId && c.active;
          const done = async message => {
            if (!current()) return;
            // Choosing songs can add workspaces and change what tiles say:
            // the members, the Map's state and tile facts are read again, as
            // after the Map's own review (no camera move: no ids).
            if (offer.action === 'choose_active') await c.landSetUpProjects?.([]);
            await refreshExperience(c);
            if (!current()) return;
            const status = c.container.querySelector('.home-experience-status');
            if (status) status.textContent = message;
            c.container
              .querySelector('.home-experience-actions > button')
              ?.focus({ preventScroll: true });
          };
          // Choosing the songs binds each song by its own revision, so a
          // reading of their details never invalidates the draft.
          if (offer.action === 'choose_active') {
            const { openActiveSongs } = await import('./home-active-songs.js');
            const reviewTools =
              fresh.music_tools?.display_name && canLinkMusic(c, fresh)
                ? async () => {
                    const { reviewMusicTools } = await import('./music-links.js');
                    const next = await currentExperience(workspaceId);
                    return reviewMusicTools(fresh.music_tools, next?.music_tools, current);
                  }
                : null;
            if (current())
              openActiveSongs({ view: fresh, offer, trigger: button, current, done, reviewTools });
            return;
          }
          openManagerReview({
            view: fresh,
            offer,
            trigger: button,
            current,
            check: async () => {
              const next = await currentExperience(workspaceId);
              return (
                next &&
                !next.read_only &&
                next.library.revision === fresh.library.revision &&
                JSON.stringify(actions(next)[index]) === JSON.stringify(offer)
              );
            },
            done
          });
          return;
        }
      }
    }
    if (!review) {
      c.homeExperience = fresh;
      c.render();
      const status = c.container.querySelector('.home-experience-status');
      if (status) status.textContent = 'This Base changed. Review the current options.';
      return;
    }
    root.ownerDocument.dispatchEvent(new CustomEvent(review.type, { detail: review.detail }));
  });
}
