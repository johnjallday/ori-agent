package workspacedashboard

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// How the filling in of a Base's projects stands (docs/plugin-dashboards.md,
// "Filling in a Base's projects"): the one read the home.fill group grants.
// It is a state, counts and a fixed code. No name, path, value, time, agent or
// plugin name and nothing the owner typed is gathered for it, so none can be
// sent. The server answers it from the same standing that words Team and
// settings' line; this package only bounds and checks what it is given.

// The states. none is every quiet Base alike: no list yet, details switched
// off, read-only, nothing installed fills it in, or nothing is waiting.
const (
	FillStateNone       = "none"
	FillStateOffer      = "offer"
	FillStateWaiting    = "waiting"
	FillStateRunning    = "running"
	FillStateNeedsOwner = "needs_owner"
)

// fillStates and fillReasons are the only codes the read sends. The output
// schema lists them too, so the broker refuses anything else.
var (
	fillStates  = []string{FillStateNone, FillStateOffer, FillStateWaiting, FillStateRunning, FillStateNeedsOwner}
	fillReasons = []string{"no_model", "no_assistant", "assistant_missing", "plugin_update", "package_update"}
)

// FillReasons are the needs-owner codes the read may send, in a fixed order.
func FillReasons() []string { return slices.Clone(fillReasons) }

// HomeFill is what the server reads for the home.fill group.
type HomeFill struct {
	State string
	// Rows is how many projects a fill would fill in now, or the running
	// fill's count.
	Rows int
	// Reason is a needs-owner code, with FillStateNeedsOwner only.
	Reason string
	Last   *HomeFillLast
}

// HomeFillLast is what the newest fill that ran came to. Rows is Filled +
// Empty + Unread.
type HomeFillLast struct {
	Rows, Filled, Empty, Unread int
}

type homeFillLastEntry struct {
	Rows   int `json:"rows"`
	Filled int `json:"filled"`
	Empty  int `json:"empty"`
	Unread int `json:"unread"`
}

type homeFillResponse struct {
	State  string             `json:"state"`
	Rows   int                `json:"rows,omitempty"`
	Reason string             `json:"reason,omitempty"`
	Last   *homeFillLastEntry `json:"last,omitempty"`
}

// quoted lists codes as a JSON array.
func quoted(codes []string) string {
	encoded, _ := json.Marshal(codes)
	return string(encoded)
}

// homeFillOutputSchema closes the answer to the five states, the five reasons
// and four counts. A count is never negative.
func homeFillOutputSchema() json.RawMessage {
	count := `{"type":"integer","minimum":0}`
	return json.RawMessage(`{"type":"object","properties":{` +
		`"state":{"type":"string","maxLength":16,"enum":` + quoted(fillStates) + `},` +
		`"rows":` + count + `,` +
		`"reason":{"type":"string","maxLength":32,"enum":` + quoted(fillReasons) + `},` +
		`"last":{"type":"object","properties":{` +
		`"rows":` + count + `,"filled":` + count + `,"empty":` + count + `,"unread":` + count +
		`},"required":["rows","filled","empty","unread"],"additionalProperties":false}` +
		`},"required":["state"],"additionalProperties":false}`)
}

// homeFill answers the home.fill.status read. Off a Base it is refused with
// not_a_home; without a reader, and for whatever the reader says that is not
// one of the fixed states, it is the quiet state.
func (r *Runtime) homeFill(ctx context.Context, workspaceID string) (homeFillResponse, error) {
	home, err := r.homeWorkspace(workspaceID)
	if err != nil {
		return homeFillResponse{}, err
	}
	if r.home == nil {
		return homeFillResponse{State: FillStateNone}, nil
	}
	fill, err := r.home.Fill(ctx, home)
	if err != nil {
		return homeFillResponse{}, fmt.Errorf("workspace dashboard could not read how the Base's filling stands: %w", err)
	}
	return homeFillAnswer(fill), nil
}

// homeFillAnswer keeps only what the contract allows: a known state, a count
// that is not negative, a reason only with needs_owner and only a known one,
// and a last fill whose counts add up.
func homeFillAnswer(fill HomeFill) homeFillResponse {
	state := strings.TrimSpace(fill.State)
	if !slices.Contains(fillStates, state) {
		return homeFillResponse{State: FillStateNone}
	}
	out := homeFillResponse{State: state}
	if state != FillStateNone {
		out.Rows = max(fill.Rows, 0)
	}
	if state == FillStateNeedsOwner && slices.Contains(fillReasons, fill.Reason) {
		out.Reason = fill.Reason
	}
	if last := fill.Last; last != nil && state != FillStateRunning && last.Rows > 0 {
		filled, empty, unread := max(last.Filled, 0), max(last.Empty, 0), max(last.Unread, 0)
		if filled+empty+unread == last.Rows {
			out.Last = &homeFillLastEntry{Rows: last.Rows, Filled: filled, Empty: empty, Unread: unread}
		}
	}
	return out
}

// homeFillOperation declares the read. It takes nothing: the Base is the one
// the page is open on.
func homeFillOperation() workspacesurface.Operation {
	return readOnly(OpHomeFillStatus, json.RawMessage(nothing), homeFillOutputSchema())
}
