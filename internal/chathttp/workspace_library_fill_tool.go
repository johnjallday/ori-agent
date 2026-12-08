package chathttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/toolapi"
)

// The Home Manager's one fill tool (docs/architecture/home-sheet.md): ask the
// Home's app assistant to fill in details. It returns at once, with the request's
// ID and state and how many rows it is for. Like the reading tools it exists for
// the owner's Home chat and the Manager's turn after a scan only, and authority
// and the owner's consent are checked again at every call.

// HomeFiller is the part of the library's fill runner the tool uses.
type HomeFiller interface {
	Offered(scope projectlibrary.Scope) bool
	Request(ctx context.Context, scope projectlibrary.Scope, ask projectlibrary.FillAsk) (projectlibrary.FillRequest, error)
}

// SetHomeFiller supplies the Home's fill runner, looked up when it is used.
func (h *Handler) SetHomeFiller(filler func() HomeFiller) {
	if h != nil {
		h.homeFiller = filler
	}
}

// SetHomeFiller is the same for this provider.
func (p *WorkspaceToolProvider) SetHomeFiller(filler func() HomeFiller) { p.homeFiller = filler }

func (p *WorkspaceToolProvider) fillRunner() HomeFiller {
	if p == nil || p.homeFiller == nil {
		return nil
	}
	return p.homeFiller()
}

// libraryFillEnabled says whether this provider may offer it: where the reading
// tools are, and only in a Home whose sheet something installed could fill.
func (p *WorkspaceToolProvider) libraryFillEnabled() bool {
	filler := p.fillRunner()
	if filler == nil || !p.libraryReadingEnabled() {
		return false
	}
	scope, err := p.libraryStore().SheetScope(p.managerAuthority())
	return err == nil && filler.Offered(scope)
}

func (p *WorkspaceToolProvider) libraryFillSheetTool() toolapi.Tool {
	return &nativeUtilityTool{
		definition: toolapi.ToolDefinition{Name: "home_library_fill_sheet",
			Description: "Ask this Base's app assistant to fill in details that are not filled in yet. With no columns and no rows, everything that needs it; otherwise only the given column IDs, or only the given entry IDs from this Base's library tools. It runs in the background and returns at once with the request's ID, state and row count: never a row, a path or a value. One fill runs at a time, and asking while one runs returns that one. The owner's consent decides what may be read; this tool never grants or widens it. Restricted to this exact locally bound Base Manager.",
			Parameters: map[string]any{"type": "object", "properties": map[string]any{
				"columns":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Optional column IDs of this Base's sheet."},
				"rows":        map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Optional entry IDs, at most 100."},
				"request_key": map[string]any{"type": "string", "description": "Stable unique idempotency key for this request, up to 100 bytes."},
			}, "required": []string{"request_key"}, "additionalProperties": false}},
		call: func(ctx context.Context, raw string) (string, error) {
			var input struct {
				Columns    []string `json:"columns"`
				Rows       []string `json:"rows"`
				RequestKey string   `json:"request_key"`
			}
			if err := decodeLibraryToolArgsWithin(raw, &input, 16<<10); err != nil {
				return "", err
			}
			if input.RequestKey == "" || len(input.RequestKey) > 100 {
				return "", fmt.Errorf("request_key is required, up to 100 bytes")
			}
			authority := p.managerAuthority()
			scope, err := p.libraryStore().SheetScope(authority)
			filler := p.fillRunner()
			if err != nil || filler == nil {
				return "", fmt.Errorf("nothing can be filled in here: %w", projectlibrary.ErrUnavailable)
			}
			key := "manager:" + input.RequestKey
			if authority.Run.ScanID != "" {
				key = "manager-run:" + authority.Run.ScanID // One request a turn, whatever it is called.
			}
			request, err := filler.Request(ctx, scope, projectlibrary.FillAsk{StartedBy: projectlibrary.FillByManager,
				StarterName: authority.AgentName, RequestKey: key, Columns: input.Columns, Rows: input.Rows})
			switch {
			case errors.Is(err, projectlibrary.ErrFillRefused):
				return "", err
			case errors.Is(err, projectlibrary.ErrConflict):
				return "", fmt.Errorf("request_key was already used for something else")
			case err != nil:
				return "", fmt.Errorf("the request was not made: %w", err)
			}
			encoded, err := json.Marshal(map[string]any{"fill_id": request.ID, "state": request.State, "reason": request.Reason, "rows": request.Rows})
			if err != nil {
				return "", fmt.Errorf("the request's result could not be given")
			}
			return string(encoded), nil
		},
	}
}
