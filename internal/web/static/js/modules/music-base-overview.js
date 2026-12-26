// The Music Base's own panels on Overview: what the owner has collected before
// any song needs a workspace. Pure drawing from the owner's experience view;
// home-experience.js re-reads that view and owns every press.
import { chromeText as text } from './workspace-command-chrome.js';
import { lowerNoun } from './library-open.js';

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

/** libraryPanel is the songs the linked folders show, and the way to both. */
export function libraryPanel(view, writable) {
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
  const manage = !writable
    ? ''
    : `<p class="music-base-foot">${press('music-folders', linked || count(library.folders?.needs_review) ? 'Manage folders' : 'Link folders')}</p>`;
  return `<section class="home-experience-panel music-base-library" aria-labelledby="musicBaseLibrary"><header><h3 id="musicBaseLibrary">Song library</h3>${all}</header>
    ${summary}${lines.length ? '<ul class="music-base-states">' + lines.map(line => '<li>' + text(line) + '</li>').join('') + '</ul>' : ''}${kept}${reading}${manage}</section>`;
}

/** addMenu is every way to add something to the Base, folders or not. */
export function addMenu() {
  const item = (name, label, hint) =>
    `<button type="button" data-home-press="${name}">${label}<small>${hint}</small></button>`;
  return (
    '<details class="music-add"><summary>Add to Base</summary><div>' +
    item('music-add-folders', 'Link folders', 'List songs where they are') +
    item('music-idea', 'Song idea', 'A title and a first thought') +
    item('music-workspace', 'New workspace', 'For a project with its own goal and files') +
    '</div></details>'
  );
}
