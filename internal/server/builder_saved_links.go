package server

import (
	"net/http"

	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
	"github.com/johnjallday/ori-agent/internal/savedlinkshttp"
	"github.com/johnjallday/ori-agent/internal/urlsafety"
)

// Saved links live only in Ori's own database. No model, tool, workspace or
// search index is given the store.
func (b *ServerBuilder) initializeSavedLinks() {
	if b.sessionStore == nil || b.sessionStore.DB() == nil || b.userProvider == nil || b.resetWork == nil {
		return
	}
	// The reader for Fill in details and a page handed over. Every request gets its own connection: Go
	// repeats a request when a kept connection turns out to be closed, and one
	// press is one read.
	transport := urlsafety.NewPublicTransport()
	transport.DisableKeepAlives = true
	pages := linkcontext.NewHTTPPages(&http.Client{Transport: transport})
	b.savedLinksHandler = savedlinkshttp.NewHandler(savedlinks.NewStore(b.sessionStore.DB()), b.userProvider, b.resetWork, pages)
}
