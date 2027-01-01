package personalassistant

import (
	"context"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/sensitive"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// KnowledgeContextReader is the only path for reviewed HQ facts to become
// assistant context. Generic workspace renderers fail closed for all managed
// markers; this reader checks the current server-resolved principal, source
// eligibility and canonical bytes rather than trusting sidecar revision text.
type KnowledgeContextReader struct {
	store      *KnowledgeStore
	memory     *workspace.MemoryStore
	authority  KnowledgeSourceAuthority
	permission func(string) bool
	categories func(context.Context, KnowledgeBinding) ([]string, string, error)
}

func NewKnowledgeContextReader(store *KnowledgeStore, memory *workspace.MemoryStore, authority KnowledgeSourceAuthority) *KnowledgeContextReader {
	return &KnowledgeContextReader{store: store, memory: memory, authority: authority}
}

// SetProviderPermission wires the local settings reader at startup. No
// configured reader means there is no permission to send reviewed facts.
func (r *KnowledgeContextReader) SetProviderPermission(allowed func(string) bool) {
	r.permission = allowed
}
func (r *KnowledgeContextReader) AllowsMemory(provider string) bool {
	return r != nil && r.permission != nil && r.permission(provider)
}

// HomeMemoryLimit applies to the combined, unescaped Home memory element.
const HomeMemoryLimit = 4000
const approvedHeading = workspace.ReviewedMemoryHeading

type MemoryFit struct {
	ID       string `json:"id"`
	Revision string `json:"revision"`
	Text     string `json:"text,omitempty"`
	Omitted  string `json:"omitted,omitempty"`
}

type MemoryProjection struct {
	Facts   []MemoryFit
	Section string
}

// SetHomeCategories wires the local review store only for the personal
// Assistant's Home turns. Generic workspace and agent Section never use it.
func (r *KnowledgeContextReader) SetHomeCategories(read func(context.Context, KnowledgeBinding) ([]string, string, error)) {
	r.categories = read
}

// HomeProjection and actual Home prompts use the same ordinary HQ prefix,
// safety checks and whole-line limits. No provider is contacted.
func (r *KnowledgeContextReader) HomeProjection(ctx context.Context, userID, workspaceID, ordinary string) (*MemoryProjection, error) {
	if r == nil || r.store == nil {
		return nil, ErrRepairNeeded
	}
	binding, err := r.store.resolve(ctx, userID)
	if err != nil {
		return nil, err
	}
	if workspaceID != binding.HQWorkspaceID || binding.Paused {
		return nil, ErrConflict
	}
	out, err := r.project(ctx, binding, &ordinary)
	if err != nil || out == nil || r.categories == nil {
		return out, err
	}
	facts, revision, err := r.categories(ctx, binding)
	if err != nil {
		// A partial preview must never authorize a provider for hidden facts.
		return nil, ErrRepairNeeded
	}
	if len(facts) == 0 {
		return out, nil
	}
	// Apply the same whole-fact limits after ordinary and reviewed HQ
	// memory. The local preview and send-time recheck share this projection.
	prefix := strings.TrimSpace(ordinary)
	if prefix != "" {
		prefix += "\n"
	}
	section := out.Section
	if section == "" {
		section = approvedHeading
	}
	used := utf8.RuneCountInString(prefix + section)
	for i, text := range facts {
		fit := MemoryFit{ID: "home-category-" + strconv.Itoa(i), Revision: revision, Text: text}
		line := "- Folder grouping (user-approved, Personal HQ): " + strconv.Quote(text) + "\n"
		chars := utf8.RuneCountInString(line)
		switch {
		case sensitive.ContainsSecretLikeText(line):
			fit.Text, fit.Omitted = "", "sensitive"
		case len(section)+len(line) > workspace.MemoryPromptTokenBudget*4 || used+chars > HomeMemoryLimit:
			fit.Omitted = "space"
		default:
			section += line
			used += chars
			out.Section = section
		}
		out.Facts = append(out.Facts, fit)
	}
	if sensitive.ContainsSecretLikeText(prefix + out.Section) {
		return nil, ErrRepairNeeded
	}
	if err := r.store.checkBinding(ctx, binding); err != nil {
		return nil, err
	}
	return out, nil
}

// IsPersonalAssistant reports whether entryInstanceID answering in workspaceID
// is the user's hired personal assistant in its Personal HQ, and not paused.
// It is the same binding check Section makes, for context only the assistant
// may read (the external memory mirror). The instance must come from the
// server's own resolution, never from a browser or a prompt.
func (r *KnowledgeContextReader) IsPersonalAssistant(ctx context.Context, userID, workspaceID, entryInstanceID string) bool {
	if r == nil || r.store == nil || strings.TrimSpace(workspaceID) == "" || strings.TrimSpace(entryInstanceID) == "" {
		return false
	}
	binding, err := r.store.resolve(ctx, userID)
	if err != nil {
		return false
	}
	return !binding.Paused && binding.HQWorkspaceID == workspaceID && binding.EntryAgentInstanceID == entryInstanceID
}

func (r *KnowledgeContextReader) Section(ctx context.Context, userID, workspaceID, entryInstanceID string) (string, error) {
	if r == nil || r.store == nil || r.memory == nil {
		return "", ErrRepairNeeded
	}
	binding, err := r.store.resolve(ctx, userID)
	if err != nil {
		return "", err
	}
	if binding.HQWorkspaceID != workspaceID || binding.EntryAgentInstanceID != entryInstanceID {
		return "", ErrConflict
	}
	if binding.Paused {
		return "", nil
	}
	projection, err := r.project(ctx, binding, nil)
	if projection == nil {
		return "", err
	}
	return projection.Section, err
}

func (r *KnowledgeContextReader) project(ctx context.Context, binding KnowledgeBinding, ordinary *string) (*MemoryProjection, error) {
	if r.memory == nil {
		return nil, ErrRepairNeeded
	}
	doc, err := r.store.Read(ctx, binding.UserID)
	if err != nil {
		return nil, err
	}
	out := &MemoryProjection{Facts: []MemoryFit{}}
	snapshot, err := r.memory.SnapshotExact(binding.HQWorkspaceID)
	if err != nil {
		return nil, err
	}
	if len(doc.Items) == 0 {
		if ordinary != nil && missingApprovals(doc, snapshot) {
			return nil, ErrRepairNeeded
		}
		return out, nil
	}
	// Duplicate markers are never resolved by selecting an arbitrary index.
	byMarker := make(map[string][]workspace.MemoryExactEntry, len(snapshot.Entries))
	for _, entry := range snapshot.Entries {
		if workspace.IsHQManagedProvenance(entry.Entry.Provenance) {
			byMarker[entry.Entry.Provenance] = append(byMarker[entry.Entry.Provenance], entry)
		}
	}
	var candidates []KnowledgeItem
	for _, item := range doc.Items {
		if item.State != KnowledgeApproved || item.Prepared != nil || item.Target == nil || item.Target.Kind != "memory" || item.CurrentRevisionID == "" {
			continue
		}
		fact := MemoryFit{ID: item.ID, Revision: item.CurrentRevisionID, Omitted: "canonical"}
		if item.SourceKind != "explicit" && (r.authority == nil || r.authority.Revalidate(ctx, binding, item) != nil) {
			fact.Omitted = "source"
		} else {
			matches := byMarker[item.Target.Marker]
			if len(matches) == 1 && matches[0].Target.LineHash == item.Target.CanonicalHash && item.Target.Marker == "ori-hq:"+item.ID+":"+item.CurrentRevisionID {
				for _, revision := range item.Revisions {
					if revision.ID == item.CurrentRevisionID && revision.ApprovedAt != nil && revision.Text == matches[0].Entry.Text {
						fact.Text, fact.Omitted = matches[0].Entry.Text, ""
						break
					}
				}
			}
		}
		candidates = append(candidates, item)
		out.Facts = append(out.Facts, fact)
	}
	// Recheck after reading all sources, then check the ledger once more.
	var lines []string
	prefix := ""
	if ordinary != nil && strings.TrimSpace(*ordinary) != "" {
		prefix = strings.TrimSpace(*ordinary) + "\n"
	}
	usedBytes, usedChars := len(approvedHeading), utf8.RuneCountInString(prefix+approvedHeading)
	for i, item := range candidates {
		fact := &out.Facts[i]
		if fact.Omitted != "" {
			continue
		}
		if item.SourceKind != "explicit" && r.authority.Revalidate(ctx, binding, item) != nil {
			fact.Text, fact.Omitted = "", "source"
			continue
		}
		line := "- " + item.Category + " (user-approved, Personal HQ): " + strconv.Quote(fact.Text)
		if sensitive.ContainsSecretLikeText(line) {
			fact.Text, fact.Omitted = "", "sensitive"
			continue
		}
		chars := utf8.RuneCountInString(line)
		if len(lines) > 0 {
			chars++
		}
		if usedBytes+len(line)+1 > workspace.MemoryPromptTokenBudget*4 || (ordinary != nil && usedChars+chars > HomeMemoryLimit) {
			fact.Omitted = "space"
			continue
		}
		usedBytes += len(line) + 1
		usedChars += chars
		lines = append(lines, line)
	}
	if len(lines) > 0 {
		out.Section = approvedHeading + strings.Join(lines, "\n") + "\n"
		if sensitive.ContainsSecretLikeText(prefix + out.Section) {
			return nil, ErrRepairNeeded
		}
	}
	// Forget and suspension exclude in the sidecar before touching the
	// canonical line. A concurrent update invalidates the entire projection.
	latest, err := r.store.Read(ctx, binding.UserID)
	if err != nil {
		return nil, err
	}
	if !latest.Present || latest.Version != doc.Version {
		return nil, nil
	}
	if err := r.store.checkBinding(ctx, binding); err != nil {
		return nil, err
	}
	return out, nil
}
