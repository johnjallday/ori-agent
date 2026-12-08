package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// This is the entire data boundary of the suggestion turn. No paths, tokens,
// workspace records, unselected filenames or file readers cross it.
type FolderSuggestionInput struct {
	Files   []FolderSuggestionFile `json:"files"`
	Folders []string               `json:"existing_folders"`
}
type FolderSuggestionFile struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

// Lead and Provider identify who was asked, even when no proposal came back.
// They are local display labels, not part of the input sent to the model.
type FolderSuggestionAnswer struct {
	Lead, Provider string
	Choices        map[string]string
}
type FolderSuggester func(context.Context, string, FolderSuggestionInput) (FolderSuggestionAnswer, error)

func (h *HTTPHandler) SetFolderSuggester(ask FolderSuggester) { h.folderSuggester = ask }

func downloadsLink(ref DirectoryReference) bool {
	return strings.EqualFold(ref.Name, "Downloads") || strings.EqualFold(filepath.Base(ref.Path), "Downloads")
}

// Empty choice means stay. An existing folder is proved by its selection;
// a new folder is proved by the parent's selection and a single free name.
type suggestedFolder struct {
	Name      string `json:"name"`
	Selection string `json:"selection,omitempty"`
}
type folderProposal struct {
	Lead            string            `json:"lead,omitempty"`
	Notice          string            `json:"notice,omitempty"`   // No agent proposal; the verified picker still works.
	Rejected        int               `json:"rejected,omitempty"` // Unusable model destinations, not explicit stay decisions.
	Folders         []suggestedFolder `json:"folders"`
	Choices         []string          `json:"choices"`
	ParentSelection string            `json:"parent_selection"`
}

func (h *HTTPHandler) suggestionRequest(w http.ResponseWriter, r *http.Request, body any) (DirectoryReference, error) {
	w.Header().Set("Cache-Control", "no-store")
	if !ExactLocalOrigin(r) || !h.linkedDesktop || h.typedFolderPaths == nil || h.linkedMoves == nil {
		return DirectoryReference{}, refuse(http.StatusForbidden, "Use Files on the local Mac for this action.")
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	d.DisallowUnknownFields()
	if kind != "application/json" || err != nil || r.URL.RawQuery != "" || d.Decode(body) != nil || d.Decode(new(any)) != io.EOF {
		return DirectoryReference{}, refuse(http.StatusBadRequest, "Choose listed files from one Downloads folder.")
	}
	ref, err := h.linkedFileSource(r.PathValue("workspaceID"), r.PathValue("dirId"))
	if err != nil || !downloadsLink(ref) || !h.validMutationFolder(ref.Path) {
		return DirectoryReference{}, refuse(http.StatusForbidden, "This Downloads link is not available for moves.")
	}
	return ref, nil
}

func selectionParent(items []linkedMoveBodyItem) (string, error) {
	invalid := refuse(http.StatusBadRequest, "Select up to 200 different files from one Downloads folder.")
	if len(items) == 0 || len(items) > maxLinkedMoveItems {
		return "", invalid
	}
	seen := map[string]bool{}
	parent := path.Dir(items[0].Path)
	for _, item := range items {
		rel, err := ContainedRelativePath(item.Path)
		if err != nil || rel != item.Path || seen[rel] || path.Dir(rel) != parent || item.Selection == "" {
			return "", invalid
		}
		seen[rel] = true
	}
	if parent == "." {
		parent = ""
	}
	return parent, nil
}

var errSuggestionStale = refuse(http.StatusConflict, "Selection or destination changed. Refresh Files and select again.")

func (h *HTTPHandler) SuggestLinkedFolders(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Items []linkedMoveBodyItem `json:"items"`
	}
	ref, err := h.suggestionRequest(w, r, &body)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	out, err := h.previewFolders(r.Context(), ref, body.Items)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *HTTPHandler) previewFolders(ctx context.Context, ref DirectoryReference, items []linkedMoveBodyItem) (folderProposal, error) {
	var out folderProposal
	parent, err := selectionParent(items)
	if err != nil {
		return out, err
	}
	root, id, err := openLinkedRoot(ref.Path)
	if err != nil {
		return out, errSuggestionStale
	}
	defer func() { _ = root.Close() }()
	dir, release, err := openLinkedFolder(root, parent)
	if err != nil {
		return out, errSuggestionStale
	}
	defer release()
	info, err := dir.Stat(".")
	if err != nil || !h.validMutationFolder(filepath.Join(ref.Path, filepath.FromSlash(parent))) {
		return out, errSuggestionStale
	}
	witness := directoryid.Witness(info)
	input := FolderSuggestionInput{Folders: []string{}}
	for _, item := range items {
		expires, valid := linkedExpiry(item.Selection, time.Now())
		checked, ok := h.checkMoveItem(ref, root, id, item.Path, item.Selection, expires)
		if !valid || !ok || checked.folder {
			return out, errSuggestionStale
		}
		input.Files = append(input.Files, FolderSuggestionFile{checked.name, strings.ToLower(path.Ext(checked.name))})
	}
	listing, err := ListWitnessedPage(ref.Path, parent, id, witness)
	if err != nil {
		return out, errSuggestionStale
	}
	expiry := time.Now().Add(linkedSelectionTTL).Unix()
	out = folderProposal{Folders: []suggestedFolder{}, Choices: make([]string, len(items)), ParentSelection: h.destinationSelection(ref, id, parent, witness, expiry)}
	byName := map[string]string{}
	for _, entry := range listing.Entries {
		if !entry.folderVerified || !h.validMutationFolder(filepath.Join(ref.Path, filepath.FromSlash(entry.RelativePath))) {
			continue
		}
		token := h.linkedActions(ref, id, entry, expiry).DestinationSelection
		if token == "" {
			continue
		}
		out.Folders = append(out.Folders, suggestedFolder{entry.Name, token})
		input.Folders = append(input.Folders, entry.Name)
		byName[strings.ToLower(entry.Name)] = entry.Name
	}
	// Only model failures return a manual draft. Source/access validation
	// failures above remain hard refusals with no selections or destinations.
	var answer FolderSuggestionAnswer
	if h.folderSuggester != nil {
		turn, cancel := context.WithTimeout(ctx, 60*time.Second)
		defer cancel()
		answer, err = h.folderSuggester(turn, ref.WorkspaceID, input)
	}
	out.Lead = answer.Lead
	if err != nil || answer.Choices == nil {
		out.Notice = suggestionNotice(answer, err)
		return out, nil
	}
	plan := &linkedMovePlan{ref: ref, dest: parent}
	for i, file := range input.Files {
		name := strings.TrimSpace(answer.Choices[file.Name])
		if name == "" {
			continue
		}
		key := strings.ToLower(name)
		existing, ok := byName[key]
		if !ok {
			existing, err = h.checkNewFolder(plan, root, name)
			if err != nil {
				out.Rejected++
				continue
			}
			byName[key] = existing
			out.Folders = append(out.Folders, suggestedFolder{Name: existing})
		}
		out.Choices[i] = existing
	}
	return out, nil
}

func suggestionNotice(answer FolderSuggestionAnswer, err error) string {
	lead := answer.Lead
	if lead == "" {
		return "No workspace lead is available to suggest folders."
	}
	switch {
	case errors.Is(err, ErrFolderSuggestionCap):
		return answer.Provider + " can’t hold " + lead + " to the output limit set for it, so nothing was sent."
	case errors.Is(err, ErrFolderSuggestionUserInstructions):
		return answer.Provider + " would add your global AGENTS.md instructions to the request, so nothing was sent."
	case errors.Is(err, ErrFolderSuggestionUnsupported):
		return answer.Provider + " can’t run a names-only suggestion for " + lead + "."
	case errors.Is(err, ErrFolderSuggestionReply):
		return lead + " didn’t return a usable folder proposal."
	case errors.Is(err, ErrFolderSuggestionCall):
		return lead + " couldn’t complete the request with " + answer.Provider + "."
	default:
		return "Folder suggestions from " + lead + " are unavailable."
	}
}

var (
	ErrFolderSuggestionUnsupported = errors.New("folder suggestion posture unsupported")
	// Both decline before the selection is sent: the lead's output limit
	// cannot be enforced, or the CLI would add the user's own instructions.
	ErrFolderSuggestionCap              = errors.New("folder suggestion output limit cannot be enforced")
	ErrFolderSuggestionUserInstructions = errors.New("folder suggestion would carry user instructions")
	ErrFolderSuggestionsUnavailable     = errors.New("folder suggestions unavailable")
	ErrFolderSuggestionCall             = errors.New("folder suggestion provider failed")
	ErrFolderSuggestionReply            = errors.New("invalid folder suggestion reply")
)
