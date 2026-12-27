import { reviewCreationOperation } from './workspace-creation-operation.js';
import { workspaceRootURL } from './workspace-routes.js';
import { TRASH_TWIN_START_FRESH } from './trash-twin-choice.js';

export async function reviewName(
  name,
  id,
  folder,
  startFresh,
  withManager,
  mission,
  interest,
  send = fetch
) {
  const response = await fetch('/api/workspaces/template-agent-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blank: true, workspace_name: name })
  });
  const plan = response.ok && (await response.json());
  if (!plan?.revision) throw new Error('Could not verify the team. Nothing was created.');
  if (withManager && (!plan.entry_agent_name || !plan.system_model_configured || folder)) {
    throw new Error(
      'Check the default model and create without a linked folder. Nothing was created.'
    );
  }
  return reviewCreationOperation(send, id, {
    ...(folder ? { read_only_folder_token: folder.token } : {}),
    ...(mission && !withManager ? { mission } : {}),
    name,
    entry_point: 'new_workspace',
    ...(interest ? { discovery_interest: interest } : {}),
    blank: true,
    create_template_agents: Boolean(withManager),
    team_intent: {
      version: 1,
      mode: withManager ? 'staffed' : 'agentless',
      plan_revision: plan.revision
    },
    role_staffing: withManager
      ? [{ role_id: 'manager', mode: 'create', name: plan.entry_agent_name }]
      : [],
    ...(startFresh ? { trash_twin: TRASH_TWIN_START_FRESH } : {})
  });
}

// A receipt proves creation, not that its old slug is still this workspace's route.
export async function currentRoute(folder, reference) {
  const response = await fetch(`/api/workspaces/${encodeURIComponent(folder.id)}`, {
    cache: 'no-store'
  });
  const current = response.ok && (await response.json());
  if (
    current?.id !== folder.id ||
    !current.folder_slug ||
    ['missing', 'trashed'].includes(current.status) ||
    current.shared_data?.workspace_creation_operation_id !== reference.id ||
    current.shared_data?.workspace_creation_operation_digest !== reference.digest
  )
    throw new Error('Could not verify the created workspace. Check its status again.');
  return workspaceRootURL(current.folder_slug);
}
