// Hire the agent for Downloads from a file card. It is the hire the workspace
// already has: Quick setup's reviewed vacancy, or the workspace's own open
// role, with the same name, face and model choices. The workspace page adds
// `look: true` to the second one, which starts a first look at the linked
// folders. This never does, and neither hire gives an agent access to files.
import { inboxModelChoices } from './downloads-chat-setup.js';
import { openRoles, renderTeam, teamDraft } from './everyday-team.js';
import { home } from './personal-vault.js';

/** The role to fill, or null when this workspace's team is set up elsewhere. */
export function openDownloadsRole(roster) {
  const row = roster?.roles?.find(role => role.primary);
  if (!row || row.read_only || (row.state === 'filled' && !row.needs_clear)) return null;
  return row;
}

/** What a fill of the workspace's own role sends. There is no look in it. */
export function roleFill({ name, character, provider, model }) {
  return {
    mode: 'create',
    name,
    ...(provider && model ? { provider, model } : {}),
    ...(character
      ? { appearance: { mode: 'character', character: { catalog_id: character } } }
      : {})
  };
}

export function hireDownloadsAgent({
  workspaceId,
  quick,
  team, // opens the workspace's own page
  node,
  button,
  view,
  back,
  request,
  hired
}) {
  const { panel, status, footer, current, busy } = view('Hire a Downloads agent', back, '← Back');
  footer.replaceChildren();
  const host = node('div', '', 'dm-hire-role');
  const submit = button('Hire an agent', null, 'dm-primary');
  const everyday = body =>
    request('/api/personal-assistant/everyday-folders', body).then(answer => ({
      ...answer.folders.find(row => row.key === 'downloads' && row.workspace_id === workspaceId),
      models: answer.models || []
    }));
  const rolePath = `/api/workspaces/${encodeURIComponent(workspaceId)}/roles`;

  // Quick setup's review is for its first hire. After that, or with no answer
  // from it, the role is the workspace's own to fill.
  async function quickRole() {
    const hq = await home();
    const row = await everyday({ hq, action: 'review' });
    if (!row.manager && !row.hire_review) return null;
    return {
      row,
      filled: row.manager,
      hire: async hires => {
        const saved = await everyday({ hq, action: 'hire', hires });
        if (!saved.manager) throw Object.assign(new Error(saved.hire_problem), { status: 409 });
        return saved.manager;
      }
    };
  }
  async function ownRole() {
    const { roles: roster } = await request(rolePath);
    const role = openDownloadsRole(roster);
    if (!role) return { filled: roster?.entry_agent_name };
    const [catalog, system] = await Promise.all([
      request('/api/providers').catch(() => null),
      request('/api/settings/system-model').catch(() => null)
    ]);
    const providers = catalog?.providers || [];
    const path = `${rolePath}/${encodeURIComponent(role.role_id)}`;
    return {
      replaces: role.needs_clear,
      row: {
        key: 'downloads',
        workspace_id: workspaceId,
        hire_review: role.role_id,
        character: role.proposed?.appearance?.character?.catalog_id || suggestedCharacter(),
        role: {
          name: role.proposed?.name || role.label,
          title: role.label,
          purpose: role.description || ''
        },
        models: inboxModelChoices(
          providers.map(provider => provider.name),
          providers
        ).map(choice => ({
          ...choice,
          default: choice.provider === system?.provider && choice.model === system?.model
        }))
      },
      hire: async ({ downloads: choice }) => {
        // The agent that held the role is gone. The role is cleared first, as
        // the workspace page does, and only when it still names nobody.
        if (role.needs_clear) await request(path + '?missing_manager=1', {}, 'DELETE');
        const saved = await request(path, roleFill(choice), 'PUT');
        const filled = saved.roles?.roles?.find(row => row.role_id === role.role_id);
        if (filled?.state !== 'filled') throw new Error();
        return filled.agent?.name || choice.name;
      }
    };
  }
  function suggestedCharacter() {
    return window.CharacterCatalog?.working?.()[0]?.id || '';
  }

  async function open(note = '') {
    status.textContent = 'Checking the open role…';
    host.replaceChildren();
    let role;
    try {
      await window.CharacterCatalog?.load?.();
      role = (quick && (await quickRole().catch(() => null))) || (await ownRole());
    } catch {
      role = null;
    }
    if (!current()) return;
    if (role?.filled) return hired(role.filled); // staffed in another tab
    const drafts = role?.row ? teamDraft([role.row]) : [];
    if (!openRoles(role?.row ? [role.row] : []).length) {
      status.textContent =
        role?.row?.problem || 'This role can’t be filled from here. Open the workspace’s team.';
      host.append(
        button('Open the workspace ↗', team),
        button('Try again', () => open())
      );
      return;
    }
    status.textContent = [
      note,
      'Choose who helps with Downloads. Hiring gives no permission to read your files and starts no first look.',
      role.replaces && 'The agent who had this role no longer exists. This hire replaces them.'
    ]
      .filter(Boolean)
      .join(' ');
    renderTeam(
      host,
      submit,
      drafts,
      async hires => {
        busy(true);
        status.textContent = 'Checking the name and the role…';
        try {
          const name = await role.hire(hires);
          if (current()) await hired(name);
        } catch (error) {
          // Never repeat a hire blindly: read the role as it is now.
          if (current())
            await open(
              error.status && error.message ? error.message : 'That hire could not be confirmed.'
            );
        } finally {
          busy(false);
        }
      },
      { single: true }
    );
    const actions = node('div', '', 'dm-tools');
    actions.append(button('Cancel', back), submit);
    host.append(actions);
  }
  panel.append(host);
  void open();
}
