package workspaceapp

import (
	"errors"
	"slices"
)

// Order includes hidden sections so restoring one doesn't move its neighbours.
// The list is the anchor for corrections. Access, recovery and automation are
// host chrome, never addressable as sections.
var defaultOrder = []string{"entry", "summary", "dashboard", "list"}
var errLayout = errors.New("choose a visible section and a supported layout change")

type layoutEdit struct {
	Section string `json:"section"`
	Op      string `json:"op"`
	Target  string `json:"target,omitempty"`
}

func (d Design) order() []string {
	if len(d.Order) == 0 {
		return defaultOrder
	}
	return d.Order
}

func (d Design) validOrder() bool {
	order := d.order()
	if len(order) != len(defaultOrder) {
		return false
	}
	for _, section := range defaultOrder {
		if !slices.Contains(order, section) {
			return false
		}
	}
	return true
}

func (d Design) visible(section string) bool {
	switch section {
	case "summary":
		return !d.HideSummary
	case "entry":
		return !d.HideEntry
	case "dashboard":
		return d.Dashboard
	case "list":
		return true
	}
	return false
}

func (d *Design) edit(e layoutEdit) error {
	if !slices.Contains(defaultOrder, e.Section) || d.visible(e.Section) == (e.Op == "show") {
		return errLayout
	}
	if e.Op == "before" || e.Op == "after" {
		if e.Target == e.Section || !d.visible(e.Target) {
			return errLayout
		}
		order := slices.DeleteFunc(slices.Clone(d.order()), func(s string) bool { return s == e.Section })
		at := slices.Index(order, e.Target)
		if e.Op == "after" {
			at++
		}
		d.Order = slices.Insert(order, at, e.Section)
		if slices.Equal(d.Order, defaultOrder) {
			d.Order = nil
		}
		return nil
	}
	if e.Target != "" {
		return errLayout
	}
	switch e.Op {
	case "show", "hide":
		switch e.Section {
		case "summary":
			d.HideSummary = e.Op == "hide"
		case "entry":
			d.HideEntry = e.Op == "hide"
		case "dashboard":
			d.Dashboard = e.Op == "show"
		default:
			return errLayout
		}
	case "compact", "detailed":
		if e.Section != "list" {
			return errLayout
		}
		d.Compact = e.Op == "compact"
	case "pending", "original":
		if e.Section != "list" || d.first("check") == "" {
			return errLayout
		}
		d.PendingFirst = e.Op == "pending"
	default:
		return errLayout
	}
	return nil
}
