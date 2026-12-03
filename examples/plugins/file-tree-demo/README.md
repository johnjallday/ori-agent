# File tree demo

A plugin whose dashboard is a declared file tree. It ships no HTML, JavaScript
or background program: its manifest names four columns, and Ori adds them to
the Files tab on the Home this plugin provides, on the rows Files already marks
as songs. The Home opens on that tab.

- `last_saved` is Ori's own column: when the song's project file was last saved.
- `tempo_bpm`, `length_seconds` and `track_count` are columns of the Home's own
  `project_sheet`. They show only while the Home's song-details switch is on,
  and their values come from a fill by an app plugin that declares
  `sheet_fill`.

See [Plugin dashboards](../../../docs/plugin-dashboards.md#a-declared-file-tree)
for the rules. Validate a copy of this example the way install does:

```bash
go test ./internal/plugin -run TestFileTreeExamplePluginValidates
```
