// The question the switch asks before it turns on, and before it adds names to a
// consent that has only the numbers: the same words as the Commander's offer to
// learn the songs. Nothing is read until the owner allows it. An app plugin does
// the reading (assistant-reads-projects FR44, FR45): the question names the
// plugin, says Ori keeps only those facts, and keeps the two limits. Ori has no
// reader of its own, so with no plugin named it says "The app plugin".
//
// It is its own module so every place that asks it (Team and settings, the
// Map's set-up card, the lead's chip; lead-asks-to-learn) says the same words.
export const SONG_DETAILS_QUESTION =
  'The app plugin reads tempo, length, track count, track names, markers and regions from each project file, and Ori keeps only those. Nothing is changed, and audio is not opened. Turning this off clears everything it read.';
export function songDetailsQuestion(songDetails) {
  const reader = String(songDetails?.reader_name || '').trim();
  if (!reader) return SONG_DETAILS_QUESTION;
  return `${reader} reads tempo, length, track count, track names, markers and regions from each project file, and Ori keeps only those. Nothing is changed, and audio is not opened. Turning this off clears everything it read.`;
}
