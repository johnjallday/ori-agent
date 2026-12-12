//go:build !darwin || !cgo

package filesearch

func HostNativeSearch() NativeSearch { return nil }
