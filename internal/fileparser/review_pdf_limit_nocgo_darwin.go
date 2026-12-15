//go:build darwin && !cgo

package fileparser

// Without PDFKit or Vision, the Darwin worker only needs its Go heap watchdog.
func withinPDFMemory() bool { return true }
