// A change to the Documents guide that the manager suggests under a reply.
//
// The card shows what BASE.md says now and what it would say. The owner edits,
// saves or dismisses it. Nothing else in the conversation can apply it: Save
// sends the reviewed wording with the revision it was compared to, and a guide
// that changed since is shown again instead of being replaced.

import { guideRequest } from './base-guide-request.js';
import { guideExport } from './documents-guide.js';
import { checkWords } from './documents-private-words.js';
import { guideLimit, maxSections, oneLine, size } from './documents-questions.js';
import { NOT_NOW } from './personal-assistant-reply-offer.js';

export const GUIDE_UPDATE_ATTR = 'data-guide-update';

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** The guide with one section's guidance changed or added, or why it can't be saved. */
export function guideWith(state, section, text) {
  const teach = `“Teach ${state.manager}” in the Documents Overview`;
  if (!['saved', 'new', 'missing'].includes(state.guide_file))
    return { blocked: `BASE.md has changes you haven’t approved. Check it with ${teach}.` };
  const original = state.project_guide;
  const rows = (original?.projects || []).map(p => ({
    title: p.title,
    body: p.description,
    checked: true
  }));
  const now = rows.find(row => same(row.title, section));
  const before = now?.body;
  if (now) now.body = text;
  else if (rows.length < maxSections) rows.push({ title: section, body: text, checked: true });
  else return { blocked: `BASE.md already has ${maxSections} sections. Make room with ${teach}.` };
  const unchanged = before !== undefined && oneLine(text) === before;
  return { before, unchanged, ...guideExport(rows, original) };
}

/**
 * Draws the suggestion under its reply. It takes the place of an earlier one,
 * as the server keeps only the newest open. `decline()` resolves true once the
 * dismissal is recorded and `afterClose` returns focus to the drawer.
 */
export function showGuideUpdate(
  conversation,
  row,
  update,
  { doc = globalThis.document, request, decline, afterClose } = {}
) {
  const bubble = row?.firstElementChild;
  if (!bubble || !update?.message_id || !update.section || !update.guidance) return null;
  for (const old of conversation.querySelectorAll(`[${GUIDE_UPDATE_ATTR}]`)) old.remove();
  const node = (tag, text = '', name = '') => {
    const el = doc.createElement(tag);
    el.textContent = text;
    if (name) el.className = `personal-assistant-message__${name}`;
    return el;
  };
  const id = `guide-update-${update.message_id}`;
  const box = node('section', '', 'offer personal-assistant-guide-update');
  box.setAttribute(GUIDE_UPDATE_ATTR, '');
  const title = node('h3', 'Update your guide?');
  title.id = id;
  box.setAttribute('aria-labelledby', id);
  const about = node('p', update.section);
  const now = node('del', '');
  const area = node('textarea', '', '');
  area.className = 'form-control';
  area.rows = 3;
  area.value = update.guidance;
  area.setAttribute('aria-label', `Guidance for ${update.section}`);
  const left = node('small', '');
  left.id = `${id}-left`;
  area.setAttribute('aria-describedby', left.id);
  const save = node('button', 'Save to BASE.md');
  save.type = 'button';
  save.className = 'btn btn-primary personal-assistant-message__offer-send';
  const later = node('button', NOT_NOW, 'action personal-assistant-message__offer-dismiss');
  later.type = 'button';
  const actions = node('div', '', 'offer-actions');
  actions.append(save, later);
  const status = node('p', '', 'offer-status');
  status.setAttribute('role', 'status');
  box.append(title, about, now, area, left, actions, status);
  bubble.append(box);

  let state = null;
  let working = false;
  function redraw() {
    const over = size(area.value) - guideLimit;
    left.textContent = over > 0 ? `Shorten by ${over}` : `${size(area.value)} / ${guideLimit}`;
    area.setAttribute('aria-invalid', String(over > 0));
    const next = state ? guideWith(state, update.section, area.value) : {};
    now.textContent = next.before || '';
    now.hidden = !next.before;
    about.textContent = state && !next.before ? `${update.section} · New section` : update.section;
    save.disabled = working || !next.guide || next.unchanged;
    later.disabled = area.readOnly = working;
    return next;
  }
  async function load(notice = '') {
    try {
      state = await guideRequest(update.workspace_id, null, request);
      status.textContent = redraw().blocked || notice;
    } catch (_) {
      state = null;
      redraw();
      status.textContent = 'Couldn’t check BASE.md. ';
      const again = node('button', 'Try again', 'action');
      again.type = 'button';
      again.addEventListener('click', () => {
        status.textContent = '';
        void load();
      });
      status.append(again);
    }
  }
  function settle(message) {
    box.replaceChildren(status);
    status.textContent = message;
    afterClose?.();
  }
  area.addEventListener('input', () => {
    status.textContent = '';
    redraw();
  });
  // Escape leaves the field. It must not close the drawer and lose the edit.
  area.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    (save.disabled ? later : save).focus();
  });
  save.addEventListener('click', () => {
    const { guide } = redraw();
    if (working || !guide) return undefined;
    // The manager wrote the suggestion. An edit is in the owner's own words.
    const edited = oneLine(area.value) !== oneLine(update.guidance);
    return checkWords(edited ? [area.value] : [], {
      manager: state.manager,
      status,
      button(label, fn) {
        const control = node('button', label, 'action');
        control.type = 'button';
        control.addEventListener('click', fn);
        return control;
      },
      save: write,
      back: () => area.focus()
    });
  });
  async function write() {
    const { guide } = redraw();
    if (working || !guide) return;
    working = true;
    redraw();
    status.textContent = 'Saving BASE.md…';
    try {
      const result = await guideRequest(
        update.workspace_id,
        {
          action: state.guide_file === 'saved' ? 'replace_documents_guide' : 'save_documents_guide',
          revision: state.revision,
          write_base_md: true,
          project_guide: guide,
          update: update.message_id
        },
        request
      );
      settle(`Saved in BASE.md. ${result.manager} can use it in your chats here.`);
    } catch (error) {
      working = false;
      if (error.status === 410) return settle(error.message);
      if (error.status === 409)
        await load(
          'BASE.md changed, so nothing was saved. Check what it says now, then save again.'
        );
      else {
        redraw();
        status.textContent = error.message;
      }
      area.focus();
    }
  }
  later.addEventListener('click', async () => {
    if (working) return;
    working = true;
    redraw();
    if (await decline?.()) {
      box.remove();
      afterClose?.();
      return;
    }
    working = false;
    redraw();
    status.textContent = 'This could not be dismissed right now. Try again.';
  });
  redraw();
  void load();
  return box;
}

/** Records "Not now" for one reply's suggestion. Resolves true when stored. */
export async function declineGuideUpdate(sessionID, messageID, request = fetch) {
  try {
    const response = await request(
      `/api/sessions/${encodeURIComponent(sessionID)}/guide-update/decline`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_id: messageID })
      }
    );
    return response.ok;
  } catch (_) {
    return false;
  }
}
