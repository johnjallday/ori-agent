import { discoveryFetch } from './discovery-creation.js';

export function verifiedBase(ref, list) {
  const ws = list.workspaces.find(row => row.id === ref.id);
  return ref.base &&
    !!ref.operation &&
    !!ref.digest &&
    ws?.id !== list.hq &&
    ws?.owner_user_id === list.owner &&
    ws.kind === 'group' &&
    ws.status === 'active' &&
    ws.folder_slug &&
    list.groups[ws.id]?.kind === 'base' &&
    ws.shared_data?.workspace_creation_operation_id === ref.operation &&
    ws.shared_data?.workspace_creation_operation_digest === ref.digest
    ? ws
    : null;
}

function managerRole(id, body) {
  const roster = body?.roles;
  if (roster?.workspace_id !== id) return;
  return roster.roles?.find(
    row =>
      row.role_id === 'group-manager' &&
      row.primary &&
      row.scope === 'home' &&
      !row.required &&
      !row.read_only &&
      !row.needs_clear
  );
}

export async function baseTeam(refs, list) {
  const result = [];
  for (const ref of refs) {
    const ws = verifiedBase(ref, list);
    if (!ws) continue;
    let role;
    try {
      const response = await fetch('/api/workspaces/' + encodeURIComponent(ws.id) + '/roles', {
        cache: 'no-store'
      });
      if (response.ok) role = managerRole(ws.id, await response.json());
    } catch {
      // Keep the verified solo destination available, without a job offer.
    }
    result.push({
      ...ws,
      base: true,
      interest: ref.interest,
      manager: role?.state === 'filled' ? role.agent?.name : undefined,
      canHire: role?.state === 'empty' && !role.agent && ws.agent_count === 0,
      managerLabel: 'Base manager · ' + ws.name,
      description: role?.description
    });
  }
  return result;
}

export async function hireBaseManager(hq, ref, choice) {
  const response = await discoveryFetch(hq)(
    '/api/workspaces/' + encodeURIComponent(ref.id) + '/roles/group-manager',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Ori-Base-Operation': ref.operation },
      body: JSON.stringify(choice)
    }
  );
  const result = await response.json().catch(() => null);
  const role = managerRole(ref.id, result);
  if (!response.ok || role?.state !== 'filled' || role.agent?.name !== choice.name)
    throw Error(
      result?.error?.message || result?.error || 'Couldn’t confirm the Base manager. Check Team.'
    );
  return role.agent;
}
