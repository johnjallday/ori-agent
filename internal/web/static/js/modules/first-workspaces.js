import { reviewName, currentRoute } from './blank-workspace.js';
import { checkDestination, destinationKey } from './workspace-destination.js';
import { resolveTrashTwin } from './trash-twin-choice.js';
import { savedGroupedCreationReference } from './grouped-creation-operation.js';
import {
  confirmCreationOperation,
  savedCreationReference,
  releaseCreationReference
} from './workspace-creation-operation.js';

function canCreate(active) {
  if (!active()) throw new Error('Your assistant changed. Reopen First steps.');
  if (savedCreationReference(localStorage) || savedGroupedCreationReference(localStorage))
    throw new Error('Check the previous request in Add workspace before creating another.');
}

// Each creation uses the ordinary solo review and confirmation. A submitted
// operation must be resolved before the next one can own the recovery slot.
async function createOne(idea, hq, active, record) {
  canCreate(active);
  const twin = await resolveTrashTwin({ name: idea.name });
  if (!twin) throw new Error('Creation paused. Review your remaining choices.');
  if (twin.action === 'restored')
    throw new Error('Workspace restored. Review the updated map before continuing.');
  canCreate(active);
  const reference = await reviewName(
    idea.name,
    crypto.randomUUID(),
    null,
    twin.action === 'fresh',
    false,
    '',
    idea.id || 'custom'
  );
  const current = await checkDestination(idea, hq);
  if (destinationKey(current) !== 'blank')
    throw new Error('Your map changed. Review the updated choices.');
  canCreate(active);
  const result = await confirmCreationOperation(fetch, localStorage, reference);
  if (result.state === 'refused' || result.state === 'abandoned') {
    releaseCreationReference(localStorage, reference);
    throw new Error(result.message || 'Workspace creation was refused.');
  }
  if (result.state !== 'complete')
    throw new Error(
      'Creation is unconfirmed. Check the request in Add workspace before continuing.'
    );
  const folder = result.result.folder;
  await currentRoute(folder, reference);
  const created = {
    id: folder.id,
    name: folder.name,
    operation: reference.id,
    digest: reference.digest
  };
  // Retain each verified workspace before releasing the ordinary recovery
  // slot. A reload during a later workspace must not lose earlier arrivals.
  record?.(created);
  releaseCreationReference(localStorage, reference);
  return created;
}

// Only exact, reviewed blanks can be included. Leave existing workspaces and
// Music Base (which has its own confirmation) out of this operation.
export function blanks(rows, excluded) {
  return rows
    .filter(
      ({ idea, target }) =>
        idea.id !== 'audio' && target && !target.base && !target.url && !excluded.has(idea.name)
    )
    .map(row => row.idea);
}

export async function createReviewed(rows, excluded, hq, active, progress, record) {
  const plan = blanks(rows, excluded);
  const added = [];
  for (const idea of plan) {
    try {
      progress(idea.name);
      added.push(await createOne(idea, hq, active, record));
    } catch (error) {
      return { added, problem: idea.name + ' · ' + error.message };
    }
  }
  return { added };
}
