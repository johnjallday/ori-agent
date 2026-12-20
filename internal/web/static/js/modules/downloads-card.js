// A file's card always works from a listing taken when it opens. These say what
// became of the file since the list, or the notice, that led to it. A matching
// name alone never proves it is the same file.

// Stable for one exact file across listings, renames and restarts.
const identity = row => row.meta?.ticket?.key || '';
// What a person would call a change. Opening a file in a Mac reader also moves
// its version, through metadata alone.
const edited = (a, b) => a.meta.size !== b.meta.size || a.meta.modified !== b.meta.modified;

/**
 * The file again in a newer listing: `row` is what to show now, or undefined
 * when it left Downloads or was decided elsewhere. The flags say what changed.
 * A partial listing cannot say that a file is gone. Its row stays as it was:
 * every action on it checks the file itself.
 */
export function findAgain(asked, rows, partial = false) {
  const id = identity(asked);
  const same = id ? rows.find(row => identity(row) === id) : undefined;
  const here = rows.find(row => row.meta?.path === asked.meta.path);
  if (same) return { row: same, renamed: same !== here, changed: edited(same, asked) };
  if (!here) return partial ? { row: asked, unlisted: true } : {};
  if (!here.meta.asks) return { decided: true };
  return id ? { row: here, replaced: true } : { row: here, changed: edited(here, asked) };
}

/** One sentence for what changed, or '' for the very file that was chosen. */
export function sinceThen({ row, renamed, changed, replaced, decided, unlisted }, name) {
  if (unlisted)
    return 'Downloads holds more files than Ori lists, and this one was not listed again.';
  if (decided) return `“${name}” was already reviewed.`;
  if (!row) return `“${name}” is no longer in Downloads. It may have been moved.`;
  if (replaced) return 'Another file took this name. This is the new one.';
  if (renamed) return `This file was “${name}” before.`;
  if (changed) return 'This file changed. This is the current version.';
  return '';
}

/**
 * The Inbox's ticks in a newer listing. Only the exact version that was ticked
 * stays ticked: a batch must never pick up a file the person did not see.
 */
export function renewSelection(selected, rows) {
  return new Set(
    [...selected].flatMap(
      ({ meta }) =>
        rows.find(
          row =>
            row.meta?.path === meta.path &&
            row.meta.chatVersion &&
            row.meta.chatVersion === meta.chatVersion
        ) || []
    )
  );
}
