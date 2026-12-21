package awayreview

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/toolapi"
)

// ChatSource is installed only on the two interactive HTTP handlers. Neither
// a background execution context nor a model can supply an owner.
type ChatSource func(*http.Request) (*Service, string)

type Requester struct {
	Workspace, Agent, Instance, AssistantID, Conversation string
}

const ScanToolName = "request_file_scan"
const ScanOffer = "Review a private scan on this Mac. Nothing has been scanned or shared."
const ScanRefusal = "I can’t request a scan there. A manager can only propose a scan of their own managed folder. Nothing was scanned or shared."

var explicitScan = regexp.MustCompile(`(?i)^(?:(?:can|could|would) you |please )*(?:scan\b.*\b(?:files?|folders?|workspaces?|downloads|documents|desktop|contracts?|invoices?|receipts?)\b|(?:find|search for|look for)\b.*\b(?:contracts?|invoices?|receipts?|downloads|desktop)\b)`)
var scanDestination = regexp.MustCompile(`\b(?:scan|search|find|in|under|from|across|inside|of|and|or|on|within|workspace|folder)\s+(?:(?:the|my|our)\s+)?["'“]?(documents|downloads|desktop)\b`)
var namedWorkspace = regexp.MustCompile(`\b([\p{L}\p{N}_-]+)["'”]?\s+(?:workspace|folder)\b`)
var scanTarget = regexp.MustCompile(`\bscan\s+(?:(?:the|my|our)\s+)?["'“]?([\p{L}\p{N}_-]+)["'”]?\s+for\b`)

// Distinguish a destination from a search term ("tax documents"). This
// only refuses an offer; it never selects or authorizes a folder.
func otherDestination(question, key string) bool {
	q := strings.ToLower(question)
	for _, match := range namedWorkspace.FindAllStringSubmatch(q, -1) {
		switch match[1] {
		case key, "your", "this", "the", "my", "our", "own":
		default:
			return true
		}
	}
	for _, match := range scanDestination.FindAllStringSubmatch(q, -1) {
		if match[1] != key {
			return true
		}
	}
	if match := scanTarget.FindStringSubmatch(q); match != nil {
		switch match[1] {
		case key, "files", "folder", "workspace", "here", "it", "these", "contracts", "invoices", "receipts":
		default:
			return true
		}
	}
	return false
}

// Prefer the local tool for direct requests, including when no model is set.
func DirectScan(question string) bool {
	return explicitScan.MatchString(question) || checkInbox(question)
}

func checkInbox(question string) bool {
	return strings.EqualFold(strings.TrimRight(strings.TrimSpace(question), ".!?"), "Check shared findings")
}

// ScanTool is one foreground turn, not a reader. Call can only stage an offer;
// the host binds it to its canonical reply after storage succeeds.
type ScanTool struct {
	service *Service
	request chatScan
	state   atomic.Uint32 // 0 fresh, 1 proposed, 2 consumed by a stored reply
}

type chatScan struct {
	Requester
	owner, question, message, key, proof, recipient string
	expires                                         time.Time
	start                                           scanApproval
	offers                                          map[string]string
	run                                             string
	delivery                                        chatDelivery
}

func (s *Service) ScanTool(ctx context.Context, owner string, actor Requester, question string) *ScanTool {
	if s == nil || owner == "" || actor.Workspace == "" || actor.Agent == "" || actor.Instance == "" || question == "" || utf8.RuneCountInString(question) > 500 {
		return nil
	}
	p := chatScan{Requester: actor, owner: owner, question: question}
	if actor.AssistantID != "" {
		if s.host.Assistant == nil {
			return nil
		}
		p.recipient = s.host.Assistant(ctx, owner).Name + " · Personal Assistant"
	} else {
		if actor.Conversation == "" {
			return nil
		}
		for _, key := range keys {
			scope, err := s.resolve(ctx, owner, key)
			if err == nil && scope.Workspace == actor.Workspace && scope.Instance == actor.Instance && scope.Manager == actor.Agent {
				p.key, p.proof = key, scope.proof(owner, key)
				p.recipient = actor.Agent + " · " + key + " manager"
				break
			}
		}
		if p.key == "" {
			return nil
		}
	}
	if !s.currentChat(ctx, &p) {
		return nil
	}
	return &ScanTool{service: s, request: p}
}

func (s *Service) currentChat(ctx context.Context, p *chatScan) bool {
	if ctx.Err() != nil {
		return false
	}
	if p.AssistantID != "" {
		a := s.host.Assistant(ctx, p.owner)
		if a.ID != p.AssistantID || a.HQ != p.Workspace || a.Instance != p.Instance || a.Name == "" || a.Name+" · Personal Assistant" != p.recipient {
			return false
		}
	} else {
		f := s.offer(ctx, p.owner, p.key)
		if f.Proof != p.proof || f.Workspace != p.Workspace || f.Manager != p.Agent || s.host.ScanManager == nil || !s.host.ScanManager(p.Requester) {
			return false
		}
	}
	if p.Conversation == "" {
		return p.AssistantID != "" && p.message == ""
	}
	var ok bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sessions s JOIN workspaces w ON s.workspace_id=w.id WHERE w.owner_user_id=? AND s.id=? AND s.workspace_id=? AND s.agent_name=?
	 AND (?='' OR EXISTS(SELECT 1 FROM messages m WHERE m.session_id=s.id AND m.id=? AND m.role='assistant' AND m.continuity_source_sequence IS NULL)))`,
		p.owner, p.Conversation, p.Workspace, p.Agent, p.message, p.message).Scan(&ok)
	return err == nil && ok
}

func (t *ScanTool) Definition() toolapi.ToolDefinition {
	return toolapi.ToolDefinition{Name: ScanToolName, Description: "Propose a private local file scan only for the user's current request to find files. The owner must choose folders and approve. Managers can only propose their own managed folder. Never use history, another file tool or a bare yes. No file access, results or sharing.", Parameters: map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": false}}
}

func (t *ScanTool) Call(ctx context.Context, args string) (string, error) {
	var empty map[string]any
	if t == nil || json.Unmarshal([]byte(args), &empty) != nil || empty == nil || len(empty) != 0 || !t.service.currentChat(ctx, &t.request) {
		return "", ErrChanged
	}
	if key := t.request.key; key != "" && otherDestination(t.request.question, key) {
		return "", errors.New("a manager may only propose a scan of their own folder")
	}
	if !t.state.CompareAndSwap(0, 1) {
		return "", ErrChanged
	}
	return `{"status":"proposed","scanned":false,"shared":false}`, nil
}

// LocalReply runs only on the typed owner turn, not through model tool calls.
func (t *ScanTool) LocalReply(ctx context.Context) string {
	if t != nil && checkInbox(t.request.question) {
		return t.receivedFindings(ctx)
	}
	if _, err := t.Call(ctx, `{}`); err != nil {
		return ScanRefusal
	}
	return ScanOffer
}

// An offer is never reconstructed from a message, even on a transcript reload.
func (t *ScanTool) Bind(ctx context.Context, conversation, message string) *ScanCard {
	if t == nil || conversation == "" || message == "" || !t.state.CompareAndSwap(1, 2) {
		return nil
	}
	p, s := t.request, t.service
	if p.Conversation != "" && p.Conversation != conversation {
		return nil
	}
	p.Conversation, p.message = conversation, message
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || !s.currentChat(ctx, &p) {
		return nil
	}
	p.expires = time.Now().Add(30 * time.Minute)
	if len(s.chats) >= 128 {
		s.chats = s.chats[1:]
	}
	s.chats = append(s.chats, &p)
	card := p.card()
	return &card
}

type ScanCard struct {
	Conversation string `json:"conversation"`
	Message      string `json:"message"`
	Recipient    string `json:"recipient"`
	Manager      bool   `json:"manager"`
	Started      bool   `json:"started,omitempty"`
	Shared       bool   `json:"shared,omitempty"`
}

func (p *chatScan) card() ScanCard {
	return ScanCard{Conversation: p.Conversation, Message: p.message, Recipient: p.recipient, Manager: p.key != "", Started: p.run != "", Shared: p.delivery.shared}
}

type ChatRequest struct {
	Action       string      `json:"action"`
	Conversation string      `json:"conversation"`
	Message      string      `json:"message,omitempty"`
	Approval     string      `json:"approval,omitempty"`
	Selected     []Selection `json:"selected,omitempty"`
	Criteria     *Criteria   `json:"criteria,omitempty"`
	Offset       int         `json:"offset,omitempty"`
	Citation     *FileRef    `json:"citation,omitempty"`
	Citations    []FileRef   `json:"citations,omitempty"`
}

type ChatView struct {
	Cards    []ScanCard    `json:"cards,omitempty"`
	Question string        `json:"question,omitempty"`
	View     *View         `json:"view,omitempty"`
	Approval string        `json:"approval,omitempty"`
	Delivery *DeliveryView `json:"delivery,omitempty"`
	Shared   bool          `json:"shared,omitempty"`
}

func (s *Service) Chat(ctx context.Context, owner string, r ChatRequest) (ChatView, error) {
	confirmed := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	var v ChatView
	decision := r.Action == "start" || r.Action == "share" || r.Action == "private" || r.Action == "send" || r.Action == "local"
	if s.closed || owner == "" || r.Conversation == "" || decision != (r.Approval != "") ||
		(r.Action == "preview") != (r.Citations != nil) || (r.Action != "start" && (r.Selected != nil || r.Criteria != nil)) ||
		(r.Action != "report" && r.Offset != 0) || (r.Action == "inspect") != (r.Citation != nil) {
		return v, ErrChanged
	}
	for i, p := range s.chats {
		if p.owner != owner || p.Conversation != r.Conversation || !time.Now().Before(p.expires) {
			continue
		}
		if r.Action == "list" && r.Message == "" {
			if s.currentChat(ctx, p) {
				v.Cards = append(v.Cards, p.card())
			}
			continue
		}
		if p.message != r.Message {
			continue
		}
		if r.Action == "start" {
			return s.startChat(ctx, p, r, confirmed)
		}
		if p.run != "" && r.Action != "report" && r.Action != "inspect" {
			return s.chatDisclosure(ctx, p, r)
		}
		if !s.currentChat(ctx, p) {
			return ChatView{}, ErrChanged
		}
		if p.run != "" {
			return s.chatReport(ctx, p, r)
		}
		switch r.Action {
		case "decline":
			s.chats = append(s.chats[:i], s.chats[i+1:]...)
			return v, nil
		case "options":
			run, err := s.load(ctx, owner)
			if err != nil {
				return ChatView{}, err
			}
			v.Question = p.question
			v.View = &View{State: run.State, Scan: isScan(run.ID)}
			p.start = scanApproval{}
			if run.ID != "" && run.State != "complete" {
				return v, nil
			}
			p.offers = make(map[string]string)
			for _, key := range keys {
				if p.key == "" || p.key == key {
					f := s.offer(ctx, owner, key)
					v.View.Folders = append(v.View.Folders, f)
					p.offers[key] = f.Proof
				}
			}
			p.start = scanApproval{uuid.NewString(), s.revision, time.Now().Add(5 * time.Minute)}
			v.Approval = p.start.token
			return v, nil
		}
	}
	if r.Action == "list" && r.Message == "" {
		return v, nil
	}
	return ChatView{}, ErrChanged
}
