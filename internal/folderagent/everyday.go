package folderagent

import "context"

// EverydayHQ and EverydayRoot share the chooser's host configuration without
// entering the choose/hire flow (which includes a first look).
func (s *Service) EverydayHQ(ctx context.Context, owner string) string {
	if s == nil || s.deps.ActiveHQ == nil || owner == "" {
		return ""
	}
	return s.deps.ActiveHQ(ctx, owner)
}

func (s *Service) EverydayRoot(key string) (string, error) {
	if s == nil || s.deps.KnownFolderRoot == nil {
		return "", ErrUnavailable
	}
	return s.deps.KnownFolderRoot(key)
}
