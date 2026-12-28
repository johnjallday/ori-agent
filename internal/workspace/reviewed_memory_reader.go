package workspace

import (
	"context"
	"errors"
	"strings"

	"github.com/johnjallday/ori-agent/internal/llm"
)

// ReviewedMemoryReader projects only currently eligible canonical HQ facts for
// a server-verified user, workspace and responding agent instance. It is a
// one-way seam: workspace/chat code must not depend on the personalassistant
// package or infer approval by reading raw MEMORY.md.
type ReviewedMemoryReader interface {
	AllowsMemory(provider string) bool
	Section(ctx context.Context, userID, workspaceID, agentInstanceID string) (string, error)
}

// MemoryRecipient is scoped to a single chat turn or ticket attempt. Both
// authored prompt variables and automatic context use the same binding.
type MemoryRecipient struct {
	provider, agent string
	reader          ReviewedMemoryReader
	included        bool
}

type memoryRecipientKey struct{}

func WithMemoryRecipient(ctx context.Context, provider, agent string, reader ReviewedMemoryReader) (context.Context, *MemoryRecipient) {
	recipient := &MemoryRecipient{provider: provider, agent: agent, reader: reader}
	return context.WithValue(ctx, memoryRecipientKey{}, recipient), recipient
}

func memoryRecipientFrom(ctx context.Context) *MemoryRecipient {
	r, _ := ctx.Value(memoryRecipientKey{}).(*MemoryRecipient)
	return r
}

func ReviewedSection(ctx context.Context, agent, userID, workspaceID, instanceID string) (string, error) {
	r := memoryRecipientFrom(ctx)
	if r == nil || r.provider == "" || agent == "" || !strings.EqualFold(r.agent, agent) || r.reader == nil || !r.reader.AllowsMemory(r.provider) {
		return "", nil
	}
	section, err := r.reader.Section(ctx, userID, workspaceID, instanceID)
	if err == nil && section != "" {
		r.included = true
	}
	return section, err
}

// Check is repeated at send time. A tool approval can outlive the grant
// that allowed the prompt to contain reviewed memory.
func (r *MemoryRecipient) Check(provider string) error {
	if r != nil && r.included && (provider != r.provider || !r.reader.AllowsMemory(provider)) {
		return errors.New("approved memory settings changed, please start a new turn")
	}
	return nil
}

func (r *MemoryRecipient) Chat(ctx context.Context, provider llm.Provider, req llm.ChatRequest) (*llm.ChatResponse, error) {
	if err := r.Check(provider.Name()); err != nil {
		return nil, err
	}
	return provider.Chat(ctx, req)
}
