package server

import (
	"github.com/johnjallday/ori-agent/internal/savedlinks"
	"github.com/johnjallday/ori-agent/internal/savedlinkshttp"
)

// Saved links live only in Ori's own database. No model, tool, workspace or
// search index is given the store.
func (b *ServerBuilder) initializeSavedLinks() {
	if b.sessionStore == nil || b.sessionStore.DB() == nil || b.userProvider == nil || b.resetWork == nil {
		return
	}
	b.savedLinksHandler = savedlinkshttp.NewHandler(savedlinks.NewStore(b.sessionStore.DB()), b.userProvider, b.resetWork)
}
