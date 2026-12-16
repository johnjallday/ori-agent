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
)

// This is the entire data boundary of the suggestion turn. No paths, tokens,
// workspace records, chat history or file readers cross it. A revision adds
// the current draft (filename to folder name, "" to stay) and the person's
// reply about it; the first ask carries neither.
//
// Folders are the folders a suggestion may name. Beside the files they are the
// folders directly beside them. When the person chose another linked folder,
// Folder is that folder's display name and Folders are its folders only, at
// its top level and one level down, written relative to it ("Music",
// "Music/Demos"), at most 200 (placeFolders): never the Downloads folder's own
// folders, any other link's, sizes, dates or full paths.
//
// Beyond the selection, two lists may cross (suggest-folders-learns), and only
// when they have something in them, so an ask with neither is exactly what it
// was before: Rules, the text of every approved rule of the workspace, and
// Examples, up to 40 earlier decisions of the person in this Downloads link.
// An example names a file the person moved or kept before, so earlier file
// names do reach the lead's model provider; its Folder is one of this ask's
// own Folders (or "" for a file kept in place), never another folder, link
// name or path. Every surface that says what an ask sends names both lists,
// and the Inbox sends exactly the lists its screen showed.
type FolderSuggestionInput struct {
	Files   []FolderSuggestionFile `json:"files"`
	Folder  string                 `json:"chosen_folder,omitempty"`
	Folders []string               `json:"existing_folders"`
	// Inbox only: approved display names, never link IDs or disk paths.
	InboxRoots  []string                  `json:"inbox_roots,omitempty"`
	Current     map[string]string         `json:"current_proposal,omitempty"`
	Instruction string                    `json:"instruction,omitempty"`
	Rules       []string                  `json:"rules,omitempty"`
	Examples    []FolderSuggestionExample `json:"examples,omitempty"`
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
	// Reasons are the lead's one-line reasons, keyed by the folder name it
	// used ("" for the files it leaves in place). Plain text, already short.
	Reasons map[string]string
}

// FolderSuggester asks the named lead of the workspace (the one the proposal
// was bound to when Files asked) for one names-only answer.
type FolderSuggester func(ctx context.Context, workspaceID, lead string, input FolderSuggestionInput) (FolderSuggestionAnswer, error)

func (h *HTTPHandler) SetFolderSuggester(ask FolderSuggester) { h.folderSuggester = ask }

// SetOwnDownloads identifies the person's Downloads for reviewed-file memory.
func (h *HTTPHandler) SetOwnDownloads(check func(string) bool) { h.ownDownloads = check }

func downloadsLink(ref DirectoryReference) bool {
	return strings.EqualFold(ref.Name, "Downloads") || strings.EqualFold(filepath.Base(ref.Path), "Downloads")
}

// Empty choice means stay. An existing folder is proved by its selection;
// a new folder is proved by the parent's selection and a single free name.
type suggestedFolder struct {
	Name      string `json:"name"`
	Selection string `json:"selection,omitempty"`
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
