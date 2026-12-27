import { receiveVisit, prepareVisit } from './base-place.js';
import { flattenWorkspaceTree, resolveParentGroup } from './workspace-map-snapshot.js';
import { showDestinations } from './workspace-navigation.js';
import { readWorkspaceTree } from './workspace-detail-members.js';
import { WorkspaceCommandView } from './workspace-command.js';

// No command-view mount or WorkspaceDetailPage on this route: even a failed
// roster read, Escape, or Cancel cannot start work. An older installation
// may also have a management-only Capabilities list for stopping monitoring.
export function mountManagerSetup(view, action, status) {
  const roleId = action.dataset.managerRole || 'manager';
  let needsClear = false;
  async function open(allowClear = false) {
    action.disabled = true;
    try {
      const [roster] = await Promise.all([view.loadRoleRoster(true), view.loadRoleProviders()]);
      if (roster?.workspace_id !== view.workspaceId()) throw new Error();
      if (!roster.manager_setup_required) {
        window.location.reload(); // Staffed in another tab, or no longer an ordinary project.
        return;
      }
      const row = window.WorkspaceRoleRoster.rowsFrom(roster).find(r => r.roleId === roleId);
      if (!row || row.readOnly) throw new Error();
      needsClear = row.needsClear;
      if (needsClear) {
        status.textContent =
          'The previous Manager no longer exists. Clear its role to set up a replacement.';
        action.textContent = 'Clear missing Manager';
        if (allowClear) {
          await view.clearRole(row.roleId, row);
          if (view.roleRoster?.roles?.find(r => r.role_id === row.roleId)?.needs_clear) {
            status.textContent = 'The missing Manager could not be cleared. Try again.';
          } else {
            await open();
          }
        }
        return;
      }
      action.textContent = roleId === 'group-manager' ? 'Hire a group manager' : 'Set up Manager';
      status.textContent = '';
      if (!view.openRoleCreateModal(row.roleId, row)) throw new Error();
    } catch {
      needsClear = false;
      status.textContent = 'Manager setup could not be loaded. Try again or return Home.';
      action.textContent = 'Retry setup';
    } finally {
      action.disabled = false;
    }
  }
  action.addEventListener('click', () => void open(needsClear));
  if (document.getElementById('managerCapabilitiesTitle')) {
    action.disabled = false;
    return;
  }
  return open();
}

const action = document.getElementById('managerSetupAction');
if (action) {
  const { workspaceId, workspaceSlug } = document.body.dataset;
  const page = { workspaceId, workspaceSlug, managerSetupOnly: true };
  receiveVisit(page);
  const view = new WorkspaceCommandView(page);
  const path = document.querySelector('[data-setup-path]');
  path?.addEventListener('click', event => {
    if (
      event.target.closest('[data-base-return]') &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      !event.button
    )
      prepareVisit(page.parentGroup?.id, true, page);
  });
  let revision = 0;
  async function refreshPlaces() {
    const read = ++revision;
    if (path) path.hidden = true;
    const tree = await readWorkspaceTree().catch(() => null);
    if (read !== revision) return;
    showDestinations(tree, workspaceId);
    const rows = flattenWorkspaceTree(tree);
    page.workspace = rows.find(row => row.id === workspaceId);
    page.parentGroup = resolveParentGroup(rows, workspaceId);
    if (!path) return;
    path.hidden = !page.parentGroup?.base;
    path.innerHTML = path.hidden
      ? ''
      : '<a class="ws-cmd-nav-btn" href="/?view=map">Home</a>' + view.parentGroupLinkHTML();
  }
  void refreshPlaces();
  window.addEventListener('focus', () => void refreshPlaces());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshPlaces();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) void refreshPlaces();
  });
  void mountManagerSetup(view, action, document.getElementById('managerSetupStatus'));
}
