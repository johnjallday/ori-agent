package filesearch

import "context"

// Capabilities describe adapters available in this session, not coverage of
// any particular folder. In particular, native search can return no hints.
type Capabilities struct {
	IndexedFilenames bool `json:"indexed_filenames"`
	NativeSearch     bool `json:"native_search"`
	ChangeTracking   bool `json:"change_tracking"`
	DesktopActions   bool `json:"desktop_actions"`
}

const maxNative = 96

// NativeSearch gets only current, approved roots. Returned paths are untrusted
// candidates, never authority to read a file or display metadata.
type NativeSearch func(ctx context.Context, roots []string, term string) ([]string, error)

func (s *Service) Capabilities() Capabilities {
	caps := HostCapabilities()
	caps.NativeSearch = s.Native != nil
	return caps
}
