import { savedGroupedCreationReference } from './grouped-creation-operation.js';
import {
  confirmCreationOperation,
  savedCreationReference,
  reviewCreationOperation,
  releaseCreationReference
} from './workspace-creation-operation.js';
import { discoveryList, recheckDestination } from './workspace-destination.js';
import { workspaceRootURL } from './workspace-routes.js';

export function canCreate(active) {
  if (!active()) throw new Error('Your assistant changed. Reopen First steps.');
  if (
    savedCreationReference(localStorage) ||
    savedGroupedCreationReference(localStorage) ||
    localStorage.getItem('ori:managed-home-operation:v1')
  )
    throw new Error('Check the previous request in Add workspace before creating another.');
}

// Use the ordinary operation journal, with an additional live HQ check on
// these requests. No discovery metadata is added to the Base itself.
export function discoveryFetch(hq) {
  return (url, init) =>
    fetch(url, {
      ...init,
      headers: { ...init.headers, 'X-Ori-Discovery-HQ': hq }
    });
}

export async function createdPlace(hq, reference, outcome, base) {
  if (outcome.state === 'refused' || outcome.state === 'abandoned') {
    releaseCreationReference(localStorage, reference);
    throw Error(outcome.message || 'Creation was refused. Review the name and try again.');
  }
  if (outcome.state !== 'complete')
    throw Error('Creation is unconfirmed. Check the request in Add workspace before continuing.');
  const { workspaces, groups, owner } = await discoveryList(hq);
  const ws = workspaces.find(row => row.id === outcome.result.folder.id);
  if (
    !ws?.folder_slug ||
    ws.status !== 'active' ||
    ws.owner_user_id !== owner ||
    (base
      ? ws.kind !== 'group' || groups[ws.id]?.kind !== 'base'
      : ws.kind !== 'workspace' || ws.shape !== 'managed') ||
    ws.shared_data?.workspace_creation_operation_id !== reference.id ||
    ws.shared_data?.workspace_creation_operation_digest !== reference.digest
  )
    throw Error('Couldn’t verify the new destination. Check the request in Add workspace.');
  return {
    id: ws.id,
    operation: reference.id,
    digest: reference.digest,
    base,
    name: ws.name,
    url: workspaceRootURL(ws.folder_slug, { search: '?mode=details' })
  };
}

export async function createDiscoveryBase(
  { idea, target },
  hq,
  active,
  { verify, pending, record } = {}
) {
  canCreate(active);
  if (target.kind !== 'new' || idea.id === 'audio') throw Error('Review your Base again.');
  const send = discoveryFetch(hq);
  const reference = await reviewCreationOperation(send, crypto.randomUUID(), {
    kind: 'group',
    name: idea.name,
    interest_base: true
  });
  await recheckDestination(idea, hq, target);
  if (verify && !(await verify(idea))) throw Error('Review this suggestion again.');
  canCreate(active);
  pending?.(reference);
  const outcome = await confirmCreationOperation(send, localStorage, reference);
  const created = await createdPlace(hq, reference, outcome, true);
  record?.(created);
  releaseCreationReference(localStorage, reference);
  return created;
}
