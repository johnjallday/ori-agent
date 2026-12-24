package settingshttp

import (
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plantools"
)

// codePlanToolGone marks a Default model save refused because the tool it
// names is not on this computer any more.
const codePlanToolGone = "plan_tool_gone"

// PlanToolsHandler connects an AI on a plan the person already pays for.
//
// GET looks now for Codex and Claude Code, and only reads. POST {provider}
// looks for that one again and registers it, as start does when it finds one.
// Neither saves anything: the Default model is saved by the hire, or by Save.
// Both answer with states only, never a sign-in, an account or a path.
func (h *Handler) PlanToolsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	switch r.Method {
	case http.MethodGet:
		orihttp.WriteJSON(w, map[string]any{"tools": h.planTools.Look(r.Context())})
	case http.MethodPost:
		var req struct {
			Provider string `json:"provider"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}
		provider := strings.ToLower(strings.TrimSpace(req.Provider))
		if provider != plantools.Codex && provider != plantools.ClaudeCode {
			orihttp.BadRequest(w, "provider must be codex or claude_code")
			return
		}
		tool := h.planTools.Look(r.Context(), provider)[0]
		connected := false
		if tool.State == plantools.Found {
			if err := plantools.Register(h.llmFactory, provider); err != nil {
				// It went between the look and here.
				tool.State = plantools.NotInstalled
			} else {
				connected = true
				settingsLog.Info("Plan tool connected", logger.Fields{"provider": provider})
			}
		}
		orihttp.WriteJSON(w, map[string]any{
			"provider": provider, "state": tool.State, "connected": connected,
		})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func respondPlanToolGone(w http.ResponseWriter, message string) {
	_ = orihttp.RespondJSON(w, http.StatusBadRequest, map[string]any{
		"success": false, "code": codePlanToolGone, "error": message,
	})
}
