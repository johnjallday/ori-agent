//go:build !darwin

package filesearch

import (
	"context"
	"time"
)

func HostCapabilities() Capabilities { return Capabilities{} }

func fileIdentity(string) string           { return "" }
func indexedReader(string, string) string  { return "" }
func inspect(Source, string) (entry, bool) { return entry{}, false }

func confirmedMissing(Source, string) bool { return false }

func disconnected(Source) bool { return false }

func rootExistedAt(string, string, time.Time) bool { return false }

func dispatch(context.Context, Source, entry, bool, func(context.Context, string, string) error) error {
	return ErrUnavailable
}

func (AwayRoot) BlockedAncestor(AwayFile) string              { return "" }
func eligibleSelection(string, string, string) bool           { return false }
func rootWitness(string) (string, error)                      { return "", ErrUnavailable }
func walk(context.Context, Source, func([]entry) error) error { return ErrUnavailable }

func walkAway(context.Context, Source, []string, *awayWalk, func([]entry) error) error {
	return ErrUnavailable
}

func walkExcept(context.Context, Source, []string, bool, func([]entry) error) error {
	return ErrUnavailable
}
func libraryRead(Source, libraryFile, bool) ([]byte, int64, error) { return nil, 0, ErrUnavailable }
func libraryReadContext(context.Context, Source, libraryFile, bool) ([]byte, int64, error) {
	return nil, 0, ErrUnavailable
}

func (AwayRoot) tagOptions(context.Context) ([]TagOption, bool, error) {
	return nil, false, ErrUnavailable
}
