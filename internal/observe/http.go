package observe

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"time"

	"github.com/johnjallday/ori-agent/internal/vault"
)

type request struct {
	Action  string `json:"action"`
	Index   int    `json:"index"`
	Review  string `json:"review"`
	Text    string `json:"text"`
	HQ      string `json:"hq"`
	Vault   string `json:"vault"`
	Version string `json:"version"`
	Consent string `json:"consent"`
	Web     bool   `json:"web"`
	Python  bool   `json:"python"`
}

type response struct {
	Vault       string                     `json:"vault,omitempty"`
	Consent     string                     `json:"consent,omitempty"`
	Reflections []reflection               `json:"reflections,omitempty"`
	Review      string                     `json:"review,omitempty"`
	Today       string                     `json:"today"`
	Version     string                     `json:"version,omitempty"`
	Code        string                     `json:"code,omitempty"`
	Paired      bool                       `json:"paired"`
	Paused      bool                       `json:"paused"`
	Web         bool                       `json:"web"`
	Python      bool                       `json:"python"`
	Days        map[string]map[string]bool `json:"days,omitempty"`
}

func (s *Service) control(ctx context.Context, q request) (response, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.selected(ctx)
	if err != nil {
		return response{}, err
	}
	if q.Action == "selection" {
		if d.HQ == q.HQ {
			return response{Vault: d.ID}, nil
		}
		return response{}, nil
	}
	if q.Action == "select" {
		// Changing Personal storage invalidates an earlier pairing. Do not
		// silently move activity or consent into the newly selected Vault.
		if d.HQ == q.HQ && d.ID == q.Vault {
			return response{}, nil
		}
		next := destination{HQ: q.HQ, ID: q.Vault}
		if _, err := s.read(ctx, next); err != nil {
			return response{}, err
		}
		s.invalidate()
		return response{}, s.route(ctx, next)
	}
	if d.ID == "" || q.HQ != d.HQ || q.Vault != d.ID {
		return response{}, vault.ErrPermissionDenied
	}
	v, err := s.read(ctx, d)
	if err != nil {
		return response{}, err
	}
	// Daily evidence may advance concurrently with a user's stop request.
	// Controls bind to consent and unlock, reviews also bind to exact evidence.
	if q.Action != "view" && q.Version != s.version(v) {
		switch q.Action {
		case "pause", "disconnect", "cancel", "categories", "clear":
			if q.Consent != s.consent(v) {
				return response{}, vault.ErrAppChanged
			}
		default:
			return response{}, vault.ErrAppChanged
		}
	}
	var out response
	switch q.Action {
	case "view":
	case "review":
		out.Review, err = s.begin(v, q.Index, reflections(s.now(), v.Days))
		if err != nil {
			return response{}, err
		}
	case "cancel-review":
		if q.Review == s.review.id {
			s.review = review{}
		}
	case "confirm":
		return response{}, s.confirm(v, q)
	case "pair":
		if !q.Web && !q.Python {
			return response{}, vault.ErrPermissionDenied
		}
		s.invite = invitation{randomKey(), s.version(v), q.Web, q.Python, s.now().Add(5 * time.Minute)}
		out.Code = s.invite.key
	case "cancel":
		s.invite = invitation{}
	case "clear", "disconnect", "pause", "resume", "categories":
		switch q.Action {
		case "clear":
			v.Days = nil
		case "disconnect":
			d.Generation = ""
			if err := s.route(ctx, d); err != nil {
				return response{}, err
			}
			v.Key, v.summary.Generation = "", ""
		case "pause", "resume":
			v.Paused = q.Action == "pause"
		case "categories":
			v.Web, v.Python = q.Web, q.Python
		}
		if err := s.write(v); err != nil {
			return response{}, err
		}
		s.invalidate()
	default:
		return response{}, vault.ErrPermissionDenied
	}
	out.Version = s.version(v)
	out.Consent = s.consent(v)
	out.Paired = v.Key != ""
	out.Web, out.Python, out.Paused = v.Web, v.Python, v.Paused
	out.Today = s.now().Format(time.DateOnly)
	out.Days = v.Days
	out.Reflections = reflections(s.now(), v.Days)
	return out, nil
}

// Control is mounted only behind the exact local browser origin check.
func (s *Service) Control(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	var q request
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if dec.Decode(&q) != nil || dec.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "{}", http.StatusBadRequest)
		return
	}
	out, err := s.control(r.Context(), q)
	if err != nil {
		status := http.StatusConflict
		if errors.Is(err, vault.ErrVaultLocked) {
			status = http.StatusLocked
		}
		http.Error(w, "{}", status)
		return
	}
	_ = json.NewEncoder(w).Encode(out)
}

func (s *Service) Chrome(w http.ResponseWriter, r *http.Request) {
	bridge{s.open, 12 * time.Second}.ServeHTTP(w, r)
}

// Changes carries invalidations only. Send one on every (re)connection so a
// lock between opening the page and subscribing cannot be missed.
func (s *Service) Changes(w http.ResponseWriter, r *http.Request) {
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if s == nil || err != nil || !net.ParseIP(peer).IsLoopback() || r.Header.Get("Forwarded") != "" || r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("X-Real-IP") != "" || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	for {
		s.mu.Lock()
		changed := s.changed
		s.mu.Unlock()
		if _, err := io.WriteString(w, "data: refresh\n\n"); err != nil {
			return
		}
		if http.NewResponseController(w).Flush() != nil {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-changed:
		}
	}
}
