//go:build !darwin || !cgo

package filesearch

func watchRoot(string) changeStream { return nil }
