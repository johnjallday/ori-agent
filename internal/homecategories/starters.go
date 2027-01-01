package homecategories

import "slices"

// Confirmed requires an explicit edit or an accepted assignment that's still
// present. A scanner label, First Look, or memory grant is not an interest.
func (d Document) Confirmed(name string) bool {
	if name == "" || !slices.Contains(d.Review.Categories, name) {
		return false
	}
	if slices.Contains(d.Created, name) {
		return true
	}
	for _, f := range d.Review.Folders {
		if f.Category == name && d.Corrections[f.ID] == name {
			return true
		}
	}
	return false
}
