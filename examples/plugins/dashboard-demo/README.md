# dashboard-demo

A copyable plugin dashboard example with no background program. It declares:

- a Home, **Demo Home** (`assistant_program_homes`),
- a dashboard, **Releases**, that reads the workspace summary, its tickets and,
  on a Home, its projects, and asks Ori to fetch from two outside hosts:
  upcoming public holidays from `date.nager.at`, which needs no key, and a
  sample team list from `reqres.in`, which asks for one. The key is declared
  as `reqres`; the user gives it to Ori, and the page only names it.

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
| `.ori-plugin/plugin.json` | The Ori contribution: the Home and the `dashboard`. Requires `plugin_dashboard_v1`, `plugin_dashboard_hosts_v1` for its `hosts` and `plugin_dashboard_keys_v1` for its `keys`. |
| `dashboard/index.html` | The page. No inline scripts or styles. |
| `dashboard/dashboard.css` | Its styles, for light and dark colour schemes. |
| `dashboard/ori-bridge.js` | The bridge. Copy it unchanged. |
| `dashboard/dashboard.js` | Reads the declared groups and the declared host, and renders them as text. |

## Try it

1. Plugins page → **Install a plugin** → this folder's path → **Preview**.
   The prompt lists "Adds a full-page tab: “Releases”", the three data
   groups, both hosts with their reasons under "Contacts these outside
   services", "This plugin can send what it reads to these services.", and
   "ReqRes API key — sent to reqres.in" under "Asks for these keys".
   **Confirm install**, then **Enable**. Install and enable
   `../dashboard-demo-projects` the same way.
2. Create Workspace → **Demo Project**. The first one offers to create the
   Demo Home; create a second project the same way.
3. Open the Demo Home → **Releases**. The sample team needs a key, so Ori
   shows **Add key** above the page. reqres.in publishes a free shared key,
   `reqres-free-v1`, for trying it out; paste it into Ori's dialog. The page
   reloads and lists the team. Replace or remove the key later on the Plugins
   page, where each key is listed with the host it is sent to.

To see an update ask again, raise `version` in both manifests here, add
`"workspace.notes"` to `reads`, and press **Update** on the Plugins page: the
Home upgrade review lists the tab and all four groups, and notes stay refused
until you confirm.

## Validate a copy

```bash
go test ./internal/plugin -run TestDashboardExamplePluginValidatesAndRegisters
```
