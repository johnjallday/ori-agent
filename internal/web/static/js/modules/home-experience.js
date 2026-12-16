// Host-owned presentation. A contribution is inert copy, a checked PNG and
// an ordered selection of native reviews. It has no window or event channel.
import { openManagerReview } from './home-manager-review.js';
import { chromeText as text } from './workspace-command-chrome.js';
import { OPEN_SONGS_EVENT } from './home-songs.js';
import { lowerNoun, songFactsLabel } from './library-open.js';
import { OPEN_FILL_EVENT } from './base-fill-events.js';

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

async function currentExperience(id) {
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

function projectPanel({ library, overview, words }) {
  const labels = new Map(overview.stages.map(stage => [stage.id, stage.label]));
  const rows = (library.projects || [])
    .map(project => {
      const offline = ['unavailable', 'revoked_source'].includes(project.availability);
      const detail = [
        offline && 'Folder unavailable',
        library.active ? project.next_action : project.format,
        songFactsLabel(project.facts, words)
      ]
        .filter(Boolean)
        .join(' · ');
      const date = project.last_saved_at
        ? new Date(project.last_saved_at).toLocaleDateString()
        : '';
      return `<li><button type="button" data-home-press="project-${text(project.id)}">
      <span class="home-experience-project"><strong>${text(project.name)}</strong><small>${text(detail)}</small></span>
      <small>${text(library.active ? labels.get(project.stage) || '—' : date)}</small>
      <span aria-hidden="true">›</span></button></li>`;
    })
    .join('');
  const heading = library.active ? overview.active : overview.recent;
  const more = library.total
    ? `<button type="button" data-home-press="list">All ${text(library.total)} ${text(lowerNoun(words, { plural: library.total !== 1 }))} <span aria-hidden="true">→</span></button>`
    : '';
  return `<section class="home-experience-panel"><header><h3>${text(heading)}</h3>${more}</header>
    ${rows ? '<ul>' + rows + '</ul>' : '<p>' + text(library.total ? 'No saved dates available.' : overview.empty) + '</p>'}
    </section>`;
}

function actions(view) {
  const offers = [...(view.library.offers || [])];
  for (const action of ['choose_active', 'plan_session']) {
    const label = view.manual?.[action];
    if (label && view.library.total && !offers.some(o => o.action === action))
      offers.push({ action, label });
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
  const other =
    offers.length > 1
      ? `<details><summary>${text(view.overview.other)}</summary>${offers
          .slice(1)
          .map((offer, i) => button(offer, i + 1))
          .join('')}</details>`
      : '';
  return `<div class="home-experience-actions">${button(offers[0], 0)}${other}</div>`;
}

export function experienceHTML(c, teamHTML, more = '') {
  const view = c.homeExperience;
  if (!view || !eligible(c) || view.workspace_id !== c.workspaceId()) return '';
  const { overview, library, lead } = view;
  const offer =
    view.read_only || (view.setup && view.setup !== 'result') ? null : library.offers?.[0];
  const heading =
    view.setup && view.setup !== 'result'
      ? 'Finish setting up your Base'
      : offer?.title || overview.welcome;
  const intro =
    view.setup && view.setup !== 'result'
      ? 'Continue from the last completed step.'
      : overview.intro;
  const lines = evidence(offer, intro).filter(Boolean).map(text).join(' · ');
  const face = lead
    ? c.agentCharacterHTML({ name: lead.name, tone: 'idle', appearance: lead.appearance }, 'roster')
    : '';
  const who = lead
    ? `<div class="home-experience-lead">${face}<span><strong>${text(lead.name)}</strong><small>Lead manager</small></span></div>`
    : '';
  const receipt = Number.isInteger(view.listed)
    ? `<p class="home-experience-result">${view.partial ? 'Partial list · ' : ''}${view.listed} ${text(lowerNoun(view.words, { plural: view.listed !== 1 }))} listed</p>`
    : '';
  const counts = view.last_fill;
  const detailState = view.filling
    ? 'Reading approved details…'
    : counts
      ? [
          'Last read · ' + counts.filled + ' read',
          counts.unreadable && counts.unreadable + ' unreadable',
          counts.too_large && counts.too_large + ' too large',
          counts.changed && counts.changed + ' changed',
          counts.failed && counts.failed + ' failed',
          counts.left && counts.left + ' left'
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
  const panels = overview.panels
    .map(kind => (kind === 'projects' ? projectPanel(view) : teamHTML(overview.team)))
    .join('');
  return `<div class="ws-cmd-layout ws-cmd-overview home-experience" data-first="${text(overview.panels[0])}">
    <section class="home-experience-hero"><div>${who}<h2>${text(heading)}</h2>${receipt}${detailState ? '<p>' + text(detailState) + '</p>' : ''}<p>${lines}</p>${offersHTML(view)}</div>
    <img src="${png(view.artwork)}" alt="${text(view.alt)}"></section>
    ${panels}<p role="status" class="home-experience-status"></p>${more}</div>`;
}

export function bindExperience(c, root) {
  if (!c.homeExperience || !root.matches?.('.home-experience')) return;
  root.addEventListener('click', async event => {
    const button = event.target.closest('[data-home-press]');
    if (!button || c.experienceChecking) return;
    const press = button.dataset.homePress;
    const previous = c.homeExperience;
    const workspaceId = c.workspaceId();
    const revision = c.experienceRequest;
    c.experienceChecking = true;
    button.setAttribute('aria-busy', 'true');
    const fresh = await currentExperience(workspaceId);
    c.experienceChecking = false;
    button.removeAttribute('aria-busy');
    if (
      !root.isConnected ||
      revision !== c.experienceRequest ||
      c.workspaceId() !== workspaceId ||
      !eligible(c)
    )
      return;
    if (press === 'continue' && fresh?.setup && fresh.setup !== 'result' && !fresh.read_only) {
      c.setCommandViewMode('map');
      return;
    }
    let review = null;
    if (fresh && press === 'list' && fresh.library.total)
      review = { type: OPEN_SONGS_EVENT, detail: {} };
    if (fresh && press.startsWith('project-')) {
      const project = fresh.library.projects?.find(p => p.id === press.slice(8));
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
        if (offer.action === 'review_details') {
          review = { type: OPEN_FILL_EVENT, detail: { workspaceId, overview: true } };
        } else if (['choose_active', 'plan_session', 'recap'].includes(offer.action)) {
          const current = () => eligible(c) && c.workspaceId() === workspaceId && c.active;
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
            done: async message => {
              if (!current()) return;
              await refreshExperience(c);
              if (!current()) return;
              const status = c.container.querySelector('.home-experience-status');
              if (status) status.textContent = message;
              c.container
                .querySelector('.home-experience-actions > button')
                ?.focus({ preventScroll: true });
            }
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
