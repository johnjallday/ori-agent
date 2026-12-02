// One next step as a button (PRD keep-reply-as-note, FR35–FR40).
//
// An entry agent may attach one offer to its reply. The drawer shows it under
// that reply, below Keep: the question (if any), one filled button whose text
// is exactly the message it sends, and "Not now". Both texts are plain text,
// never Markdown or HTML (FR35).
//
// Pressing the button sends its text through the drawer's own Send, as if the
// owner had typed it, and leaves whatever is in the message box alone (FR36,
// FR37). "Not now" records the dismissal and sends nothing (FR38). The offer
// shows only while its reply is the latest message (FR39); the owner's next
// message withdraws it.

export const OFFER_ATTR = 'data-reply-offer';
export const NOT_NOW = 'Not now';
export const DISMISS_FAILED = 'This could not be dismissed right now. Try again.';

function text(value) {
  return String(value ?? '').trim();
}

/** The offer as the drawer shows it, or null when there is nothing to show. */
export function offerView(offer) {
  const reply = text(offer?.reply);
  // A message that starts with "/" is a drawer command (/task, /note) the host
  // would run itself; an offer only ever sends words (FR41).
  if (!reply || reply.startsWith('/')) return null;
  return { messageID: text(offer?.message_id), question: text(offer?.question), reply };
}

/** The drawn message rows of a thread, oldest first. */
function messageRows(conversation) {
  return Array.from(conversation?.children || []).filter(row => row?.dataset?.messageRole);
}

/** Whether a row is the thread's latest message (FR39). */
export function isLatestMessage(conversation, row) {
  const rows = messageRows(conversation);
  return rows.length > 0 && rows[rows.length - 1] === row;
}

/** Removes every offer from the thread: the owner sent something else. */
export function withdrawOffers(conversation) {
  for (const node of Array.from(conversation?.querySelectorAll?.(`[${OFFER_ATTR}]`) || [])) {
    node.remove();
  }
}

/**
 * Draws the offer under its reply row. `send(text)` is the drawer's Send for
 * a prepared message and resolves true once the message went out;
 * `dismiss()` resolves true once "Not now" is recorded. `afterClose` gets
 * focus back to the drawer when the offer leaves.
 */
export function showOffer(
  conversation,
  row,
  offer,
  { doc = globalThis.document, send, dismiss, afterClose } = {}
) {
  const view = offerView(offer);
  const bubble = row?.firstElementChild;
  if (!view || !bubble || !doc || !isLatestMessage(conversation, row)) return null;
  withdrawOffers(conversation);
  const box = doc.createElement('div');
  box.className = 'personal-assistant-message__offer';
  box.setAttribute(OFFER_ATTR, '');
  if (view.messageID) box.dataset.messageId = view.messageID;
  if (view.question) {
    const question = doc.createElement('p');
    question.className = 'personal-assistant-message__offer-question';
    question.textContent = view.question;
    box.append(question);
  }
  const actions = doc.createElement('div');
  actions.className = 'personal-assistant-message__offer-actions';
  const press = doc.createElement('button');
  press.type = 'button';
  press.className = 'btn btn-primary personal-assistant-message__offer-send';
  press.textContent = view.reply;
  const later = doc.createElement('button');
  later.type = 'button';
  later.className = 'personal-assistant-message__action personal-assistant-message__offer-dismiss';
  later.textContent = NOT_NOW;
  const status = doc.createElement('p');
  status.className = 'personal-assistant-message__offer-status';
  status.setAttribute('role', 'status');
  actions.append(press, later);
  box.append(actions, status);
  bubble.append(box);

  let working = false;
  async function act(run) {
    if (working) return;
    working = true;
    press.disabled = true;
    later.disabled = true;
    let done = false;
    try {
      done = (await run()) === true;
    } catch (_) {
      done = false;
    }
    working = false;
    if (done) {
      box.remove();
      afterClose?.();
      return;
    }
    press.disabled = false;
    later.disabled = false;
  }

  press.addEventListener('click', () => {
    void act(() => (typeof send === 'function' ? send(view.reply) : false));
  });
  later.addEventListener('click', () => {
    void act(async () => {
      const ok = typeof dismiss === 'function' ? await dismiss(view) : false;
      if (!ok) status.textContent = DISMISS_FAILED;
      return ok;
    });
  });
  return box;
}

/** Records "Not now" for one reply's offer. Resolves true when stored. */
export async function dismissOffer(sessionID, messageID, { fetchImpl = globalThis.fetch } = {}) {
  if (!text(sessionID) || !text(messageID) || typeof fetchImpl !== 'function') return false;
  try {
    const response = await fetchImpl(
      `/api/sessions/${encodeURIComponent(text(sessionID))}/reply-offer/dismiss`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ message_id: text(messageID) })
      }
    );
    return Boolean(response?.ok);
  } catch (_) {
    return false;
  }
}
