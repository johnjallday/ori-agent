// What the composer needs to know about a chat message that was not sent: why,
// in words, and that nothing of it was kept, so the typed text goes back into
// the box. The server decides (internal/chathttp/chat_pictures.go).

// The largest message POST /api/chat reads (maxChatBodyBytes on the server).
// Checked here too, because a server that stops reading a large upload can show
// up in the browser as a lost connection instead of its answer.
export const CHAT_BODY_LIMIT = 56 * 1024 * 1024;

export const TOO_LARGE_LINE =
  'Not sent. These attachments are too large for one message. Remove one, or send them in separate messages.';

const PICTURE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif'];

function notSentError(line) {
  const error = new Error(line);
  error.notSent = true;
  return error;
}

/** Whether an attachment may be a picture, by its name or type. */
export function isPicture(file) {
  const type = String(file?.type || '').toLowerCase();
  const extension = String(file?.name || '')
    .split('.')
    .pop()
    .toLowerCase();
  return (
    PICTURE_EXTENSIONS.includes(extension) ||
    (type.startsWith('image/') && !type.startsWith('image/svg'))
  );
}

/** The error for a request body the server would not read, or null. */
export function tooLargeToSend(body) {
  return new Blob([body]).size > CHAT_BODY_LIMIT ? notSentError(TOO_LARGE_LINE) : null;
}

/** The error for a response that is not ok: the server's own words when it has any. */
export async function chatResponseError(response) {
  let answer = null;
  try {
    answer = await response.json();
  } catch (_error) {
    // Not JSON: only the status is known.
  }
  const words = typeof answer?.message === 'string' ? answer.message.trim() : '';
  if (words && answer.details?.not_sent === true) return notSentError(words);
  return new Error(words || `HTTP ${response.status}: ${response.statusText}`);
}

/** The text for the box: what was not sent, before anything typed since. */
export function restoredText(notSent, typedSince) {
  return String(typedSince || '').trim() ? `${notSent}\n${typedSince}` : notSent;
}

// app.js is a classic script and reaches this module through one global.
if (typeof window !== 'undefined') {
  window.OriChatNotSent = Object.freeze({
    isPicture,
    tooLargeToSend,
    responseError: chatResponseError,
    restoredText
  });
}
