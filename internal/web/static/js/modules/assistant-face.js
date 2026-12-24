/*
 * assistant-face.js — whether the hired assistant can think, shown around its
 * face.
 *
 * The page draws the look (the "assistant face" section of ori-guide.css)
 * around the still picture agent-avatar.js draws: asleep with no AI, awake with
 * one, neither while nobody knows. The picture itself shows no state, and no
 * other agent ever gets this look. See the note in character-picker.js.
 *
 * It is set on an element that outlives a redraw of the picture, because the
 * motion runs there: the picture only follows it, so drawing the picture again
 * neither loses the state nor starts the bob over.
 *
 * Three places use it and no others: the hire form (agents-roster.js, a classic
 * script, through window.OriAssistantFace), Home's launcher and the chat's
 * header (personal-assistant-panel.js).
 */

export const FACE_AWAKE = 'awake';
export const FACE_ASLEEP = 'asleep';

// How long the face stays still after the last key.
export const TYPING_HOLD_MS = 1200;

// Set in sessionStorage by a hire, for the one hop on the Home it lands on. Not
// JUST_HIRED_FLAG: that one is only set while an HQ is still to be built, and
// belongs to the HQ card and the Map walkthrough.
export const HOP_FLAG = 'ori:assistant-face-hop';

// The model availability the drawer reads with the relationship, as a face. An
// answer that is missing is no answer: never asleep by default.
export function modelFace(model) {
  if (model?.available === true) return FACE_AWAKE;
  if (model?.available === false) return FACE_ASLEEP;
  return '';
}

// The hire form's face for hireModelView's answer. A check that runs again
// after the answer was "no AI" (a key being saved, Look again) leaves the face
// asleep until it has a new answer, so a refused key does not look like waking.
export function hireFormFace(view, current = '') {
  if (view?.checking && current === FACE_ASLEEP) return FACE_ASLEEP;
  return view?.face || '';
}

export function currentFace(element) {
  return element?.getAttribute?.('data-assistant-face') || '';
}

export function setFace(element, face) {
  if (!element || currentFace(element) === (face || '')) return;
  if (face) element.setAttribute('data-assistant-face', face);
  else element.removeAttribute('data-assistant-face');
}

const holds = new WeakMap();

// Someone is typing beside the face: it holds still where it is, and goes on a
// moment after the last key.
export function holdFace(element, timers = globalThis) {
  if (!element) return;
  timers.clearTimeout(holds.get(element));
  element.setAttribute('data-assistant-face-held', '');
  holds.set(
    element,
    timers.setTimeout(() => {
      holds.delete(element);
      element.removeAttribute('data-assistant-face-held');
    }, TYPING_HOLD_MS)
  );
}

export function markHop(storage) {
  try {
    storage?.setItem(HOP_FLAG, '1');
  } catch (_) {
    // Without storage the assistant simply does not hop.
  }
}

export function hopWaiting(storage) {
  try {
    return storage?.getItem(HOP_FLAG) === '1';
  } catch (_) {
    return false;
  }
}

export function dropHop(storage) {
  try {
    storage?.removeItem(HOP_FLAG);
  } catch (_) {
    // Nothing was stored.
  }
}

if (typeof window !== 'undefined') {
  window.OriAssistantFace = Object.freeze({
    currentFace,
    hireFormFace,
    holdFace,
    markHop,
    setFace
  });
}
