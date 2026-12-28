package database

import (
	"context"
	"database/sql"
	"errors"
)

// ResetWorkspace is registration evidence only. Like workspacecontinuity,
// we distinguish a local record awaiting its first attachment from one
// explicitly detached. The former also needs its own primary folder binding.
type ResetWorkspace struct {
	ID, Slug, Parent, Kind, Status, Project string
	Native, NeedsPrimary                    bool
}

type ResetWorkspaceInventory struct {
	Records []ResetWorkspace
	Linked  []ResetWorkspaceLink
}

type ResetWorkspaceLink struct {
	WorkspaceID, Path string
	Primary           bool
}

var errResetInventory = errors.New("workspace inventory unavailable for reset")

// InspectResetWorkspaces reads both the native registrations and the paths
// that must stay in place, including links belonging to ineligible workspaces.
func InspectResetWorkspaces(ctx context.Context, db *sql.DB) (ResetWorkspaceInventory, error) {
	var inventory ResetWorkspaceInventory
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return inventory, err
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.QueryContext(ctx, `SELECT w.id, coalesce(w.folder_slug,''), coalesce(w.parent_id,''), w.kind, w.status,
    CASE WHEN w.owner_user_id='local' AND w.deleted_at IS NULL
      AND coalesce(json_extract(w.shared_data,'$.anchor_directory_reference_id'),'')=''
      AND json_extract(w.shared_data,'$.folder_import') IS NULL
      AND (a.workspace_id IS NULL OR (a.state='native' AND a.disposition='ordinary'))
      AND NOT EXISTS(SELECT 1 FROM continuity_file_mutations m WHERE m.workspace_id=w.id)
      THEN 1 ELSE 0 END, a.workspace_id IS NULL,
    coalesce((SELECT substr(json_extract(d.value,'$.path'),1,4097) FROM json_each(NULLIF(w.directory_references_json,'')) d
      WHERE json_extract(d.value,'$.id')=json_extract(w.shared_data,'$.project_directory_id')
      AND json_extract(d.value,'$.id')=json_extract(w.shared_data,'$.primary_directory_id') LIMIT 1),'')
    FROM workspaces w LEFT JOIN continuity_attachments a ON a.workspace_id=w.id
    ORDER BY w.folder_slug,w.id LIMIT 10001`)
	if err != nil {
		return inventory, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var r ResetWorkspace
		if err := rows.Scan(&r.ID, &r.Slug, &r.Parent, &r.Kind, &r.Status, &r.Native, &r.NeedsPrimary, &r.Project); err != nil {
			return inventory, err
		}
		if len(inventory.Records) >= 10000 || len(r.ID) > 512 || len(r.Parent) > 512 || len(r.Slug) > 512 || len(r.Project) > 4096 {
			return inventory, errResetInventory
		}
		inventory.Records = append(inventory.Records, r)
	}
	if err := rows.Err(); err != nil {
		return inventory, err
	}
	links, err := tx.QueryContext(ctx, `SELECT DISTINCT owner, substr(path,1,4097), is_primary FROM (
    SELECT '' AS owner, json_extract(shared_data,'$.folder_import.path') AS path, 0 AS is_primary FROM workspaces
    UNION ALL
    SELECT w.id, json_extract(d.value,'$.path'),
    CASE WHEN json_extract(d.value,'$.id')=json_extract(w.shared_data,'$.primary_directory_id') THEN 1 ELSE 0 END FROM workspaces w, json_each(NULLIF(w.directory_references_json,'')) d
 ) WHERE path IS NOT NULL AND path<>'' ORDER BY 1,2,3 LIMIT 10001`)
	if err != nil {
		return inventory, err
	}
	defer func() { _ = links.Close() }()
	for links.Next() {
		var link ResetWorkspaceLink
		if err := links.Scan(&link.WorkspaceID, &link.Path, &link.Primary); err != nil {
			return inventory, err
		}
		if len(inventory.Linked) >= 10000 || len(link.Path) > 4096 {
			return inventory, errResetInventory
		}
		inventory.Linked = append(inventory.Linked, link)
	}
	return inventory, links.Err()
}

// InspectResetWorkspacesFile is the pre-store, read-only recovery probe.
func InspectResetWorkspacesFile(ctx context.Context, path string) (ResetWorkspaceInventory, error) {
	probe, err := sql.Open("sqlite", resetSQLiteURI(path, "ro", true))
	if err != nil {
		return ResetWorkspaceInventory{}, err
	}
	probe.SetMaxOpenConns(1)
	inventory, err := InspectResetWorkspaces(ctx, probe)
	return inventory, errors.Join(err, probe.Close())
}
