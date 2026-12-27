// The Music Base's own panels on Overview: what the owner has collected before
// any song needs a workspace. Pure drawing from the owner's experience view;
// home-experience.js re-reads that view and owns every press.
import { chromeText as text } from './workspace-command-chrome.js';
import { lowerNoun } from './library-open.js';
import { starLabel } from './library-stars.js';
import { kindLine } from './music-collected.js';

const count = n => (Number.isInteger(n) && n > 0 ? n : 0);
const songs = (words, n) => n + ' ' + lowerNoun(words, { plural: n !== 1 });
const folders = n => n + (n === 1 ? ' folder' : ' folders');

const press = (name, label) =>
  `<button type="button" data-home-press="${name}">${text(label)}</button>`;

/** isMusicBase says the pinned Home is the reviewed Music one. */
export function isMusicBase(status) {
  return (
    status?.program_id === 'music-producer-assistant' &&
    status?.provider?.plugin_id === 'music-project-management'
  );
}

/**
 * folderLines says what the linked folders' newest listings left, one line per
 * state. A folder nobody listed, one listed in part and one whose listing did
 * not finish are never told as "no songs".
 */
export function folderLines(state = {}) {
  const lines = [];
  const add = (n, one, many) => {
    if (count(n)) lines.push(n === 1 ? '1 folder ' + one : n + ' folders ' + many);
  };
  add(state.listing, 'is being listed now', 'are being listed now');
  add(state.unlisted, 'is not listed yet', 'are not listed yet');
  add(state.partial, 'was only partly listed', 'were only partly listed');
  add(state.failed, 'did not finish listing', 'did not finish listing');
  add(state.needs_review, 'needs a review', 'need a review');
  return lines;
}

/**
 * shortlistPanel is the newest starred songs that are still in a linked folder
 * or a connected workspace. A read-only Base shows them with no way to change.
 */
export function shortlistPanel(view, writable) {
  const { library, words } = view;
  const total = count(library.shortlist?.total);
  const rows = (library.shortlist?.projects || [])
    .map(project => {
      const where = [project.folder, project.app || project.format].filter(Boolean).join(' · ');
      const star = writable
        ? `<button type="button" class="music-star" aria-pressed="true" data-home-press="unstar-${text(project.id)}" aria-label="${text(starLabel(project.name, true))}"><span aria-hidden="true">★</span></button>`
        : '<span class="music-star" aria-hidden="true">★</span>';
      return `<li><button type="button" data-home-press="project-${text(project.id)}"><span><strong>${text(project.name)}</strong><small>${text(where)}</small></span></button>${star}</li>`;
    })
    .join('');
  const noun = lowerNoun(words, { plural: true });
  const empty = count(library.total)
    ? `<p>Star the ${text(noun)} you may want to work on. They stay here while you decide.</p>${writable ? `<p class="music-base-foot">${press('list', 'Choose from all ' + noun)}</p>` : ''}`
    : `<p>Star ${text(noun)} here once you link the folders that hold them.</p>`;
  const more = total
    ? `<button type="button" data-home-press="shortlist">View shortlist <span aria-hidden="true">→</span></button>`
    : '';
  return `<section class="home-experience-panel music-base-shortlist" aria-labelledby="musicBaseShortlist"><header><h3 id="musicBaseShortlist" tabindex="-1">Shortlist (${total})</h3>${more}</header>
    ${rows ? '<ul>' + rows + '</ul>' : empty}
    ${writable ? `<p class="music-base-foot">${press('music-project', 'Choose a project')}</p>` : ''}<p role="status" class="music-shortlist-status"></p></section>`;
}

// The first invitation comes from the entire listing, never the active set.
// An open session or the person's existing focus still has the lead.
export function libraryLead(view) {
  const { library: l } = view;
  if (!l.total || l.active || l.offers?.some(o => o.action === 'recap')) return null;
  const n = count(l.listed);
  const h = l.highlights;
  const held = count(l.held);
  const intro = !n
    ? 'Manage your folders to update the list.'
    : h?.suggested
      ? `Song and folder names suggest tags for ${songs(view.words, h.suggested)}. Review them before saving.`
      : h?.untagged
        ? `${songs(view.words, h.untagged)} ${h.untagged === 1 ? 'has' : 'have'} no tags yet. Add tags to find music by genre, type or mood.`
        : 'Explore the songs in your library or plan a session when you’re ready.';
  return {
    heading: 'Your music at a glance',
    copy: intro + (held ? ` ${songs(view.words, held)} on hold. Their history is safe.` : ''),
    controls: `<div class="home-experience-actions">${tagButton(h)}${press('list', 'Browse songs')}</div>`
  };
}

function tagButton(h) {
  return h?.untagged
    ? press('review-tags', h.suggested ? 'Review suggested tags' : 'Add tags')
    : '';
}

export function highlightRows(library) {
  const h = library?.highlights;
  return [...(h?.stages || []), ...(h?.pairs || []).flat()];
}

function findings(view, writable) {
  const h = view.library.highlights;
  if (!h || !writable) return '';
  const link = p => press('highlight-' + text(p.id), p.name + (p.folder ? ' · ' + p.folder : ''));
  const groups = (h.pairs || []).map(group => `<li>${group.map(link).join('')}</li>`).join('');
  const stages = (h.stages || [])
    .map(p => `<li>${link(p)}<span>${text(p.stage)}?</span></li>`)
    .join('');
  const remaining = count(h.untagged) - count(h.suggested);
  const summary = [
    h.recent ? h.recent + ' saved in the last 7 days' : '',
    h.suggested ? h.suggested + ' with suggested tags' : '',
    remaining > 0 ? remaining + ' without tag suggestions' : ''
  ].filter(Boolean);
  if (!summary.length && !stages && !groups && !h.untagged) return '';
  return `<div class="music-findings">${summary.length ? '<p>' + text(summary.join(' · ')) + '</p>' : ''}
    ${!libraryLead(view) ? tagButton(h) : ''}
    ${
      groups
        ? `<details><summary>Possible versions (${count(h.similar)} ${h.similar === 1 ? 'group' : 'groups'})</summary>
    <p>Similar titles only. Open a song to compare. Nothing is merged.${h.similar > 5 ? ' Showing the first five groups.' : ''}</p><ul>${groups}</ul></details>`
        : ''
    }
    ${
      stages
        ? `<details><summary>Suggested stages</summary>
    <p>Based on names only. Open a song to set its stage.</p><ul>${stages}</ul></details>`
        : ''
    }</div>`;
}

/** libraryPanel is the songs the linked folders show, and the way to both. */
export function libraryPanel(view, writable, watching = false) {
  const { library, words } = view;
  const linked = count(library.linked_folders);
  const total = count(library.total);
  const listed = Math.min(count(library.listed), total);
  const lines = folderLines(library.folders);
  const all = total
    ? `<button type="button" data-home-press="list">All ${text(songs(words, total))} <span aria-hidden="true">→</span></button>`
    : '';
  const summary = linked
    ? `<p class="music-base-count"><strong>${text(folders(linked))} linked</strong> · ${text(songs(words, listed))} listed</p>`
    : '<p>No folders linked yet. Link the folders that hold your projects. Your files stay where they are.</p>';
  // The list also keeps songs that no linked folder shows any more.
  const kept =
    total > listed
      ? `<p>${text(songs(words, total - listed))} in the full list ${total - listed === 1 ? 'is' : 'are'} not in a linked folder.</p>`
      : '';
  const reading = view.details_on
    ? '<p>Song details are on, so listing also reads them from your project files. Change that in Team and settings.</p>'
    : '';
  const check = linked
    ? watching
      ? press('music-stop', 'Stop automatic checks')
      : press('music-check', 'Check for changes')
    : '';
  const manage = !writable
    ? ''
    : `<p class="music-base-foot">${press('music-folders', linked || count(library.folders?.needs_review) ? 'Manage folders' : 'Link folders')}${check}</p>`;
  return `<section class="home-experience-panel music-base-library" aria-labelledby="musicBaseLibrary"><header><h3 id="musicBaseLibrary">Song library</h3>${all}</header>
    ${summary}${lines.length ? '<ul class="music-base-states">' + lines.map(line => '<li>' + text(line) + '</li>').join('') + '</ul>' : ''}${kept}${findings(view, writable)}${reading}${watching && writable ? '<p>Checking for changes every 15 minutes while Overview is visible.</p>' : ''}${manage}<p class="music-check-result" role="status"></p></section>`;
}

/**
 * collectedPanel is the newest ideas and web references. Notes that could not
 * be read are told as that, never as none.
 */
export function collectedPanel(view) {
  const { collected } = view;
  const total = count(collected?.total);
  const rows = (collected?.items || [])
    .map(item => {
      const line = [kindLine(item), item.song && 'About ' + item.song.name];
      return `<li><button type="button" data-home-press="collected-${text(item.id)}"><span><strong>${text(item.title)}</strong><small>${text(line.filter(Boolean).join(' · '))}</small></span></button></li>`;
    })
    .join('');
  const none = collected
    ? '<p>Keep a first idea or a web page here. Neither needs a folder or a workspace.</p>'
    : '<p>Your ideas and references could not be read. Reload to try again.</p>';
  const more = total
    ? '<button type="button" data-home-press="collected">View all <span aria-hidden="true">→</span></button>'
    : '';
  return `<section class="home-experience-panel music-base-collected" aria-labelledby="musicBaseCollected"><header><h3 id="musicBaseCollected" tabindex="-1">Ideas &amp; references${collected ? ` (${total})` : ''}</h3>${more}</header>
    ${rows ? '<ul>' + rows + '</ul>' : none}<p role="status" class="music-collected-status"></p></section>`;
}

/** addMenu is every way to add something to the Base, folders or not. */
export function addMenu() {
  const item = (name, label, hint) =>
    `<button type="button" data-home-press="${name}">${label}<small>${hint}</small></button>`;
  return (
    '<details class="music-add"><summary>Add to Base</summary><div>' +
    item('music-add-folders', 'Link folders', 'List songs where they are') +
    item('music-idea', 'Song idea', 'A title and a first thought') +
    item('music-reference', 'Web reference', 'An address worth coming back to') +
    item('music-project', 'Choose a project', 'Review a song or start from scratch') +
    item('music-workspace', 'New workspace', 'For a project with its own goal and files') +
    '</div></details>'
  );
}
