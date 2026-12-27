//go:build race

package fileparser

import (
	"testing"
	"time"
)

// With the race detector a worker is this binary, and the detector sleeps a
// second as a process exits with success unless GORACE tells it not to. A
// worker that sat that second out could not answer in under one, however idle
// the machine. One that is spared it answers in a few milliseconds, so the
// fastest of a few tries says which this is. Both ways Ori starts a worker are
// tried, each with a document its worker reads to the end: a worker that fails
// never sleeps.
func TestAWorkerDoesNotSitOutTheRaceDetectorsExitSleep(t *testing.T) {
	document := sevenPageAgreement()
	for name, start := range map[string]func(){
		"pages":  func() { runPDFWorker(t.Context(), document, time.Minute, inboxPDFMode) },
		"review": func() { _, _ = readReviewPDF(t.Context(), document) },
	} {
		fastest := time.Hour
		for range 5 {
			began := time.Now()
			start()
			if fastest = min(fastest, time.Since(began)); fastest < time.Second {
				break
			}
		}
		if fastest >= time.Second {
			t.Errorf("%s worker: the fastest of five took %v", name, fastest)
		}
	}
}
