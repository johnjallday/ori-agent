// The picture on a tile. Fill in details in Saved also asks for the preview
// picture a page names: the server fetches it, never this page, and what it
// found waits here as bytes until Keep sends them back. A tile's picture comes
// from Ori by the save's id. No site's address is ever put in an image.

import { drawCover } from './saved-links-board.js';
import { arrive, fact, linkPath, offerLinkName } from './saved-links-details.js';
import {
  el,
  failureText,
  field,
  hintLine,
  linkName,
  rowForm,
  say,
  send,
  tooLong
} from './saved-links-parts.js';

export const picturePath = item => linkPath(item, '/picture');

export const pictureHint = host =>
  hintLine(
    `Fill in details contacts ${host} once, now, to find a name and a picture. The picture may come from another address that page names, which Ori only learns by reading it.`
  );

const NO_PICTURE = {
  none: 'That page names no picture.',
  blocked: 'The picture it names is at an address Ori won’t contact.',
  too_large: 'The picture it names is too large.',
  unusable: 'What it names isn’t a picture Ori can use.',
  timeout: 'The picture took too long.',
  refused: 'The site didn’t give Ori the picture it names.',
  unreachable: 'Ori couldn’t reach the picture it names.'
};

/**
 * What a read says of a picture: `data` and the `host` it came from, `same` when
 * the save has it already, or `why` there is none. All are empty when the page
 * itself was not read, which has its own reason.
 */
export function pictureIn(reply) {
  const { data = '', host = '', same = false, problem = '' } = (reply.ok && reply.picture) || {};
  return { data, host, same, why: problem && (NO_PICTURE[problem] || NO_PICTURE.unreachable) };
}

export const pictureData = data => `data:image/jpeg;base64,${data}`;

/** Nothing is said here about what a picture shows: Ori does not know. */
export function pictureNode(source) {
  const node = el('img');
  node.alt = '';
  node.decoding = 'async';
  node.src = source;
  return node;
}

// ---- on a tile ----

// Copies that could not be shown, by save and version. Each shows the drawn
// cover, and counts as no picture until this page is loaded again or a read
// finds that Ori has the copy after all.
const broken = new Set();
const copyOf = item => `${item.id} ${item.picture}`;

export const hasPicture = item => Boolean(item.picture) && !broken.has(copyOf(item));

/** Ori says it has this copy. Returns whether it had counted as none here. */
export const showAgain = item => broken.delete(copyOf(item));

/** The cover of a tile: its kept picture, or the drawing. */
export function coverOf(item, lost) {
  if (!hasPicture(item)) return drawCover(item);
  const cover = el('div', 'saved-links-cover');
  cover.dataset.picture = '';
  // The version makes the page ask again for another picture of the same save.
  const image = pictureNode(`${picturePath(item)}?v=${encodeURIComponent(item.picture)}`);
  image.loading = 'lazy'; // and so never asked for in the list, which hides it
  image.addEventListener('error', () => {
    broken.add(copyOf(item));
    if (cover.isConnected) lost();
  });
  cover.append(image);
  return cover;
}

// ---- what was found ----

const HAS_IT = 'It has this picture already.';

/** What to say when there is nothing to offer. */
export function nothingFound(found, picture) {
  const about = picture.same ? HAS_IT : picture.why;
  const parts = found.name
    ? [`${found.host} gives it the name it already has.`, about]
    : [about, found.why];
  return parts.filter(Boolean).join(' ');
}

const isNew = (found, link) => Boolean(found.name) && found.name !== link.title;

/** Offers what a read found. Returns false when there is nothing to offer. */
export function offerFound(row, node, change) {
  const { link, found, picture } = change;
  if (picture.data) {
    arrive(node, () => offerPicture(row, change));
  } else if (isNew(found, link)) {
    const note = picture.same ? HAS_IT : picture.why;
    arrive(node, () => offerLinkName(row, { ...change, note }));
  } else {
    return false;
  }
  return true;
}

function shown(label, source) {
  const node = el('figure', 'saved-links-shown');
  const image = pictureNode(source);
  image.addEventListener('error', () => node.remove());
  node.append(image);
  if (label) node.append(el('figcaption', 'saved-links-hint', label));
  return node;
}

function choice(label, on) {
  const node = el('label', 'saved-links-check');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = on;
  node.append(input, el('span', '', label));
  return { node, input };
}

/**
 * Offers a found picture, beside the one the save has. A name found with it can
 * be kept in the same press, and each can be left out. A name the person gave
 * stays unless they choose the new one. `chosen` is what they had chosen, when
 * the offer is drawn again.
 */
function offerPicture(row, change) {
  const { link, found, picture, put, done, cancel } = change;
  const chosen = change.chosen || { withName: !link.title, name: found.name };
  const named = isNew(found, link);
  const first = fact('Picture from', picture.host);
  const pictures = el('div', 'saved-links-pictures');
  if (hasPicture(link)) {
    pictures.append(shown('Its picture now', `${picturePath(link)}?v=${link.picture}`));
  }
  pictures.append(shown(hasPicture(link) ? 'The one found' : '', pictureData(picture.data)));
  const controls = [first, pictures];
  const withPicture = choice('Use this picture', true);
  const withName = choice('Use this name', chosen.withName);
  const name = el('input');
  if (named) {
    controls.push(withPicture.node, field(`${found.host} calls it`, name, chosen.name));
    if (link.title) controls.push(fact('Its name now', link.title));
    controls.push(withName.node);
  }
  return rowForm(row, {
    heading: linkName(link),
    controls,
    label: !named && hasPicture(link) ? 'Replace the picture' : 'Keep',
    back: 'Dismiss',
    focus: first,
    cancel,
    async submit() {
      const useName = named && withName.input.checked;
      const usePicture = !named || withPicture.input.checked;
      if (!useName && !usePicture) return 'Choose what to keep, or press Dismiss.';
      if (useName) {
        const problem = name.value.trim()
          ? tooLong({ title: name.value })
          : 'Type a name, or leave the name out.';
        if (problem) return problem;
      }
      let kept = null;
      if (usePicture) {
        // Kept already by an earlier press, it is only confirmed again.
        kept = await keepPicture(link, picture.data);
        if (kept.code === 'changed') {
          put(kept);
          const now = kept.item.picture
            ? 'Its picture was changed in another window. Press again to use the one found, or Dismiss to leave it.'
            : 'Its picture was taken off in another window. Press again to keep the one found, or Dismiss to leave it.';
          const again = {
            ...change,
            link: kept.item,
            chosen: { withName: withName.input.checked, name: name.value }
          };
          say(offerPicture(row, again).message, now, true);
          return '';
        }
        if (!kept.ok) return keepFailure(kept.code);
        put(kept);
      }
      if (useName) {
        const reply = await send('PATCH', linkPath(link), {
          title: name.value,
          note: link.note,
          revision: link.revision
        });
        const first = kept ? 'The picture is kept. ' : '';
        if (reply.code === 'changed') {
          put(reply);
          const again = {
            ...change,
            link: reply.item,
            found: { ...found, name: name.value.trim() }
          };
          const text = `${first}This was changed in another window. Its name is now ${reply.item.title ? `“${reply.item.title}”` : 'empty'}. Press again to use the one here, or Dismiss to leave it.`;
          say(offerLinkName(row, again).message, text, true);
          return '';
        }
        if (!reply.ok) {
          return first + failureText(reply.code, 'Ori couldn’t confirm the name. Try again.');
        }
        kept = reply;
      }
      done(row, kept, 'title');
      if (usePicture) change.kept(row);
      return '';
    }
  });
}

/** Keeps a found picture in place of the one the person was looking at. */
export async function keepPicture(item, data) {
  const reply = await send('PUT', picturePath(item), { data, expected: item.picture });
  if (reply.ok) broken.delete(copyOf(reply.item)); // it was stored anew
  return reply;
}

export const takeOffPicture = item => send('DELETE', picturePath(item));

export function keepFailure(code) {
  if (code === 'invalid') return 'Ori can’t use this picture after all. Nothing was changed.';
  return failureText(code, 'Ori couldn’t confirm the picture. Try again: twice changes nothing.');
}
