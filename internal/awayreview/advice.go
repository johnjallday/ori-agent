package awayreview

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// Choices are local context, not part of the access proof and never model input.
type Choices struct {
	Convention, Destination, Desktop, Reason, Example string
	DownloadLearning, Pinned, CanGroup                bool
}

type Advice struct {
	AI       *AISuggestion `json:"ai,omitempty"`
	Learning Learning      `json:"learning"`
	Title    string        `json:"title"`
	Reasons  []string      `json:"reasons"`
}

// Build only on deliberate inspection. A cached explanation could outlive
// a rejection, an unpin, a change of manager or a forgotten example.
func (s *Service) explain(ctx context.Context, owner string, sel Selection, d *Finding) error {
	scope, err := s.resolve(ctx, owner, sel.Key)
	if err != nil || scope.proof(owner, sel.Key) != sel.Proof {
		return ErrChanged
	}
	choices := func(path string) Choices {
		if s.host.Choices == nil {
			return Choices{}
		}
		return s.host.Choices(ctx, owner, sel.Key, scope, path)
	}
	c := choices(d.Path)
	d.Decisions = followups(sel.Key, *d, c)
	if c.Destination != "" {
		// A move receipt does not override a rejected or forgotten pair.
		var peer record
		err := peer.scan(s.db.QueryRowContext(ctx, `SELECT `+recordColumns+` FROM away_files WHERE owner=? AND scope=? AND run=? AND contents=? AND path=? AND priority>=?`, owner, sel.Proof, d.run, d.Contents, c.Example, finished))
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err != nil || d.rejected[peer.version] || peer.finding.Status == "skipped" || !scope.Root.Current(ctx, peer.file) {
			c.Destination = ""
		}
	}
	a := &Advice{Title: "Review individually"}
	d.Advice = a
	add := func(reason string) { a.Reasons = append(a.Reasons, reason) }
	if corrected := d.Corrections["category"]; corrected != "" {
		a.Title = "Your category: " + corrected
		add("Your correction for this version takes priority.")
	} else if d.Category != "" {
		a.Title = "Consider “" + d.Category + "”"
		if d.CategorySource == "text" {
			add("The local text suggests this category. View its evidence below.")
		} else {
			add("Category clue from the reviewed filename or file type.")
		}
	}
	if c.Convention != "" {
		add("Your Documents organizing preference (context only): “" + c.Convention + "”")
	}
	if len(d.Matches) > 0 {
		switch sel.Key {
		case "documents":
			add("Check related work: " + d.Related + ". See the paired clues below.")
		case "downloads":
			a.Title = "Compare possible versions"
			add("Possible recurring download: " + d.Related + ". Similar names do not prove version order or identical contents.")
		case "desktop":
			a.Title = "Review as a working group"
			add("Possible working group with " + d.Related + ". See the paired clues below.")
			for _, peer := range d.Matches {
				if choice := choices(peer.Path); choice.Desktop == "Keep visible" {
					add(fmt.Sprintf("Keep %s visible. %s", peer.Path, choice.Reason))
				}
			}
		}
	}
	if c.Destination != "" && c.DownloadLearning {
		a.Title = "Consider “" + c.Destination + "”"
		add(c.Reason)
	}
	if c.Desktop != "" {
		a.Title = c.Desktop
		add(c.Reason)
	}
	switch d.Status {
	case "readable":
		add("Based on this local review, not a comparison of entire files.")
	case "partial":
		add("Partial local read. Missing text could change this suggestion.")
	default:
		add("Metadata only. The contents could not be verified.")
	}
	return s.preferences(ctx, owner, scope, sel, d, c)
}
