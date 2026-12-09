package workspacedashboard

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// Screens name the screens of Ori's own that a plugin dashboard page may ask
// Ori to show. A page changes nothing through one. It names a project it
// already lists; Ori checks, here on the server, that the project is in this
// Home's list; and the browser host then opens Ori's own screen for it, where
// Ori's own buttons and reviews do any work. The page is told only that the
// project was found.
//
// Like a data group, a screen is declared in the manifest, shown in the
// install prompt in the plain words of this table and granted as exactly its
// one operation, so what the user agreed to and what is enforced cannot drift.
// A user dashboard declares none and gets none.
const ScreenHomeProject = "home.project"

// OpHomeProjectShow is the home.project screen's one operation.
const OpHomeProjectShow = "home.project.show"

// CodeProjectNotFound is the fixed refusal for a project that is not in the
// Home's list: an id the page made up, one from another Home, or a project
// forgotten since the page read its list.
const CodeProjectNotFound = "project_not_found"

// ScreenHomeProjectList is Ori's own list of a Home's projects, opened at the
// list rather than at one project: where the owner tags, groups and sets up
// many at once. A page that may ask for it is the Home's way into that list,
// so the workspace page does not also draw Ori's own button for it.
const ScreenHomeProjectList = "home.project_list"

// OpHomeProjectListShow is the home.project_list screen's one operation.
const OpHomeProjectListShow = "home.project_list.show"

// CodeListNotStarted is the fixed refusal for a Home that has no project list
// yet: there is no list of Ori's to show.
const CodeListNotStarted = "list_not_started"

// ScreenHomeFill is Ori's own question about filling in a Base's projects, or
// what filling them in needs (page-asks-to-learn). Its id is the home.fill
// group's: one host feature covers the read and the screen. Ori draws every
// word of it and owns every button that grants or reads; the page only asks,
// and is told only that Ori showed it.
const ScreenHomeFill = "home.fill"

// OpHomeFillShow is the home.fill screen's one operation.
const OpHomeFillShow = "home.fill.show"

// CodeNothingToFill is the fixed refusal for a Base with nothing to ask about
// filling in: the home.fill read answers none (no list, details off,
// read-only, nothing fills it, or nothing waits).
const CodeNothingToFill = "nothing_to_fill"

// Screen is one screen of Ori's own a page may ask for.
type Screen struct {
	ID string
	// Label and Detail are the install prompt's plain words: which screen it is
	// and when Ori shows it.
	Label  string
	Detail string
	// Operation is the one operation the screen grants.
	Operation string
	// HomeOnly screens exist only on a Home; anywhere else the ask is refused
	// with not_a_home.
	HomeOnly bool
}

var screens = []Screen{
	{ID: ScreenHomeProject, Label: "A project", Detail: "on a Base: Ori's own screen for the project you pick on the page", Operation: OpHomeProjectShow, HomeOnly: true},
	{ID: ScreenHomeProjectList, Label: "The project list", Detail: "on a Base: Ori's own list of its projects, when you ask for it on the page. On this plugin's own Base, the page's tab takes the place of Ori's own button for that list", Operation: OpHomeProjectListShow, HomeOnly: true},
	{ID: ScreenHomeFill, Label: "Filling in", Detail: "on a Base: Ori's own question about filling in its projects, or what filling them in needs, when you ask for it on the page", Operation: OpHomeFillShow, HomeOnly: true},
}

// Screens returns every screen a plugin dashboard may declare, in the order
// the install prompt lists them.
func Screens() []Screen {
	return slices.Clone(screens)
}

// LookupScreen returns one screen by id.
func LookupScreen(id string) (Screen, bool) {
	for _, screen := range screens {
		if screen.ID == id {
			return screen, true
		}
	}
	return Screen{}, false
}

// ScreenForOperation names the screen an operation belongs to, so the broker
// can tell "undeclared screen" from "no such operation".
func ScreenForOperation(operationID string) (string, bool) {
	for _, screen := range screens {
		if screen.Operation == operationID {
			return screen.ID, true
		}
	}
	return "", false
}

// OperationsForScreens returns the operation ids and their trusted policies
// for a set of declared screens, in declaration order. Unknown ids are
// skipped; the manifest validator has already refused them.
func OperationsForScreens(ids []string) ([]string, map[string]workspacesurface.Operation) {
	all := screenOperations()
	operationIDs := []string{}
	policies := map[string]workspacesurface.Operation{}
	for _, id := range ids {
		screen, ok := LookupScreen(id)
		if !ok {
			continue
		}
		if _, seen := policies[screen.Operation]; seen {
			continue
		}
		operationIDs = append(operationIDs, screen.Operation)
		policies[screen.Operation] = all[screen.Operation]
	}
	return operationIDs, policies
}

// maxProjectIDBytes is the longest project id Ori issues. maxProjectIDText is
// the same number as the input schema writes it.
const (
	maxProjectIDBytes = 160
	maxProjectIDText  = "160"
)

// nothing is the closed, empty object: an ask that takes no input, or an
// answer that says only that Ori's screen was asked for.
const nothing = `{"type":"object","properties":{},"additionalProperties":false}`

// screenOperations declares the screen asks. Each is read-only on the server:
// it looks one project up and answers its id, or checks the Home has a list
// and answers nothing. The input is closed, so no workspace or Home id can be
// supplied; the Home is the one the page is open on.
func screenOperations() map[string]workspacesurface.Operation {
	return map[string]workspacesurface.Operation{
		OpHomeProjectShow: readOnly(OpHomeProjectShow,
			json.RawMessage(`{"type":"object","properties":{`+
				`"id":{"type":"string","minLength":1,"maxLength":`+maxProjectIDText+`}`+
				`},"required":["id"],"additionalProperties":false}`),
			json.RawMessage(`{"type":"object","properties":{`+
				`"id":`+text+
				`},"required":["id"],"additionalProperties":false}`)),
		OpHomeProjectListShow: readOnly(OpHomeProjectListShow,
			json.RawMessage(nothing), json.RawMessage(nothing)),
		OpHomeFillShow: readOnly(OpHomeFillShow, json.RawMessage(nothing), json.RawMessage(nothing)),
	}
}

// homeFillShow is nil when this Base has something to ask or say about filling
// in its projects (the home.fill read answers anything but none), or the fixed
// nothing_to_fill refusal. It reads what that read reads and changes nothing:
// showing Ori's question is the browser host's part, and only after this
// answer. The page is never told what the person answers there.
func (r *Runtime) homeFillShow(ctx context.Context, workspaceID string) error {
	answer, err := r.homeFill(ctx, workspaceID)
	if err != nil {
		return err
	}
	if answer.State == FillStateNone {
		return &workspacesurface.OperationRefusal{
			Code: CodeNothingToFill, Message: "There is nothing to fill in on this Base now.",
		}
	}
	return nil
}

// validProjectID reports an id of the shape Ori issues for a project: a letter
// or digit, then letters, digits, "-" or "_", at most 160 bytes. Anything else
// was never an id of Ori's, so it is not looked up.
func validProjectID(id string) bool {
	if id == "" || len(id) > maxProjectIDBytes {
		return false
	}
	for index := 0; index < len(id); index++ {
		c := id[index]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		case (c == '-' || c == '_') && index > 0:
		default:
			return false
		}
	}
	return true
}

type projectShowResponse struct {
	ID string `json:"id"`
}

// homeProjectShow answers the id of a project the Home's own list holds, or
// the fixed project_not_found refusal. It reads nothing else and changes
// nothing: showing the screen is the browser host's part, and only after this
// answer.
func (r *Runtime) homeProjectShow(ctx context.Context, workspaceID string, input listInput) (projectShowResponse, error) {
	home, err := r.homeWorkspace(workspaceID)
	if err != nil {
		return projectShowResponse{}, err
	}
	notFound := &workspacesurface.OperationRefusal{
		Code: CodeProjectNotFound, Message: "That project is not in this Base's list.",
	}
	id := strings.TrimSpace(input.ID)
	if r.home == nil || !validProjectID(id) {
		return projectShowResponse{}, notFound
	}
	found, err := r.home.HasProject(ctx, home, id)
	if err != nil {
		return projectShowResponse{}, fmt.Errorf("workspace dashboard could not look up the Base's project: %w", err)
	}
	if !found {
		return projectShowResponse{}, notFound
	}
	return projectShowResponse{ID: id}, nil
}

// homeProjectListShow is nil when this Home has a project list of Ori's to
// show, or the fixed list_not_started refusal. It reads one row at most and
// changes nothing: showing the list is the browser host's part, and only
// after this answer.
func (r *Runtime) homeProjectListShow(ctx context.Context, workspaceID string) error {
	home, err := r.homeWorkspace(workspaceID)
	if err != nil {
		return err
	}
	notStarted := &workspacesurface.OperationRefusal{
		Code: CodeListNotStarted, Message: "This Base has no project list yet.",
	}
	if r.home == nil {
		return notStarted
	}
	page, err := r.home.Projects(ctx, home, HomePage{Limit: 1})
	if err != nil {
		return fmt.Errorf("workspace dashboard could not look up the Base's project list: %w", err)
	}
	if !page.Initialized {
		return notStarted
	}
	return nil
}
