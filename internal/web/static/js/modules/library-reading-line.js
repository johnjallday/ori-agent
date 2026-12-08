// The Songs list's one quiet line about the reading (home-songs-habits): how
// many songs sit in folders no reading covers, with Suggest groups; that the
// manager is reading; or that a review waits, with the way to it. It is never
// a notification, a badge or a dialog.
import { lowerNoun } from './library-open.js';

const count = value => (Number.isInteger(value) && value > 0 ? value : 0);

/** What an asked read that ended at a limit, or on an error, says. */
export function askedEndWords(asked) {
  if (!asked || asked.status === 'started') return '';
  switch (asked.reason) {
    case 'time_limit':
    case 'token_limit':
    case 'step_limit':
      return 'Your manager’s read stopped at its limit; the review shows what it found.';
    case 'model_error':
      return 'Your manager’s model did not answer, so it suggested nothing. Ask again later.';
    case 'interrupted':
      return 'Your manager’s read was cut off when Ori stopped. Ask again.';
    default:
      return '';
  }
}

/**
 * The line as it reads now. reading is the summary's reading; asking says
 * this page pressed Suggest groups and is waiting; message is what the last
 * press or read ended with.
 */
export function readingLineView(
  reading,
  { words, readOnly = false, asking = false, message = '' } = {}
) {
  const many = lowerNoun(words, { plural: true });
  const waiting = count(reading?.waiting);
  if (asking || reading?.asked?.status === 'started')
    return { visible: true, text: 'Your manager is reading your folders…', busy: true };
  if (message) return { visible: true, text: message, open: waiting > 0 };
  if (waiting)
    return {
      visible: true,
      text: `A review of how your ${many} are organised is waiting.`,
      open: true
    };
  const n = count(reading?.uncovered);
  if (!n) return { visible: false };
  const words_ = `${n} ${lowerNoun(words, { plural: n !== 1 })} ${n === 1 ? 'is' : 'are'} in folders no reading covers.`;
  if (readOnly) return { visible: true, text: `${words_} This Base can’t be changed right now.` };
  return { visible: true, text: words_, ask: true };
}
