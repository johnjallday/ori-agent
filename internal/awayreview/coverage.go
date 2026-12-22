package awayreview

import (
	"context"
	"database/sql"
	"errors"
)

type Progress struct {
	Total       int    `json:"total"`
	Remaining   int    `json:"remaining"`
	Reused      int    `json:"reused"`
	New         int    `json:"new"`
	Changed     int    `json:"changed"`
	Incomplete  int    `json:"incomplete"`
	Partial     int    `json:"partial,omitempty"`
	Skipped     int    `json:"skipped,omitempty"`
	Unreadable  int    `json:"unreadable,omitempty"`
	Unsupported int    `json:"unsupported,omitempty"`
	Warning     string `json:"warning,omitempty"`
	Unavailable int    `json:"unavailable,omitempty"`
	Stale       int    `json:"stale,omitempty"`
}

type queryRower interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func coverage(ctx context.Context, db queryRower, owner, id string, f *Folder) error {
	return visitCoverage(ctx, db, owner, id, f, isScan(id))
}

func visitCoverage(ctx context.Context, db queryRower, owner, id string, f *Folder, keepCounts bool) error {
	var p Progress
	err := db.QueryRowContext(ctx, `SELECT problem,unavailable FROM away_coverage WHERE owner=? AND scope=? AND run=?`, owner, f.Proof, id).Scan(&p.Warning, &p.Unavailable)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if p.Warning == revoked {
		f.Problem = revoked
		if !keepCounts {
			return nil
		}
		// The folder may have been revoked after publishing its inventory.
		// Keep anonymous coverage, never the revoked evidence.
		p.Warning = ""
	}
	err = db.QueryRowContext(ctx, `SELECT count(*),count(*) FILTER(WHERE priority<?),count(*) FILTER(WHERE reused),count(*) FILTER(WHERE priority=?),
		count(*) FILTER(WHERE change='new' AND priority>=? AND status<>'skipped'),count(*) FILTER(WHERE change='changed' AND priority>=? AND status<>'skipped'),
		count(*) FILTER(WHERE status='partial' AND priority=?),count(*) FILTER(WHERE status='skipped' AND priority=?),count(*) FILTER(WHERE status='unreadable' AND priority=?),
		count(*) FILTER(WHERE status='unsupported' AND priority>=?)
		FROM away_seen WHERE owner=? AND scope=? AND run=?`, finished, retryNextTime, finished, finished, retryNextTime, retryNextTime, retryNextTime, finished, owner, f.Proof, id).Scan(&p.Total, &p.Remaining, &p.Reused, &p.Incomplete, &p.New, &p.Changed, &p.Partial, &p.Skipped, &p.Unreadable, &p.Unsupported)
	if err != nil {
		return err
	}
	if f.Problem == "" || p.Total > 0 || p.Unavailable > 0 {
		f.Progress = &p
	}
	return nil
}
