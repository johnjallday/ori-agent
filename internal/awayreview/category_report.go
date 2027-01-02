package awayreview

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/johnjallday/ori-agent/internal/homecategories"
)

type categoryResult struct {
	Category string `json:"category"`
	Status   string `json:"status"`
	Reason   string `json:"reason,omitempty"`
	Findings int    `json:"findings"`
	Revision string `json:"revision,omitempty"`
}

// Store only opaque links to current categories and the exact saved look.
// No copy of a directory, category label or finding lives in history.
func (run session) categoryArchive() (string, error) {
	if run.Categories == nil {
		return "", nil
	}
	visit := *run.Categories
	visit.Items = slices.Clone(visit.Items)
	for i := range visit.Items {
		ref := &visit.Items[i]
		ref.Category = digest(visit.Scope, ref.Category)
		ref.ID = ""
	}
	data, err := json.Marshal(visit)
	return string(data), err
}

func (s *Service) categoryReport(ctx context.Context, owner string, v *View, live session, raw, outcome string) error {
	var visit categoryVisit
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &visit); err != nil {
			return err
		}
	} else if live.ID == v.Review && live.Categories != nil {
		visit = *live.Categories
	} else {
		return nil
	}
	b, key, d, err := s.categoryContext(ctx, owner)
	if err != nil || key != visit.Binding || b.Scope != visit.Scope {
		return nil
	}
	changed := false
	for _, ref := range visit.Items {
		name := ref.Category
		if raw != "" {
			i := slices.IndexFunc(d.Review.Categories, func(n string) bool { return digest(b.Scope, n) == ref.Category })
			if i < 0 {
				continue
			}
			name = d.Review.Categories[i]
		}
		if !d.Confirmed(name) {
			continue
		}
		entry := categoryResult{Category: name}
		switch {
		case outcome == "interrupted":
			entry.Status, entry.Reason = "cancelled", "Review ended before findings were saved."
		case outcome != "complete" && d.Away[name].Run == v.Review:
			entry.Status, entry.Reason = "pending", "Waiting for this review to finish."
		case ref.Epoch == "":
			entry.Status, entry.Reason = "skipped", "The category or folder access changed."
		case d.Looks[name].Epoch != ref.Epoch:
			continue // forgotten or superseded, never redirect to a newer look
		default:
			b.Category = name
			changed = d.Recheck(ctx, b) || changed
			look := d.VisibleLook(name)
			if len(look.Roots) == 0 {
				entry.Status, entry.Reason = "skipped", "Folders are no longer available."
			} else {
				entry.Status = "completed"
				entry.Findings = len(look.Matches())
				if look.Omitted > 0 {
					entry.Status, entry.Reason = "partial", "Some items changed, were unavailable or exceeded the review limits."
					if ref.Skipped > 0 {
						entry.Reason = "A selected folder was unavailable and was skipped."
					}
				}
			}
		}
		v.CategoryResults = append(v.CategoryResults, entry)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if changed {
		review, err := homecategories.SaveTo(ctx, s.db, b.Scope, d)
		if err != nil {
			return ErrChanged
		}
		d.Review = review
	}
	fresh, current, latest, err := s.categoryContext(ctx, owner)
	if err != nil || fresh.Scope != b.Scope || current != key || latest.Review.Revision != d.Review.Revision {
		return ErrChanged
	}
	for i, row := range v.CategoryResults {
		if row.Status == "completed" || row.Status == "partial" {
			v.CategoryResults[i].Revision = d.Review.Revision
		}
	}
	return nil
}
