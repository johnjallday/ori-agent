// The vault API compares literal workspace, actor and record-type identifiers.
// Names are labels, not authority. Older workspaces may only have named agents.
export function directory(payload) {
  const rows = payload?.workspaces || payload?.folders;
  if (!Array.isArray(rows)) throw new Error('Workspace list unavailable');
  const workspaces = new Map();
  for (const row of rows) {
    if (!row?.id) continue;
    const agents = new Map();
    for (const instance of row.agent_instances || []) {
      if (instance?.id && instance.name) agents.set(instance.id, instance.name);
    }
    if (!agents.size) {
      for (const name of row.agents || []) {
        if (typeof name === 'string' && name) agents.set(name, name);
      }
    }
    workspaces.set(row.id, { name: row.name || row.id, agents });
  }
  return workspaces;
}

export function grantSummary(grant, workspaces, permissions) {
  const workspace = workspaces.get(grant.workspace_id);
  const name = grant.actor_type === 'agent' && workspace?.agents.get(grant.actor_id);
  const actor = name || grant.actor_id;
  const permission = permissions.get(grant.capability) || grant.capability;
  const type = grant.record_type || '*';
  const write = grant.capability.includes('.write')
    ? ' Write can change or delete matching items and attachments. Updating an item can return its contents even without a read grant.'
    : '';
  return {
    title: `${actor} (${grant.actor_type}) · ${workspace?.name || grant.workspace_id}`,
    scope: `${permission} · ${type === '*' ? 'All matching types (*)' : type}.${write}`,
    identifiers: `Workspace: ${grant.workspace_id}\n${grant.actor_type} ID: ${grant.actor_id}\nPermission: ${grant.capability}`
  };
}
