package folderdigest

// WorkspaceHint is an explanation, never a folder reference or a creation plan.
type WorkspaceHint struct {
	Interest Shape  `json:"interest"`
	Evidence string `json:"evidence"`
}

// WorkspaceHints uses the same top-level counts as the survey. Each everyday
// root already includes all its children, which also have separate list rows.
func (s Survey) WorkspaceHints() []WorkspaceHint {
	var total tally
	for _, p := range s.Places {
		if p.In != "" || p.Unlisted || (p.State != SurveyRead && p.State != SurveyPartial) {
			continue
		}
		for _, h := range p.Holds {
			if h.Count > 0 {
				total.add(h.Shape, h.Format, "", h.Count, p.Newest)
			}
		}
	}
	return workspaceHints(total.total, s.Apps)
}

func workspaceHints(counts holdingCounts, apps []InstalledApp) []WorkspaceHint {
	var out []WorkspaceHint
	byShape := make(map[Shape][]Holding)
	for _, h := range holdings(counts) {
		byShape[h.Shape] = append(byShape[h.Shape], h)
	}
rows:
	for _, row := range capabilityRows {
		if row.Shape == "" || len(row.Markers) == 0 {
			continue
		}
		if held := byShape[row.Shape]; len(held) > 0 {
			out = append(out, WorkspaceHint{row.Shape, "I found " + SurveyWords(held) + "."})
			continue
		}
		// An installed application is a weaker clue. Never claim we found a project.
		for _, tool := range row.Tools {
			for _, app := range apps {
				if app.ToolID == tool.ToolID {
					out = append(out, WorkspaceHint{row.Shape, "I found " + tool.ToolName + " on this computer."})
					continue rows
				}
			}
		}
	}
	return out
}
