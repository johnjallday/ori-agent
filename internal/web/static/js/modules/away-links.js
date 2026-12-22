// Fragments aren't sent in HTTP requests. Never put names, paths, excerpts
// or workspace selection tokens in a URL. These hints confer no authority.
export const rooms = { documents: 'Library', downloads: 'Mailroom', desktop: 'Workbench' };
const slugPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const stampPattern = /^[a-f0-9]{64}$/;
const reviewPattern = /^(?:scan-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

function valid(ref) {
  return Number.isSafeInteger(ref?.row) && ref.row > 0 && stampPattern.test(ref.stamp);
}

export function findingURL({ slug, key }, { ref, peer }) {
  if (
    !Object.hasOwn(rooms, key) ||
    !slugPattern.test(slug || '') ||
    !valid(ref) ||
    (peer && !valid(peer)) ||
    (ref.review !== undefined && (peer || !reviewPattern.test(ref.review)))
  )
    return '';
  const hint = file => `${file.row}.${file.stamp}`;
  const suffix = peer ? `.${hint(peer)}` : ref.review ? `.${ref.review}` : '';
  return `/workspaces/${slug}?mode=details#away.${key}.${hint(ref)}${suffix}`;
}

export function findingTarget(hash, key) {
  const fields = hash?.split('.') || [];
  if (
    !Object.hasOwn(rooms, key) ||
    fields[0] !== '#away' ||
    fields[1] !== key ||
    ![4, 5, 6].includes(fields.length)
  )
    return null;
  const read = i => ({ row: Number(fields[i]), stamp: fields[i + 1] });
  const ref = read(2);
  if (fields.length === 5) {
    if (!reviewPattern.test(fields[4])) return null;
    ref.review = fields[4];
  }
  const peer = fields.length === 6 ? read(4) : undefined;
  if (!valid(ref) || (peer && !valid(peer))) return null;
  return { ref, peer };
}
