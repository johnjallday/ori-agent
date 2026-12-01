package projectlibrary

import (
	"context"
	"sync"
)

// A completed scan announces itself once its listing is saved, and the Home
// Manager's turn follows. A caller that must finish a reviewed step of its own
// first, on the same library revision, holds the announcements of the scans it
// makes and releases them when it is done.

type heldScanEvents struct {
	mu       sync.Mutex
	released bool
	publish  []func()
}

type heldScanEventsKey struct{}

// HoldScanEvents returns a context whose scans are announced only when release is
// called. release may be called more than once; a scan that completes after it is
// announced at once.
func HoldScanEvents(ctx context.Context) (held context.Context, release func()) {
	events := &heldScanEvents{}
	return context.WithValue(ctx, heldScanEventsKey{}, events), func() {
		events.mu.Lock()
		pending := events.publish
		events.publish, events.released = nil, true
		events.mu.Unlock()
		for _, publish := range pending {
			publish()
		}
	}
}

// announceScan publishes a completed scan, or keeps it for the caller that holds
// its events.
func (r *Roots) announceScan(ctx context.Context, scope Scope, digest LibraryDigest) {
	publish := func() { r.library.publishScanCompleted(scope, digest) }
	if events, ok := ctx.Value(heldScanEventsKey{}).(*heldScanEvents); ok {
		events.mu.Lock()
		if !events.released {
			events.publish = append(events.publish, publish)
			events.mu.Unlock()
			return
		}
		events.mu.Unlock()
	}
	publish()
}
