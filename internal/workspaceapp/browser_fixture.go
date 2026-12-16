//go:build browserfixture && sourcefixture

package workspaceapp

import "sync/atomic"

// Only in disposable demos alongside the offline Bridge transport. Deterministic
// owner actions for tests/workspace-browser.spec.ts. The test owner is compiled
// into a separate binary. No request fields configure or drive the browser.
func init() {
	readerBinary = "ori-reader-test"
	var teachings, reads atomic.Int32
	readerScenario = func(p readingPlan) []string {
		if p.Site == "card" {
			if p.Layout == 0 {
				switch teachings.Add(1) {
				case 3:
					return []string{"layout"}
				case 4:
					return []string{"wait"}
				}
			} else if reads.Add(1) >= 3 {
				return []string{"layout"}
			}
		}
		return nil
	}
}
