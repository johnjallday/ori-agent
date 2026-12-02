# dashboard-demo

A copyable plugin dashboard example with no background program. It declares:

- a Home, **Demo Home** (`assistant_program_homes`),
- a dashboard, **Releases**, that reads the workspace summary, its tickets and,
  on a Home, its projects, and asks Ori to fetch upcoming public holidays from
  one outside host, `date.nager.at`.

Its projects come from the companion example
[`dashboard-demo-projects`](../dashboard-demo-projects/), whose **Demo Project**
blueprint names this Home. Keeping the Home package content-only (no
blueprints, services or MCP servers) is what lets the reviewed Home upgrade
update it, page and all, as the Music Project Management and REAPER plugins
do.

The page also has two buttons that show Ori's refusals. **Ask for notes**:
notes are not declared, so Ori answers `data_group_not_declared` and sends
nothing. **Ask an undeclared host**: `example.org` is not declared, so Ori
answers `host_not_declared` and contacts nothing.

See [Plugin dashboards](../../../docs/plugin-dashboards.md) for the full guide.

## Files

| Path | What it is |
| --- | --- |
| `.claude-plugin/plugin.json` | The base manifest: name and version. |
| `.ori-plugin/plugin.json` | The Ori contribution: the Home and the `dashboard`. Requires `plugin_dashboard_v1` and, for its `hosts`, `plugin_dashboard_hosts_v1`. |
| `dashboard/index.html` | The page. No inline scripts or styles. |
| `dashboard/dashboard.css` | Its styles, for light and dark colour schemes. |
| `dashboard/ori-bridge.js` | The bridge. Copy it unchanged. |
| `dashboard/dashboard.js` | Reads the declared groups and the declared host, and renders them as text. |

## Try it

1. Plugins page → **Install a plugin** → this folder's path → **Preview**.
   The prompt lists "Adds a full-page tab: “Releases”", the three data
   groups, `date.nager.at` with its reason under "Contacts these outside
   services", and "This plugin can send what it reads to these services."
   **Confirm install**, then **Enable**. Install and enable
   `../dashboard-demo-projects` the same way.
2. Create Workspace → **Demo Project**. The first one offers to create the
   Demo Home; create a second project the same way.
3. Open the Demo Home → **Releases**.

To see an update ask again, raise `version` in both manifests here, add
`"workspace.notes"` to `reads`, and press **Update** on the Plugins page: the
Home upgrade review lists the tab and all four groups, and notes stay refused
until you confirm.

## Validate a copy

```bash
go test ./internal/plugin -run TestDashboardExamplePluginValidatesAndRegisters
```
