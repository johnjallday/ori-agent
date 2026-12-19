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
	Warning     string `json:"warning,omitempty"`
	Unavailable int    `json:"unavailable,omitempty"`
	Stale       int    `json:"stale,omitempty"`
}

type queryRower interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func coverage(ctx context.Context, db queryRower, owner, id string, f *Folder) error {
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
		return nil
	}
	err = db.QueryRowContext(ctx, `SELECT count(*),count(*) FILTER(WHERE priority<?),count(*) FILTER(WHERE reused),count(*) FILTER(WHERE priority=?),
		count(*) FILTER(WHERE change='new' AND priority>=?),count(*) FILTER(WHERE change='changed' AND priority>=?)
		FROM away_seen WHERE owner=? AND scope=? AND run=?`, finished, retryNextTime, finished, finished, owner, f.Proof, id).Scan(&p.Total, &p.Remaining, &p.Reused, &p.Incomplete, &p.New, &p.Changed)
	if err != nil {
		return err
	}
	f.Progress = &p
	return nil
}
