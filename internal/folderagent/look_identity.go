package folderagent

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/diridentity"
	"github.com/johnjallday/ori-agent/internal/filewatcher"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/sensitive"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// LookAnchor binds an ordinary hire's metadata observation to one lead and link.
type LookAnchor struct{ Root, Reference, LeadID string }

// Only display a single safe name, never a path or a lossy rendering.
func safeLookName(name string) bool {
	return name != "" && name != "." && name != ".." && name == strings.TrimSpace(name) && name == filepath.Base(name) &&
		!strings.ContainsAny(name, `/\`) && utf8.ValidString(name) && utf8.RuneCountInString(name) <= 180 &&
		strings.IndexFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) }) < 0 &&
		!workspace.ContainedEntryExcluded(name) && !filewatcher.ShouldIgnoreFile(name) && !sensitive.ContainsSecretLikeText(name)
}

func completeLookMap(m *foldermap.Map) bool {
	if m == nil || m.Stopped != "" {
		return false
	}
	for _, f := range m.Folders {
		if f.State != foldermap.StateWalked && f.State != foldermap.StateClosed {
			return false
		}
	}
	return true
}

func (s *Service) hiredLookRoot(r *Record) (string, bool) {
	if r.AssignedLink != "" || r.Map == nil || r.LooseDocuments == nil || s.deps.LookAnchor == nil || (r.State != StateReported && r.State != StateKept && !completed(r)) {
		return "", false
	}
	a, ok := s.deps.LookAnchor(r.OwnerUserID, r.WorkspaceID, r.AgentName)
	if !ok || a.Reference == "" || a.LeadID == "" || scopeHash(a) != r.LooseDocuments.LookBinding {
		return "", false
	}
	f, ok := r.Map.Folder("")
	return a.Root, ok && s.currentLookRoot(a.Root, f.BranchWitness)
}

func (s *Service) currentLookRoot(path, witness string) bool {
	if witness == "" || slices.ContainsFunc(s.protectedReviewRoots(), func(p string) bool { return folderpath.RootsOverlap(path, p) }) {
		return false
	}
	info, err := os.Lstat(path) // #nosec G304 G703 -- server-held anchored directory; metadata only.
	return err == nil && diridentity.Of(info) == witness
}
