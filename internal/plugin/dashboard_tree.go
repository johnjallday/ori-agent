package plugin

import (
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/homesheet/kept"
)

// A declared file tree is the second kind of plugin dashboard
// (plugin_dashboard_tree_v1). The plugin names columns that Ori adds to the
// Files tab on the plugin's own Home. Ori draws the tree with its own Files
// view: no plugin code runs in it, it has no frame, and nothing about the
// person's folders is sent to the plugin through it. The declaration is inert
// manifest data and registers no workspace surface.
//
// A dashboard may declare a tree alone, or a tree beside a page of its own
// (plugin_dashboard_page_and_tree_v1). The two do not touch: the tree is still
// Ori's Files tab and the Home still opens on it, and the page is still one
// extra tab in a sandboxed frame that reads only what it declares.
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

// HasFileTree reports a dashboard that declares a file tree, alone or beside
// a page.
func (d *ContributedDashboard) HasFileTree() bool { return d != nil && d.FileTree != nil }

// HasPage reports a dashboard that declares a page of its own. A dashboard
// with no tree is a page. One with a tree is also a page as soon as anything
// of a page is set, so a tree beside half a page is never read as a tree
// alone: it is refused as contribution_invalid, by ValidateForHost when the
// manifest does not require the pair's feature and by validateDashboard, for
// what the page is missing, when it does.
func (d *ContributedDashboard) HasPage() bool {
	if d == nil {
		return false
	}
	return d.FileTree == nil || d.Label != "" || d.EntryAsset != "" || len(d.Reads) > 0 || d.ServiceID != "" ||
		len(d.Operations) > 0 || len(d.Hosts) > 0 || len(d.Keys) > 0 || len(d.Screens) > 0
}

// validateDashboardFileTree checks a declared tree (home-song-tree R1, R2).
// It is shown only on the plugin's own Home, so the manifest must declare one,
// and every sheet column it names must be one the Project shelf shows as a
// column, declared by every Home the manifest declares. A page declared beside
// it is checked by validateDashboard.
func validateDashboardFileTree(c *SurfaceContribution) error {
	const component = "dashboard"
	tree := c.Dashboard.FileTree
	if len(c.AssistantProgramHomes) == 0 {
		return contributionError(CodeContributionInvalid, component, "file_tree", "a file tree is shown on the plugin's own Base, so the manifest must declare one", nil)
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
					"a column must be last_saved or a details column of the Base's sheet that Ori shows as a number", nil)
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
