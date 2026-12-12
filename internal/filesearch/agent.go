package filesearch

import (
	"context"
	"crypto/rand"
	"slices"
	"strings"
	"time"
)

// AgentTarget is a routing hint, never a grant. The host resolves the active
// hire or a unique live workspace manager, and their model, on every step.
type AgentTarget struct {
	Kind      string `json:"kind"`
	Workspace string `json:"workspace,omitempty"`
	Agent     string `json:"agent,omitempty"`
	Session   string `json:"session,omitempty"`
}

type Recipient struct {
	Workspace, Instance, Name, Provider, Model string
}

// Only the reviewed JSON projection can enter the isolated model call. An
// answer selects an evidence row, not free-form instructions or a file action.
type SelectEvidence func(context.Context, string) (int, error)
type ResolveRecipient func(context.Context, string, AgentTarget) (Recipient, SelectEvidence, error)

type AgentScope struct {
	Name     string   `json:"name"`
	Provider string   `json:"provider,omitempty"`
	Model    string   `json:"model,omitempty"`
	Sources  []Source `json:"sources"`
}

type AgentRequest struct {
	Target  AgentTarget `json:"target"`
	Source  string      `json:"source"`
	Term    string      `json:"term"`
	History bool        `json:"history"`
	Filters
}

// AgentEvidence is an explicit allowlist. No absolute or relative paths,
// workspace IDs, opaque action IDs, query text, content or tool definitions.
type AgentEvidence struct {
	Name       string     `json:"name"`
	Folder     string     `json:"folder"`
	Status     string     `json:"status"`
	Modified   *time.Time `json:"modified,omitempty"`
	FirstSeen  *time.Time `json:"first_seen,omitempty"`
	Downloaded *time.Time `json:"downloaded,omitempty"`
	Filed      *time.Time `json:"filed,omitempty"`
	Undone     *time.Time `json:"undone,omitempty"`
}

type AgentPreview struct {
	Token    string          `json:"token,omitempty"`
	Provider string          `json:"provider,omitempty"`
	Model    string          `json:"model,omitempty"`
	Items    []AgentEvidence `json:"items"`
	// Local explanations are shown separately and never sent to the model.
	Local   []string `json:"local"`
	More    bool     `json:"more"`
	Partial bool     `json:"partial"`
}

type pendingShare struct {
	token      string
	request    AgentRequest
	recipient  Recipient
	generation int
	link       string
	payload    string
	proof      string
	expires    time.Time
}

func (s *Service) recipient(ctx context.Context, owner string, t AgentTarget) (Recipient, SelectEvidence, error) {
	if s.ResolveAgent == nil || owner == "" || (t.Kind != "hq" && t.Kind != "manager") || (t.Kind == "manager" && t.Workspace == "") || len(t.Workspace) > 256 || len(t.Agent) > 256 || len(t.Session) > 128 {
		return Recipient{}, nil, ErrRequest
	}
	r, ask, err := s.ResolveAgent(ctx, owner, t)
	if err != nil || r.Workspace == "" || r.Instance == "" || r.Name == "" || (t.Workspace != "" && t.Workspace != r.Workspace) {
		return Recipient{}, nil, ErrMissing
	}
	return r, ask, nil
}

func permittedSource(t AgentTarget, r Recipient, v Source) bool {
	return v.State != "unavailable" && (t.Kind == "hq" || (v.Workspace != nil && v.Workspace.ID == r.Workspace && v.Workspace.Connected))
}

// AgentFolders is for the local owner's folder chooser. No provider or agent
// gets the list, and an unlinked personal folder never enters manager scope.
func (s *Service) AgentFolders(ctx context.Context, owner string, target AgentTarget) (AgentScope, error) {
	r, _, err := s.recipient(ctx, owner, target)
	if err != nil {
		return AgentScope{}, err
	}
	ss, err := s.Sources(ctx, owner)
	if err != nil {
		return AgentScope{}, err
	}
	ss = slices.DeleteFunc(ss, func(v Source) bool { return !permittedSource(target, r, v) })
	return AgentScope{Name: r.Name, Provider: r.Provider, Model: r.Model, Sources: ss}, nil
}

const maxEvidence = 3

func (s *Service) evidence(ctx context.Context, owner string, in AgentRequest, r Recipient) (AgentPreview, string, error) {
	out := AgentPreview{Provider: r.Provider, Model: r.Model, Items: []AgentEvidence{}, Local: []string{}}
	if in.Source == "" || len(in.Source) > 64 || strings.TrimSpace(in.Term) == "" || !goodName(in.Term) {
		return out, "", ErrRequest
	}
	q := Request{Filters: in.Filters, Term: in.Term, Location: in.Source, Limit: maxEvidence}
	if in.Target.Kind == "manager" {
		q.Workspaces = map[string]bool{r.Workspace: true}
	}
	if in.History {
		if in.Type != "" || in.From != nil || in.Before != nil || in.Date != "" {
			return out, "", ErrRequest
		}
		ss, err := s.Sources(ctx, owner)
		if err != nil {
			return out, "", err
		}
		i := slices.IndexFunc(ss, func(v Source) bool { return v.ID == in.Source && permittedSource(in.Target, r, v) })
		if i < 0 {
			return out, "", ErrMissing
		}
		events, err := s.History(ctx, owner, in.Source, in.Term)
		if err != nil {
			return out, "", err
		}
		out.More = len(events) > maxEvidence
		for _, event := range events[:min(maxEvidence, len(events))] {
			out.Items = append(out.Items, AgentEvidence{Name: event.Name, Folder: ss[i].Label, Status: "Filing history only", Filed: &event.When, Undone: event.Undone})
			out.Local = append(out.Local, event.Outcome)
		}
		return out, jsonText(out.Local), nil
	}
	page, err := s.Search(ctx, owner, q)
	if err != nil {
		return out, "", err
	}
	i := slices.IndexFunc(page.Sources, func(v Source) bool { return v.ID == in.Source && permittedSource(in.Target, r, v) })
	if i < 0 {
		return out, "", ErrMissing
	}
	v := page.Sources[i]
	out.Partial = v.State != "ready"
	out.More = page.Next != ""
	proof := []string{}
	for _, h := range page.Hits {
		status := "verified location"
		if h.LastKnown {
			status = "last known only"
		}
		if v.State == "offline" {
			status = "drive offline; last known only"
		}
		out.Items = append(out.Items, AgentEvidence{Name: h.Name, Folder: v.Label, Status: status, Modified: &h.Modified, FirstSeen: h.FirstSeen, Downloaded: h.Downloaded})
		local := strings.Join([]string{v.Label, h.Parent}, " / ")
		if h.Parent == "" {
			local = v.Label
		}
		if h.Previous != "" {
			local += " · Previously " + h.Previous
		}
		out.Local = append(out.Local, local)
		proof = append(proof, h.proof)
	}
	return out, jsonText(proof), nil
}

// ReviewAgentSearch is a one-request local preview, not provider consent. No
// agent can search arbitrary folders in a later conversation. A new preview
// replaces the last one for the owner and expires even without a browser.
func (s *Service) ReviewAgentSearch(ctx context.Context, owner string, in AgentRequest) (AgentPreview, error) {
	r, ask, err := s.recipient(ctx, owner, in.Target)
	if err != nil {
		return AgentPreview{}, err
	}
	out, proof, err := s.evidence(ctx, owner, in, r)
	if err != nil {
		return AgentPreview{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.shares, owner)
	v, err := s.shareSourceLocked(ctx, owner, in, r)
	if err != nil {
		return AgentPreview{}, err
	}
	if ask != nil && r.Provider != "" && r.Model != "" && len(out.Items) > 0 {
		out.Token = rand.Text()
		token := out.Token
		time.AfterFunc(2*time.Minute, func() { s.DeclineAgentSearch(owner, token) })
		s.shares[owner] = pendingShare{token: out.Token, request: in, recipient: r, generation: v.Generation, link: jsonText(v.Workspace), payload: jsonText(out.Items), proof: proof, expires: time.Now().Add(2 * time.Minute)}
	}
	return out, nil
}

func (s *Service) shareSourceLocked(ctx context.Context, owner string, in AgentRequest, r Recipient) (Source, error) {
	ss, err := s.visibleSourcesLocked(ctx, owner)
	if err == nil {
		for _, v := range ss {
			if v.ID == in.Source && permittedSource(in.Target, r, v) {
				return v, nil
			}
		}
	}
	return Source{}, ErrMissing
}

func (s *Service) DeclineAgentSearch(owner, token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.shares[owner].token == token {
		delete(s.shares, owner)
	}
}

func (s *Service) ShareAgentSearch(ctx context.Context, owner, token string) (int, error) {
	s.mu.Lock()
	p, ok := s.shares[owner]
	s.mu.Unlock()
	if !ok || token == "" || token != p.token || time.Now().After(p.expires) {
		return 0, ErrChoice
	}
	r, ask, err := s.recipient(ctx, owner, p.request.Target)
	if err != nil || r != p.recipient || ask == nil {
		return 0, ErrChoice
	}
	out, proof, err := s.evidence(ctx, owner, p.request, r)
	if err != nil || proof != p.proof || jsonText(out.Items) != p.payload {
		return 0, ErrChoice
	}
	// Atomically consume the one-use authorization against removal, decline,
	// replacement and replay. No network call holds the index lock.
	s.mu.Lock()
	v, err := s.shareSourceLocked(ctx, owner, p.request, r)
	if err != nil || s.shares[owner].token != token || v.Generation != p.generation || jsonText(v.Workspace) != p.link || time.Now().After(p.expires) {
		s.mu.Unlock()
		return 0, ErrChoice
	}
	delete(s.shares, owner)
	s.mu.Unlock()
	release, err := s.Gate.Enter()
	if err != nil {
		return 0, ErrUnavailable
	}
	defer release()
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	stop := context.AfterFunc(s.life, cancel)
	defer stop()
	choice, err := ask(ctx, p.payload)
	if err != nil || choice < 1 || choice > len(out.Items) {
		return 0, ErrUnavailable
	}
	return choice, nil
}
