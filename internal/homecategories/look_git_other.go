//go:build !unix

package homecategories

import "os"

// Without a single-link witness, retain marker-only evidence.
func gitLine(*os.Root, string) string { return "" }
