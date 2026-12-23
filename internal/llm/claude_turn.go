package llm

import (
	"crypto/sha256"
	"encoding/json"
	"hash"
	"slices"

	"github.com/anthropics/anthropic-sdk-go"
)

// claudeTurn is one assistant turn exactly as Claude returned it, thinking
// blocks included, with a fingerprint of everything that came before it.
//
// Claude's reasoning between two tool calls reaches the next request only if
// its thinking blocks are sent back unchanged. A block is valid only behind the
// system text, tools and messages it was produced from: on current models a
// block behind anything else is a 400. So a turn is replayed whole when that
// prefix is still the same, and otherwise rebuilt from its text and tool calls,
// which the API accepts without any thinking.
type claudeTurn struct {
	content []anthropic.ContentBlockParamUnion
	prefix  [sha256.Size]byte
	text    string
	calls   []ToolCall
}

// newClaudeTurn returns the turn to keep for message, or nil when it holds no
// thinking and rebuilding it loses nothing.
func newClaudeTurn(message *anthropic.Message, response *ChatResponse, prefix *claudePrefix) *claudeTurn {
	thought := slices.ContainsFunc(message.Content, func(block anthropic.ContentBlockUnion) bool {
		return block.Type == "thinking" || block.Type == "redacted_thinking"
	})
	sum, ok := prefix.sum()
	if !thought || !ok {
		return nil
	}
	return &claudeTurn{
		content: message.ToParam().Content,
		prefix:  sum,
		text:    response.Content,
		calls:   slices.Clone(response.ToolCalls),
	}
}

// replay returns the turn's own blocks when msg still says what Claude said and
// prefix is what Claude said it after. A caller that edited the text or dropped
// a tool call gets false: the original blocks would not match its history.
func (t *claudeTurn) replay(msg Message, prefix *claudePrefix) ([]anthropic.ContentBlockParamUnion, bool) {
	if t == nil || msg.Content != t.text || !slices.Equal(msg.ToolCalls, t.calls) {
		return nil, false
	}
	sum, ok := prefix.sum()
	if !ok || sum != t.prefix {
		return nil, false
	}
	return t.content, true
}

// claudePrefix fingerprints a request as it is built: first what precedes the
// messages, then each message in order.
type claudePrefix struct {
	digest hash.Hash
	failed bool
}

// newClaudePrefix starts a fingerprint. destination identifies the endpoint,
// workspace and key: some models' thinking works only in the account that
// produced it. The model is included because most models cannot read another's.
func newClaudePrefix(destination string, params anthropic.MessageNewParams) *claudePrefix {
	prefix := &claudePrefix{digest: sha256.New()}
	prefix.add(destination)
	prefix.add(params.Model)
	prefix.add(params.System)
	prefix.add(params.Tools)
	return prefix
}

func (p *claudePrefix) add(part any) {
	if p == nil || p.failed {
		return
	}
	// The encoder checks and compacts what the SDK writes, one value per line.
	if err := json.NewEncoder(p.digest).Encode(part); err != nil {
		p.failed = true
	}
}

// sum is the fingerprint so far; more can be added after it. It reports false
// when a part could not be encoded, so nothing is ever replayed on a guess.
func (p *claudePrefix) sum() (sum [sha256.Size]byte, ok bool) {
	if p == nil || p.failed {
		return sum, false
	}
	copy(sum[:], p.digest.Sum(nil))
	return sum, true
}
