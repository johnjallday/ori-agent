//go:build browserfixture && sourcefixture

package workspaceapp

// Only for isolated demos alongside the offline Bridge transport. The test
// owner is compiled into a separate binary; never pass automation flags to
// the production reader or accept a path from the environment.
func init() { readerBinary = "ori-reader-test" }
