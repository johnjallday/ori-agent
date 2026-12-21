//go:build !unix

package plugin

import "os"

const iconOpenFlags = os.O_RDONLY
