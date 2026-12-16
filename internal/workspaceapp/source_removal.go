package workspaceapp

import (
	"fmt"
	"slices"
)

const disconnected = "Disconnected locally"

// Disconnect forgets the grant and account snapshots only. Removing saved
// observations is a separate, reviewed ledger edit on an exact app revision.
// Never delete a statement, manual expense, or file/issuer-backed purchase.
func (s *State) removeFeed() []string {
	var lines []string
	for i := range s.Records {
		r := &s.Records[i]
		e := r.Evidence
		if e == nil || len(e.Feed) == 0 {
			continue
		}
		before := len(e.Charges)
		e.Charges = slices.DeleteFunc(e.Charges, func(c Charge) bool {
			if e.Origins[c.Ref] != bridgeSource {
				return false
			}
			delete(e.Origins, c.Ref)
			delete(e.Links, c.Ref)
			delete(e.Corrections, c.Ref)
			return true
		})
		removed := before - len(e.Charges)
		if removed > 0 {
			r.reopen()
		}
		lines = append(lines, fmt.Sprintf("%s · %s · Remove %d Bridge-only purchases and %d source matches", r.Values["Account"], r.Values["Period"], removed, len(e.Feed)))
		e.Feed = nil
		r.History = slices.DeleteFunc(r.History, func(event sourceEvent) bool { return event.Source == bridgeSource })
	}
	return lines
}
