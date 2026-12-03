package plugin

import (
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/homesheet/kept"
)

// A declared file tree is the second kind of plugin dashboard
// (plugin_dashboard_tree_v1). Instead of a page of its own, the plugin names
// columns that Ori adds to the Files tab on the plugin's own Home. Ori draws
// the tree with its own Files view: no plugin code runs, there is no frame, and
// nothing about the person's folders is sent to the plugin. The declaration is
// inert manifest data and registers no workspace surface.
const (
	// TreeColumnLastSaved is Ori's own column: when the song's project file was
	// last saved, as the Project shelf shows it.
	TreeColumnLastSaved = "last_saved"

	TreeSortAscending  = "asc"
	TreeSortDescending = "desc"

	maxTreeColumns          = 8
	maxTreeColumnLabelRunes = 32
)

// DashboardFileTree is the tree's declaration: its columns in order, and the
// column it opens sorted by. Without a sort it opens in name order.
type DashboardFileTree struct {
	Columns []DashboardTreeColumn `json:"columns"`
	Sort    *DashboardTreeSort    `json:"sort,omitempty"`
}

// DashboardTreeColumn names Ori's last_saved or one column of the plugin's
// Home sheet, with the heading the tree shows for it.
type DashboardTreeColumn struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// DashboardTreeSort is the column and direction the tree opens sorted by.
type DashboardTreeSort struct {
	Column    string `json:"column"`
	Direction string `json:"direction"`
}

// Clone returns a deep copy.
func (t *DashboardFileTree) Clone() *DashboardFileTree {
	if t == nil {
		return nil
	}
	clone := &DashboardFileTree{Columns: append([]DashboardTreeColumn(nil), t.Columns...)}
	if t.Sort != nil {
		sort := *t.Sort
		clone.Sort = &sort
	}
	return clone
}

// Labels are the column headings in declared order.
func (t *DashboardFileTree) Labels() []string {
	if t == nil {
		return nil
	}
	labels := make([]string, 0, len(t.Columns))
	for _, column := range t.Columns {
		labels = append(labels, column.Label)
	}
	return labels
}

// IsFileTree reports a dashboard that is a declared file tree, not a page.
func (d *ContributedDashboard) IsFileTree() bool { return d != nil && d.FileTree != nil }

// validateDashboardFileTree checks a declared tree (home-song-tree R1 to R3).
// A tree has nothing of a page: no label, entry file, data groups, operations,
// hosts or keys. It is shown only on the plugin's own Home, so the manifest
// must declare one, and every sheet column it names must be one the Project
// shelf shows as a column, declared by every Home the manifest declares.
func validateDashboardFileTree(c *SurfaceContribution) error {
	const component = "dashboard"
	dashboard := c.Dashboard
	tree := dashboard.FileTree
	if dashboard.Label != "" || dashboard.EntryAsset != "" || len(dashboard.Reads) > 0 || dashboard.ServiceID != "" ||
		len(dashboard.Operations) > 0 || len(dashboard.Hosts) > 0 || len(dashboard.Keys) > 0 {
		return contributionError(CodeContributionInvalid, component, "file_tree", "a file tree has no label, entry asset, data groups, operations, hosts or keys", nil)
	}
	if len(c.AssistantProgramHomes) == 0 {
		return contributionError(CodeContributionInvalid, component, "file_tree", "a file tree is shown on the plugin's own Home, so the manifest must declare one", nil)
	}
	if len(tree.Columns) == 0 || len(tree.Columns) > maxTreeColumns {
		return contributionError(CodeContributionInvalid, component, "file_tree.columns", "a file tree has 1-8 columns", nil)
	}
	seen := make(map[string]struct{}, len(tree.Columns))
	for _, column := range tree.Columns {
		if invalidText(column.Label, 4*maxTreeColumnLabelRunes, false) || utf8.RuneCountInString(column.Label) > maxTreeColumnLabelRunes {
			return contributionError(CodeContributionInvalid, component, "file_tree.columns", "a column heading must be 1-32 characters of plain text", nil)
		}
		if _, duplicate := seen[column.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "file_tree.columns", "a column is listed twice", nil)
		}
		seen[column.ID] = struct{}{}
		if column.ID == TreeColumnLastSaved {
			continue
		}
		for index := range c.AssistantProgramHomes {
			declared, ok := c.AssistantProgramHomes[index].ProjectSheet.Column(column.ID)
			if !ok || kept.ShelfKind(declared) == "" {
				return contributionError(CodeComponentUnknown, component, "file_tree.columns",
					"a column must be last_saved or a details column of the Home's sheet that Ori shows as a number", nil)
			}
		}
	}
	if tree.Sort != nil {
		if _, declared := seen[tree.Sort.Column]; !declared {
			return contributionError(CodeComponentUnknown, component, "file_tree.sort", "the tree is sorted by one of its own columns", nil)
		}
		if tree.Sort.Direction != TreeSortAscending && tree.Sort.Direction != TreeSortDescending {
			return contributionError(CodeContributionInvalid, component, "file_tree.sort", "a sort direction is asc or desc", nil)
		}
	}
	return nil
}

// TreeColumnKind is the Project shelf's kind for a declared column on a Home
// whose sheet is given: TreeColumnLastSaved for Ori's own column, the shelf's
// fact kind for a sheet column, and "" for a column this Home cannot show.
func TreeColumnKind(column DashboardTreeColumn, sheet *homesheet.Declaration) string {
	if column.ID == TreeColumnLastSaved {
		return TreeColumnLastSaved
	}
	declared, ok := sheet.Column(column.ID)
	if !ok {
		return ""
	}
	return kept.ShelfKind(declared)
}
