//go:build !windows && !darwin && !linux

package directoryid

// Generation declines persistent matches on unsupported platforms.
func Generation(string) string { return "" }
