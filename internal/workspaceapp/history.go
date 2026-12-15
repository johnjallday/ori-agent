package workspaceapp

import (
	"reflect"
	"slices"
)

// History lives inside the encrypted draft, not the transcript or active app.
// It cannot rewind access, model budget, revision, or a forgotten need.
type designStep struct {
	Design  Design `json:"design"`
	Brief   brief  `json:"brief"`
	Section string `json:"section,omitempty"`
}

func (d *designDraft) snapshot() *designStep {
	if d == nil || d.Focus != "" {
		return nil
	}
	b := d.Brief
	b.Needs = nil
	b.Scope = slices.Clone(b.Scope)
	b.Priorities = slices.Clone(b.Priorities)
	// Designs replace order, field lists and programs on edit.
	return &designStep{Design: d.Design, Brief: b}
}

func (d *designDraft) remember(before *designStep, section string) string {
	// A clarification in the middle of an edit belongs to that edit.
	if d.Focus != "" {
		if before != nil {
			d.Prior = before
		}
		return ""
	}
	if d.Prior != nil {
		before, d.Prior = d.Prior, nil
	}
	if before == nil || reflect.DeepEqual(before, d.snapshot()) {
		return ""
	}
	if section == "" {
		switch {
		case before.Design.Component.describe() != d.Design.Component.describe() || before.Design.Analysis != d.Design.Analysis:
			section = "summary"
		case before.Design.Dashboard != d.Design.Dashboard:
			section = "dashboard"
		case before.Design.HideEntry != d.Design.HideEntry:
			section = "entry"
		default:
			section = "list"
		}
	}
	before.Section = section
	d.Undo = append(d.Undo, *before)
	if len(d.Undo) > 32 {
		d.Undo = d.Undo[1:]
	}
	d.Redo = nil
	return section
}

func (d *designDraft) travel(redo bool) (string, error) {
	from, to := &d.Undo, &d.Redo
	if redo {
		from, to = to, from
	}
	if len(*from) == 0 || d.Focus != "" {
		return "", errLayout
	}
	index := len(*from) - 1
	step := (*from)[index]
	*from = (*from)[:index]
	current := d.snapshot()
	current.Section = step.Section
	*to = append(*to, *current)
	step.Brief.Needs = d.Brief.Needs
	d.Design, d.Brief = step.Design, step.Brief
	return step.Section, nil
}
