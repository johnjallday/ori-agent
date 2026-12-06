package server

import (
	"context"
	"net/url"
	"strings"
	"sync"
	"time"
)

// weeklyFarmsTTL is how long the Quests list reuses what it read about the
// person's Farms. The list is polled, and listing Farms reads every workspace's
// tickets from disk, so the read is kept briefly instead of repeated.
const weeklyFarmsTTL = 30 * time.Second

// weeklyFarms is what Review a Farm's results needs to know about the person's
// Farms: whether there is one (FR38), and which one has results to review.
type weeklyFarms struct {
	mu        sync.Mutex
	readAt    time.Time
	hasFarm   bool
	resultURL string
}

// forget drops the kept read, so the next list read sees a Farm just reviewed
// or just built.
func (f *weeklyFarms) forget() {
	f.mu.Lock()
	f.readAt = time.Time{}
	f.mu.Unlock()
}

// weeklyFarmContext reports whether the person has a Farm and the link that
// opens the results of the one with the most new runs, or "" when no Farm has
// any. Without the economy there are no Farms to review.
func (b *ServerBuilder) weeklyFarmContext(ctx context.Context) (bool, string) {
	if b == nil || b.economyService == nil || !b.economyService.Available() {
		return false, ""
	}
	f := &b.weeklyFarms
	f.mu.Lock()
	defer f.mu.Unlock()
	now := time.Now()
	if !f.readAt.IsZero() && now.Sub(f.readAt) < weeklyFarmsTTL {
		return f.hasFarm, f.resultURL
	}
	farms, err := b.economyService.Farms(ctx)
	if err != nil {
		return false, ""
	}
	f.hasFarm, f.resultURL = len(farms) > 0, ""
	// Farms come most pending first, so the first with anything new is the one
	// with the most to review.
	for _, farm := range farms {
		if farm.PendingHarvest <= 0 {
			break
		}
		if link := b.farmResultURL(farm.WorkspaceID, farm.TaskID); link != "" {
			f.resultURL = link
			break
		}
	}
	f.readAt = now
	return f.hasFarm, f.resultURL
}

// farmResultURL is the workspace page's one-shot link that opens a ticket's
// result, which is what collects a Farm's runs: /workspaces/<slug>?task=<id>&result=1.
func (b *ServerBuilder) farmResultURL(workspaceID, taskID string) string {
	src := b.starterWorkspaces()
	if src == nil || strings.TrimSpace(taskID) == "" {
		return ""
	}
	ws, err := src.Get(workspaceID)
	if err != nil || ws == nil || strings.TrimSpace(ws.FolderSlug) == "" {
		return ""
	}
	query := url.Values{"task": {strings.TrimSpace(taskID)}, "result": {"1"}}
	return "/workspaces/" + url.PathEscape(strings.TrimSpace(ws.FolderSlug)) + "?" + query.Encode()
}
