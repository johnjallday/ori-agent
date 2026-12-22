package awayreview

import (
	"context"
	"crypto/rand"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

// FolderChoice is deliberately not a Selection. Neither Away nor a chat
// start can supply a picker token in place of a manager's proof.
type FolderChoice struct {
	Token    string `json:"token"`
	Contents bool   `json:"contents"`
}

type FolderPreview struct {
	FolderChoice
	Location string   `json:"location"`
	Excluded []string `json:"excluded,omitempty"`
}

type pendingFolder struct {
	FolderChoice
	owner, revision string
	root            filesearch.AwayRoot
	expires         time.Time
	reviewed        bool
}

func (s *Service) stillChosen(ctx context.Context, owner string, root filesearch.AwayRoot) bool {
	if s.host.ChosenRoot == nil || root.Path == "" || root.Witness == "" {
		return false
	}
	now, err := s.host.ChosenRoot(ctx, owner, root.Path)
	return err == nil && now.Path == root.Path && now.Witness == root.Witness &&
		slices.Equal(now.Exclude, root.Exclude) && slices.Equal(now.LibraryEpochs, root.LibraryEpochs)
}

// Consume even on a failed recheck. A changed scope must not become valid
// again by restoring a missing drive or undoing an exclusion.
func (s *Service) takeChoice(ctx context.Context, owner string, r Request, reviewed bool) (pendingFolder, error) {
	p := s.choice
	if r.Choice == nil || p.owner != owner || p.Token == "" || p.Token != r.Choice.Token {
		return pendingFolder{}, ErrChanged
	}
	s.choice = pendingFolder{}
	if p.revision != s.revision || p.reviewed != reviewed || (reviewed && p.Contents != r.Choice.Contents) ||
		!time.Now().Before(p.expires) || !s.stillChosen(ctx, owner, p.root) || ctx.Err() != nil {
		return pendingFolder{}, ErrChanged
	}
	return p, nil
}

func (s *Service) previewFolder(ctx context.Context, owner string, r Request) (View, error) {
	v := View{Revision: s.revision}
	if r.Action == "scan-discard" {
		if s.choice.owner == owner && s.choice.Token == r.Choice.Token {
			s.choice = pendingFolder{}
		}
		return v, nil
	}
	var p pendingFolder
	if r.Action == "scan-pick" {
		if s.picking {
			return View{}, ErrChanged
		}
		s.choice = pendingFolder{}
		if s.host.PickFolder == nil || s.host.ChosenRoot == nil {
			return View{}, filesearch.ErrUnavailable
		}
		// A native dialog can stay open for minutes. Don't block a stop,
		// forget or a competing start, and discard any late response.
		s.picking = true
		pick, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		s.mu.Unlock()
		path, chosen, err := s.host.PickFolder(pick)
		s.mu.Lock()
		s.picking = false
		if s.closed || r.Revision != s.revision || pick.Err() != nil {
			return View{}, ErrChanged
		}
		if err != nil || !chosen {
			return v, err
		}
		root, err := s.host.ChosenRoot(ctx, owner, path)
		if err != nil || root.Path != path || root.Witness == "" || root.Label == "" {
			v.Reason = "Choose a local APFS folder outside protected folders, workspaces and exclusions."
			return v, nil
		}
		p = pendingFolder{owner: owner, revision: s.revision, root: root, expires: time.Now().Add(5 * time.Minute)}
	} else {
		var err error
		p, err = s.takeChoice(ctx, owner, r, false)
		if err != nil {
			return View{}, err
		}
		p.Contents, p.reviewed = r.Choice.Contents, true
	}
	p.Token = rand.Text()
	s.choice = p
	v.Choice = &FolderPreview{p.FolderChoice, p.root.Label, slices.Clone(p.root.Exclude)}
	return v, nil
}
