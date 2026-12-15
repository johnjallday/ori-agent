package workspaceapp

import (
	"errors"
	"slices"
	"strings"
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

// Resolve references locally. The only context accepted from the browser
// is a section ID; neither record values nor selections go to the advisor.
func (d Design) section(text, selected string) string {
	name := strings.TrimPrefix(text, "the ")
	switch name {
	case "this", "it", "this section", "selected section":
		if d.visible(selected) {
			return selected
		}
	case "summary", "totals":
		return "summary"
	case "entry", "entry form":
		return "entry"
	case "dashboard", "search":
		return "dashboard"
	case "list", "record list", strings.ToLower(d.Collection) + " list":
		return "list"
	case "card list", "cards":
		if d.Statements {
			return "list"
		}
	}
	return ""
}

func (d Design) layoutRequest(text, selected string) (layoutEdit, bool) {
	text = strings.TrimRight(strings.TrimPrefix(text, "please "), ".!?")
	text = strings.ReplaceAll(text, "’", "'")
	if rest, ok := strings.CutPrefix(text, "move "); ok {
		for _, pair := range [][2]string{{" above ", "before"}, {" before ", "before"}, {" below ", "after"}, {" after ", "after"}} {
			if what, where, ok := strings.Cut(rest, pair[0]); ok {
				return layoutEdit{d.section(what, selected), pair[1], d.section(where, selected)}, true
			}
		}
		return layoutEdit{}, true
	}
	for _, op := range []string{"hide", "show", "restore"} {
		if name, ok := strings.CutPrefix(text, op+" "); ok {
			if name == "sample issuers" || name == "all fields" {
				break
			}
			if op == "restore" {
				op = "show"
			}
			return layoutEdit{Section: d.section(name, selected), Op: op}, true
		}
	}
	switch text {
	case "make this compact", "make it compact", "compact this list":
		return layoutEdit{Section: selected, Op: "compact"}, true
	case "show all fields", "make this detailed":
		return layoutEdit{Section: selected, Op: "detailed"}, true
	case "put the ones i haven't reviewed first", "put the ones i haven't returned first", "put unfinished ones first", "put unfinished first", "put unreviewed first":
		return layoutEdit{Section: selected, Op: "pending"}, true
	}
	return layoutEdit{}, false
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
