package folderagenthttp

import (
	"context"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/connectionshttp"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// HomeReviewSection groups human-readable consequences without encoding markup in API copy.
type HomeReviewSection struct {
	Heading string             `json:"heading"`
	Lines   []string           `json:"lines,omitempty"`
	People  []HomeReviewPerson `json:"people,omitempty"`
}

type HomeReviewPerson struct {
	Name   string `json:"name"`
	Change string `json:"change"`
	Lead   bool   `json:"lead,omitempty"`
}

type HomeChoice struct {
	Sections         []HomeReviewSection `json:"sections,omitempty"`
	Details          []string            `json:"details,omitempty"`
	Source           string              `json:"source,omitempty"`
	Version          string              `json:"version,omitempty"`
	Next             string              `json:"next,omitempty"`
	PluginDisclosure any                 `json:"plugin_disclosure,omitempty"`
	FolderOffer      string              `json:"folder_offer,omitempty"`
	Title            string              `json:"title"`
	Lines            []string            `json:"lines"`
	Action           string              `json:"action,omitempty"`
	Token            string              `json:"token,omitempty"`
	Route            string              `json:"route,omitempty"`
	Notice           string              `json:"notice,omitempty"`
	// Models is the choice a set-up step asks for when Ori has no default
	// model (hire-asks-for-model): Action confirms the one picked, which
	// becomes the default. Settings links where a model is added when there
	// is nothing to pick here.
	Models   []folderagent.HireModel `json:"models,omitempty"`
	Settings string                  `json:"settings,omitempty"`
}

// HomeConfirm is one confirmation: the review's token and, for the step that
// asks for a model, the model picked.
type HomeConfirm struct {
	Token    string
	Provider string
	Model    string
}

type HomeChoices interface {
	Review(context.Context, string, folderagent.RecordKey) (HomeChoice, error)
	Confirm(context.Context, string, folderagent.RecordKey, HomeConfirm) (HomeChoice, error)
}

func (h *Handler) SetHomeChoices(choices HomeChoices) { h.homeChoices = choices }
func (h *Handler) HomeChoice(w http.ResponseWriter, r *http.Request) {
	if connectionshttp.NewOriginGuard().Check(r) != nil {
		fail(w, http.StatusForbidden, "Local access required")
		return
	}
	owner, ok := h.user(w, r)
	if !ok {
		return
	}
	if h.homeChoices == nil {
		fail(w, http.StatusServiceUnavailable, "Home setup is unavailable")
		return
	}
	var req struct {
		Token    string `json:"review_token"`
		Provider string `json:"provider"`
		Model    string `json:"model"`
	}
	if !decode(w, r, &req) {
		return
	}
	var result HomeChoice
	var err error
	switch r.PathValue("decision") {
	case "review":
		if req.Token != "" || req.Provider != "" || req.Model != "" {
			fail(w, 400, "Review does not accept a confirmation")
			return
		}
		result, err = h.homeChoices.Review(r.Context(), owner, key(r))
	case "confirm":
		if len(req.Token) != 36 {
			fail(w, 400, "Confirm the current review")
			return
		}
		result, err = h.homeChoices.Confirm(r.Context(), owner, key(r), HomeConfirm{Token: req.Token, Provider: req.Provider, Model: req.Model})
	default:
		fail(w, 404, "Unknown Home setup action")
		return
	}
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, result)
}
