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
	// Digest binds a confirmation to exactly what this review showed, without
	// holding anything on the server (base-setup-one-press): the model step and
	// the one-press set-up carry it instead of a Token.
	Digest string `json:"digest,omitempty"`
	// Plan is the one-press set-up the card draws: every step the press runs,
	// in order, and the change it makes. Nil for every other review.
	Plan *HomeSetupPlan `json:"plan,omitempty"`
	// Existing marks the drawn card for a folder whose Base already exists: it
	// only invites the review that adds the folder, which writes; Action names
	// that review and nothing is confirmed from it.
	Existing bool `json:"existing,omitempty"`
}

// HomeSetupPlan is one press of Set up Base, as the press will run it.
type HomeSetupPlan struct {
	Workspace string `json:"workspace"`
	Folder    string `json:"folder"`
	// Path is the folder the card names; the press is bound to it.
	Path   string           `json:"path"`
	Steps  []HomeSetupStep  `json:"steps"`
	Kept   []string         `json:"kept"`
	Access string           `json:"access"`
	Now    HomeSetupSide    `json:"now"`
	After  HomeSetupSide    `json:"after"`
	Plugin *HomeSetupPlugin `json:"plugin,omitempty"`
	Model  string           `json:"model,omitempty"`
}

// HomeSetupStep is one thing the press does: plugin, base, lead or songs.
type HomeSetupStep struct {
	Kind   string `json:"kind"`
	Title  string `json:"title"`
	Detail string `json:"detail,omitempty"`
	Chip   string `json:"chip,omitempty"`
}

// HomeSetupSide is one side of the before → after picture.
type HomeSetupSide struct {
	Label  string           `json:"label"`
	Agents []HomeSetupAgent `json:"agents"`
	Folder HomeSetupFolder  `json:"folder"`
}

// HomeSetupAgent is a face on the picture, drawn as the Map draws it.
type HomeSetupAgent struct {
	Name string `json:"name"`
	Role string `json:"role,omitempty"`
	Lead bool   `json:"lead,omitempty"`
	New  bool   `json:"new,omitempty"`
	// AgentRole is the saved role whose ring and emblem the face wears.
	AgentRole  string `json:"agent_role,omitempty"`
	Appearance any    `json:"appearance,omitempty"`
}

// HomeSetupFolder is the folder on one side of the picture.
type HomeSetupFolder struct {
	Name   string `json:"name"`
	Detail string `json:"detail"`
	Songs  bool   `json:"songs,omitempty"`
	// Count and Noun are what the manager's look counted in it.
	Count int    `json:"count,omitempty"`
	Noun  string `json:"noun,omitempty"`
}

// HomeSetupPlugin is the plugin the Base needs, as chips and one section.
type HomeSetupPlugin struct {
	Name             string `json:"name"`
	Version          string `json:"version"`
	Source           string `json:"source,omitempty"`
	Step             string `json:"step"` // install, enable, update or none
	InstalledVersion string `json:"installed_version,omitempty"`
}

// HomeConfirm is one confirmation: the review's token (or, for a review that
// holds nothing on the server, its digest) and, for the step that asks for a
// model, the model picked.
type HomeConfirm struct {
	Token    string
	Digest   string
	Provider string
	Model    string
}

type HomeChoices interface {
	Review(context.Context, string, folderagent.RecordKey) (HomeChoice, error)
	// Draw is the card's own first request, made as it is drawn; it writes
	// nothing.
	Draw(context.Context, string, folderagent.RecordKey) (HomeChoice, error)
	Confirm(context.Context, string, folderagent.RecordKey, HomeConfirm) (HomeChoice, error)
}

func (h *Handler) SetHomeChoices(choices HomeChoices) { h.homeChoices = choices }

// planDigest is a sha256 in lower-case hex, the only shape a drawn plan's
// digest has.
func planDigest(value string) bool {
	if len(value) != 64 {
		return false
	}
	for _, c := range value {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}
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
		fail(w, http.StatusServiceUnavailable, "Base setup is unavailable")
		return
	}
	var req struct {
		Token    string `json:"review_token"`
		Digest   string `json:"plan_digest"`
		Provider string `json:"provider"`
		Model    string `json:"model"`
	}
	if !decode(w, r, &req) {
		return
	}
	var result HomeChoice
	var err error
	switch r.PathValue("decision") {
	case "draw":
		if req.Token != "" || req.Digest != "" || req.Provider != "" || req.Model != "" {
			fail(w, 400, "Review does not accept a confirmation")
			return
		}
		result, err = h.homeChoices.Draw(r.Context(), owner, key(r))
	case "review":
		if req.Token != "" || req.Digest != "" || req.Provider != "" || req.Model != "" {
			fail(w, 400, "Review does not accept a confirmation")
			return
		}
		result, err = h.homeChoices.Review(r.Context(), owner, key(r))
	case "confirm":
		// Exactly one of the two: a held review's token or a drawn plan's digest.
		if (req.Token == "") == (req.Digest == "") || (req.Token != "" && len(req.Token) != 36) || (req.Digest != "" && !planDigest(req.Digest)) {
			fail(w, 400, "Confirm the current review")
			return
		}
		result, err = h.homeChoices.Confirm(r.Context(), owner, key(r), HomeConfirm{Token: req.Token, Digest: req.Digest, Provider: req.Provider, Model: req.Model})
	default:
		fail(w, 404, "Unknown Base setup action")
		return
	}
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, result)
}
