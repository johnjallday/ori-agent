// Package downloads carries Downloads for Ori inside the Ori program, from the
// one copy of its files. Ori puts them on the Mac when a person asks
// (internal/chromefolder).
package downloads

import "embed"

// Files are what build.mjs ships, and nothing else.
//
//go:embed manifest.json worker.js options.js options.html bridge.js
var Files embed.FS
