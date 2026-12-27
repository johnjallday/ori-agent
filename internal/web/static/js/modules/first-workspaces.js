import { createDiscoveryBase } from './discovery-creation.js';
import { checkDestinations, destinationKey } from './workspace-destination.js';

export function newBases(rows, excluded) {
  return rows.filter(
    ({ idea, target, problem }) =>
      idea.id !== 'audio' && target?.kind === 'new' && !problem && !excluded.has(idea.name)
  );
}

// Check the entire selected map before the first write, then check each
// operation again at its own boundary. Reused destinations never enter the
// creation or hiring queue.
export async function checkMap(rows, excluded, hq) {
  const selected = rows.filter(row => row.target && !row.problem && !excluded.has(row.idea.name));
  if (!selected.length) return;
  if (selected.some(row => row.target.twin && !row.startFresh))
    throw Error('Review the name in Trash before continuing.');
  const latest = await checkDestinations(
    selected.map(row => row.idea),
    hq
  );
  if (
    latest.some(
      (row, i) => !row.target || destinationKey(row.target) !== destinationKey(selected[i].target)
    )
  )
    throw Error('Your map changed. Review the updated choices.');
}

export async function createReviewed(rows, excluded, hq, active, progress, record, pending) {
  const added = [];
  for (const row of newBases(rows, excluded)) {
    try {
      progress(row.idea.name);
      const created = await createDiscoveryBase(row, hq, active, {
        pending: reference => pending?.(row.idea, reference),
        record: ref => record({ ...ref, interest: row.idea.id || 'custom' })
      });
      added.push(created);
    } catch (error) {
      // A cancelled navigation or dropped transport has no refusal to
      // report. Keep it pending until the next live review.
      const interrupted = !active() || error instanceof TypeError || error.name === 'AbortError';
      return {
        added,
        failed: interrupted ? undefined : row.idea.name,
        problem: row.idea.name + ' · ' + error.message
      };
    }
  }
  return { added };
}
