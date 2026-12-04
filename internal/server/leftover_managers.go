package server

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/config"
)

// tidyLeftoverManagers runs the one-time tidy of managers whose workspaces
// were deleted before managers went to the Trash with them (see
// sessionhttp.TidyLeftoverManagers). Like the other startup maintenance, it
// runs only for a Workspace Directory this data dir has confirmed, and never
// while a reset is pending. It never fails the start.
func (b *ServerBuilder) tidyLeftoverManagers() {
	if b.sessionHandler == nil || !b.workspaceStartupMaintenanceApproved() {
		return
	}
	b.sessionHandler.TidyLeftoverManagers(context.Background(), config.DefaultDataDir(), nil)
}
