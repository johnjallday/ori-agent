//go:build darwin && cgo

// Test-only Go overlay for scripts/e2e-away-review.sh. This file is never
// compiled into an ordinary server. Even this build must see the disposable
// split profile and its launcher marker before it reports any quiet time.
package awayreview

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

var ticks atomic.Uint32

func idleTime() time.Duration {
	home, err := os.UserHomeDir()
	root := os.Getenv("ORI_AWAY_TEST_ROOT")
	sandbox := filepath.Dir(home)
	if err != nil || !filepath.IsAbs(root) || !strings.HasPrefix(filepath.Base(root), "tmp-away.") ||
		filepath.Dir(sandbox) != root || !strings.HasPrefix(filepath.Base(sandbox), "ori-demo.") ||
		filepath.Base(home) != "home" || os.Getenv("ORI_DATA_DIR") != filepath.Join(sandbox, "data") {
		return -1
	}
	if _, err := os.Stat(filepath.Join(sandbox, ".ori-demo-owner")); err != nil {
		return -1
	}
	if _, err := os.Stat(filepath.Join(home, "simulate-return")); !os.IsNotExist(err) {
		return 0
	}
	return 24 * time.Hour
}

func resources(context.Context) sample {
	return sample{cpu: [4]uint32{0, 0, ticks.Add(100), 0}}
}
