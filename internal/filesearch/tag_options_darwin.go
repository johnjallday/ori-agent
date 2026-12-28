package filesearch

import (
	"context"
	"io"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/sensitive"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"golang.org/x/sys/unix"
)

// Only the top level. An option pins the original item, not a path that
// someone could replace between displaying and confirming a selection.
func (a AwayRoot) tagOptions(ctx context.Context) ([]TagOption, bool, error) {
	dir, st, err := openDirectory(a.Path)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = dir.Close() }()
	witness, err := pinnedRoot(dir, &st)
	if err != nil || witness != a.Witness || !libraryDirectory(dir) {
		return nil, false, ErrLink
	}
	names, err := dir.Readdirnames(501)
	if err != nil && err != io.EOF {
		return nil, false, ErrUnavailable
	}
	var options []TagOption
	limited := len(names) > 500
	for _, name := range names[:min(len(names), 500)] {
		if ctx.Err() != nil {
			return nil, false, ctx.Err()
		}
		if !allowedRelative(name) || workspace.ContainedEntryExcluded(name) || excludedPath(name, a.Exclude) || sensitive.ContainsSecretLikeText(name) {
			continue
		}
		var child unix.Stat_t
		if unix.Fstatat(int(dir.Fd()), name, &child, unix.AT_SYMLINK_NOFOLLOW) != nil || child.Dev != st.Dev || !eligible(&child) {
			limited = true
			continue
		}
		folder := child.Mode&unix.S_IFMT == unix.S_IFDIR
		if folder && skipDirectory(name) || !folder && (child.Mode&unix.S_IFMT != unix.S_IFREG || child.Nlink != 1) {
			continue
		}
		token := tagDigest([]any{a, name, objectWitness(a.Witness, &child), child.Ctim.Nano()})
		options = append(options, TagOption{name, folder, token, objectWitness(a.Witness, &child)})
	}
	slices.SortFunc(options, func(a, b TagOption) int {
		if a.Folder != b.Folder {
			if a.Folder {
				return -1
			}
			return 1
		}
		return strings.Compare(folded(a.Name), folded(b.Name))
	})
	return options, limited, nil
}
