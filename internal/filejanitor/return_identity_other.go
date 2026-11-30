//go:build !darwin && !linux

package filejanitor

import "os"

func returnIdentity(_ string, _ os.FileInfo) string { return "" }
