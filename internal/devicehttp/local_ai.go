package devicehttp

import (
	"net/http"
	"sync"

	"github.com/johnjallday/ori-agent/internal/device"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/localai"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/platform"
)

// ollamaApp is the name Ollama's application has.
const ollamaApp = "Ollama"

// localPrograms is what the "Run AI on this computer" choice asks and presses.
type localPrograms struct {
	finder      *localai.Finder
	downloader  *localai.Downloader
	suggestions *localai.Suggestions
	openApp     func(name string) error
	detect      sync.Once
}

// SetLocalPrograms wires the look and the download to the addresses the local
// providers are registered with, and both to one list of suggestions.
func (h *Handler) SetLocalPrograms(factory *llm.Factory, suggestions *localai.Suggestions) {
	finder := localai.NewFinder(factory)
	h.local = &localPrograms{
		finder: finder, downloader: localai.NewDownloader(finder), suggestions: suggestions,
		openApp: platform.OpenApplication,
	}
}

// localModels is the one list the offer, the download and Settings go by.
func (h *Handler) localModels() device.LocalModels {
	if h.local == nil {
		return device.CarriedLocalModels()
	}
	return h.local.suggestions.Current()
}

// LocalAIOffer says what Ori knows before anybody looks: this computer's
// memory, the model Ori suggests for it, and a download that runs.
type LocalAIOffer struct {
	MemoryKnown bool   `json:"memory_known"`
	Memory      string `json:"memory,omitempty"`
	// Suggested is null when the memory is below the line, or not known.
	Suggested *device.LocalModel `json:"suggested"`
	Download  localai.Progress   `json:"download"`
}

func (h *Handler) localReady(w http.ResponseWriter, r *http.Request, method string) bool {
	w.Header().Set("Cache-Control", "no-store")
	if !orihttp.RequireMethod(w, r, method) {
		return false
	}
	if h.local == nil {
		orihttp.ServiceUnavailable(w, "Local AI is not available.")
		return false
	}
	return true
}

func (h *Handler) localOffer() LocalAIOffer {
	info := h.onboardingManager.GetDeviceInfo()
	if info.TotalRAMBytes <= 0 {
		// Never read, or kept by an Ori that did not read the memory yet. A
		// computer that does not tell is asked once.
		h.local.detect.Do(func() {
			if err := h.onboardingManager.RedetectDevice(); err != nil {
				// What was read holds; only keeping it failed.
				logger.Warn("Could not keep what was read of this computer", logger.Fields{"error": err.Error()})
			}
		})
		info = h.onboardingManager.GetDeviceInfo()
	}
	offer := LocalAIOffer{MemoryKnown: info.TotalRAMBytes > 0, Download: h.local.downloader.Progress()}
	if offer.MemoryKnown {
		offer.Memory = device.FormatMemory(info.TotalRAMBytes)
		if model, ok := h.localModels().For(info.TotalRAMBytes); ok {
			offer.Suggested = &model
		}
	}
	return offer
}

// GetLocalAI answers what is known without a look at any program.
// GET /api/device/local-ai
func (h *Handler) GetLocalAI(w http.ResponseWriter, r *http.Request) {
	if h.localReady(w, r, http.MethodGet) {
		orihttp.WriteJSON(w, h.localOffer())
	}
}

// OpenLocalAI is for a person who just opened the local choice, and for nothing
// else: it is the one request that can have Ori fetch newer suggestions, once a
// day at most. It answers as GetLocalAI does, whether or not that worked.
// POST /api/device/local-ai/opened
func (h *Handler) OpenLocalAI(w http.ResponseWriter, r *http.Request) {
	if h.localReady(w, r, http.MethodPost) {
		h.local.suggestions.Refresh(r.Context())
		orihttp.WriteJSON(w, h.localOffer())
	}
}

// LookForLocalPrograms looks for Ollama, LM Studio and MLX-LM now. It reads
// their own addresses and whether their apps are here, and starts nothing.
// GET /api/device/local-ai/programs
func (h *Handler) LookForLocalPrograms(w http.ResponseWriter, r *http.Request) {
	if h.localReady(w, r, http.MethodGet) {
		orihttp.WriteJSON(w, map[string]any{"programs": h.local.finder.Look(r.Context())})
	}
}

// OpenOllama opens Ollama's app on the person's press. opened is false when
// this Ori may not open desktop apps: one started from a sandboxed server
// would inherit its made-up home and keep a second store of models there.
// POST /api/device/local-ai/open-ollama
func (h *Handler) OpenOllama(w http.ResponseWriter, r *http.Request) {
	if !h.localReady(w, r, http.MethodPost) {
		return
	}
	if err := h.local.openApp(ollamaApp); err != nil {
		logger.Warn("Could not open Ollama", logger.Fields{"error": err.Error()})
		orihttp.Conflict(w, "Ori could not open Ollama.")
		return
	}
	orihttp.WriteJSON(w, map[string]bool{"opened": !platform.DesktopOpenDisabled()})
}

// ModelDownload has Ollama download the model Ori suggests for this computer.
// GET says where it stands, POST starts it or goes on with it, DELETE stops
// it. Ori chooses the model. POST says in ?shown= which one the page named, and
// is refused when that is not the one Ori would download: a suggestion that
// changed since must not start under another name. A body is not read.
// /api/device/local-ai/download
func (h *Handler) ModelDownload(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	switch r.Method {
	case http.MethodGet, http.MethodPost, http.MethodDelete:
	default:
		orihttp.MethodNotAllowed(w)
		return
	}
	if !h.localReady(w, r, r.Method) {
		return
	}
	switch r.Method {
	case http.MethodPost:
		suggested := ""
		if offer := h.localOffer(); offer.Suggested != nil {
			suggested = offer.Suggested.Name
		}
		now, ok := h.local.downloader.Start(r.URL.Query().Get("shown"), suggested)
		if !ok {
			orihttp.Conflict(w, "Ori would not download that model now.")
			return
		}
		orihttp.WriteJSON(w, now)
	case http.MethodDelete:
		orihttp.WriteJSON(w, h.local.downloader.Stop())
	default:
		orihttp.WriteJSON(w, h.local.downloader.Progress())
	}
}
