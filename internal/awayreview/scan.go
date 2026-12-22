package awayreview

import (
	"context"
	"strings"
)

// Only the service mints run IDs. Namespace them so the same discriminator
// survives a restart and archiving. KeepRunning is an input policy, not origin.
const scanPrefix = "scan-"

func isScan(id string) bool { return strings.HasPrefix(id, scanPrefix) }

// Never use the Away configuration or records projection for a scan. In
// particular, don't consult the analyzer or prefill an earlier content grant.
func (s *Service) scanOptions(ctx context.Context, owner string, run session) (View, error) {
	v := View{Revision: s.revision, Review: run.ID, Scan: isScan(run.ID), State: run.State, Reason: run.Reason}
	if run.ID != "" && run.State != "complete" {
		if v.Scan {
			folders, err := snapshot(ctx, s.db, owner, run)
			if err != nil {
				return View{}, err
			}
			if run.chosen() {
				root, ok := s.current(ctx, owner, run.Selected[0])
				if !ok || run.Selected[0].Proof != run.ID || folders[0].Problem != "" {
					folders[0].Problem = accessLost
					v.Reason = "Stop this scan to keep its counts and choose again."
				} else {
					folders[0].Location = root.Label
				}
			}
			v.Folders = folders
		}
		return v, nil
	}
	if err := s.db.QueryRowContext(ctx, `SELECT coalesce((SELECT run FROM away_history
		WHERE owner=? AND (run GLOB ? OR saved_scan<>'') ORDER BY rowid DESC LIMIT 1),'')`, owner, scanPrefix+"*").Scan(&v.LastScan); err != nil {
		return View{}, err
	}
	for _, key := range keys {
		v.Folders = append(v.Folders, s.offer(ctx, owner, key))
	}
	definitions, err := s.savedScans(ctx, owner)
	v.SavedScans = definitions
	return v, err
}
