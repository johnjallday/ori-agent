package workspace

import (
	"context"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
	"time"
	"unicode"
)

// Unlike a Files draft, an Inbox turn is a single, stateless proposal. The
// page owns edits; the lead sees neither those edits nor any other draft.
type inboxTurn struct {
	lead    string
	input   FolderSuggestionInput
	targets map[string]inboxDestination
	roots   map[string]inboxDestination
}
type inboxSuggestion struct {
	Destination *inboxDestination `json:"destination,omitempty"`
	NewFolder   string            `json:"new_folder,omitempty"`
	Reason      string            `json:"reason,omitempty"`
}

func (h *HTTPHandler) prepareInboxTurn(ref DirectoryReference, root *os.Root, id string, req inboxRequest, sources []linkedMoveBodyItem) (*inboxTurn, error) {
	if len(req.Approved) == 0 || len(req.Approved) > placeFolderMax {
		return nil, errSuggestionStale
	}
	expiry, ok := linkedExpiry(req.Approved[0].Selection, time.Now())
	if !ok {
		return nil, errSuggestionStale
	}
	// Reproduce the exact names shown at opt-in, including subfolder witnesses.
	// Do not expand the send if a folder arrived between preview and Ask.
	destinations, err := h.inboxDestinations(ref, id, req.Scope, expiry)
	if err != nil || !slices.Equal(destinations, req.Approved) {
		return nil, errSuggestionStale
	}
	t := &inboxTurn{input: FolderSuggestionInput{Folders: []string{}}, targets: map[string]inboxDestination{}, roots: map[string]inboxDestination{}}
	for _, d := range destinations {
		if d.Folder == "" {
			if _, duplicate := t.roots[d.Label]; duplicate || strings.ContainsAny(d.Label, `/\`) || d.Label == "" || strings.IndexFunc(d.Label, unicode.IsControl) >= 0 {
				return nil, refuse(http.StatusConflict, "Use distinct, single folder names or choose one link.")
			}
			t.roots[d.Label] = d
			t.input.InboxRoots = append(t.input.InboxRoots, d.Label)
			if d.Into == ref.ID {
				continue
			}
		}
		label := d.Label
		if d.Folder != "" {
			label += "/" + d.Folder
		}
		t.targets[label] = d
		t.input.Folders = append(t.input.Folders, label)
	}
	listing, err := listContainedPage(ref.Path, "")
	if err != nil || listing.rootIdentity != id {
		return nil, errSuggestionStale
	}
	seen, _, _, err := h.linkedMoves.reviewSnapshot(ref, listing)
	if err != nil {
		return nil, errInboxStore
	}
	for _, src := range sources {
		file, ok := h.checkedInboxFile(ref, root, id, src)
		if !ok || seen[file.downloadID] {
			return nil, errSuggestionStale
		}
		t.input.Files = append(t.input.Files, FolderSuggestionFile{Name: file.name, Type: strings.ToLower(path.Ext(file.name))})
	}
	ws, err := h.store.Get(ref.WorkspaceID)
	if err == nil && ws != nil {
		t.lead = ws.EntryAgentName()
	}
	if t.lead == "" || h.folderSuggester == nil {
		return nil, refuse(http.StatusServiceUnavailable, "No workspace lead is available. Choose destinations manually.")
	}
	return t, nil
}

func (h *HTTPHandler) askInboxLead(ctx context.Context, ref DirectoryReference, t *inboxTurn) (any, error) {
	ctx, cancel := context.WithTimeout(ctx, folderProposalTurnTimeout)
	defer cancel()
	answer, err := h.folderSuggester(ctx, ref.WorkspaceID, t.lead, t.input)
	if err != nil {
		return nil, refuse(http.StatusServiceUnavailable, suggestionNotice(answer, err))
	}
	// Never turn model text into an operation. Only a destination from the
	// approved set or a proposed new single leaf can leave this resolver.
	counts := map[string]int{}
	for _, file := range t.input.Files {
		counts[answer.Choices[file.Name]]++
	}
	suggestions := make([]inboxSuggestion, 0, len(t.input.Files))
	for _, file := range t.input.Files {
		name := answer.Choices[file.Name]
		s := inboxSuggestion{}
		if name == "" {
			s.Reason = answer.Reasons[""]
		} else if !strings.EqualFold(path.Base(name), "Trash") {
			if dest, ok := t.targets[name]; ok {
				s.Destination = &dest
			} else if counts[name] >= 2 {
				prefix, leaf, found := strings.Cut(name, "/")
				if parent, ok := t.roots[prefix]; found && ok && validInboxLeaf(leaf) {
					s.Destination = &parent
					s.NewFolder = leaf
				}
			}
			if s.Destination != nil {
				s.Reason = answer.Reasons[name]
			}
		}
		suggestions = append(suggestions, s)
	}
	return map[string]any{"lead": t.lead, "suggestions": suggestions}, nil
}
func validInboxLeaf(name string) bool {
	clean, err := ContainedRelativePath(name)
	return err == nil && clean == name && len(name) <= 255 && !strings.ContainsAny(name, `/\`) && strings.IndexFunc(name, unicode.IsControl) < 0
}
