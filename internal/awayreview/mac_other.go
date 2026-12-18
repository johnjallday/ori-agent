//go:build !darwin || !cgo

package awayreview

import (
	"context"
	"time"
)

func idleTime() time.Duration                { return -1 }
func resources(context.Context, bool) sample { return sample{block: "Mac checks unavailable."} }
func backgroundReader() bool                 { return false }
