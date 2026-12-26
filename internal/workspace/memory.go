package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/sensitive"
)

// MemoryFileName is the canonical memory file at the workspace folder root.
// The file on disk is the source of truth; memory is never cached in SQLite.
const MemoryFileName = "MEMORY.md"

// MemoryEntryMaxLen bounds a single entry's text. Longer knowledge belongs in
// a note with a one-line pointer stored here instead.
const MemoryEntryMaxLen = 500

// Memory prompt-injection budget. Memory is injected into every mission run
// and workspace chat, so it is capped to protect the context window. The cap
// is expressed in tokens and converted with a tokenizer-free heuristic
// (~4 chars/token) so there is no model-tokenizer dependency in this package.
const (
	MemoryPromptTokenBudget   = 2000
	memoryPromptCharsPerToken = 4
	memoryPromptCharBudget    = MemoryPromptTokenBudget * memoryPromptCharsPerToken
)

// MemoryEntryType classifies what kind of knowledge an entry carries.
type MemoryEntryType string

const (
	MemoryTypeFact     MemoryEntryType = "fact"
	MemoryTypeFeedback MemoryEntryType = "feedback"
	MemoryTypeDecision MemoryEntryType = "decision"
	MemoryTypeDeadEnd  MemoryEntryType = "dead-end"
	MemoryTypeWatch    MemoryEntryType = "watch"
	MemoryTypeThread   MemoryEntryType = "thread"
)

// MemoryEntryTypes lists the recognized types in display order.
var MemoryEntryTypes = []MemoryEntryType{
	MemoryTypeFact,
	MemoryTypeFeedback,
	MemoryTypeDecision,
	MemoryTypeDeadEnd,
	MemoryTypeWatch,
	MemoryTypeThread,
}

// ValidateMemoryText enforces the entry-text contract shared by the memory
// tools and the HTTP API: collapse to one line, reject empty, cap length, and
// refuse obvious secrets. Returns the cleaned single-line text. Errors are
// worded for whoever reads them (the agent or the API client).
func ValidateMemoryText(raw string) (string, error) {
	text := strings.Join(strings.Fields(raw), " ")
	if text == "" {
		return "", errors.New("memory text must not be empty")
	}
	if len(text) > MemoryEntryMaxLen {
		return "", fmt.Errorf("memory entries are capped at %d characters (got %d) — memory holds one curated line per fact; put long content in a workspace note and store a one-line pointer here instead", MemoryEntryMaxLen, len(text))
	}
	for _, char := range text {
		if unicode.IsControl(char) || (char >= '\u202a' && char <= '\u202e') || (char >= '\u2066' && char <= '\u2069') {
			return "", errors.New("memory text must not contain control or bidirectional override characters")
		}
	}
	if sensitive.ContainsSecretLikeText(text) {
		return "", errors.New("this text looks like a credential or secret; workspace memory is plaintext on disk and injected into prompts, so secrets are refused — store it in the Vault instead")
	}
	return text, nil
}

// NormalizeMemoryEntryType maps arbitrary input to a recognized type. The
// file is hand-editable, so unrecognized types degrade to "fact" rather than
// failing.
func NormalizeMemoryEntryType(raw string) MemoryEntryType {
	candidate := MemoryEntryType(strings.ToLower(strings.TrimSpace(raw)))
	for _, t := range MemoryEntryTypes {
		if candidate == t {
			return t
		}
	}
	return MemoryTypeFact
}

// parseMemoryEntryType is the type a line in the file declares: the six
// ordinary types as NormalizeMemoryEntryType reads them, plus "rule". Only the
// parser recognizes "rule"; writers never accept it as input.
func parseMemoryEntryType(raw string) MemoryEntryType {
	if isRuleTypeInput(raw) {
		return MemoryTypeRule
	}
	return NormalizeMemoryEntryType(raw)
}

// MemoryEntry is one structured line of workspace memory.
type MemoryEntry struct {
	Type       MemoryEntryType `json:"type"`
	Date       string          `json:"date"` // YYYY-MM-DD
	Provenance string          `json:"provenance"`
	Text       string          `json:"text"`
}

// Render formats the entry as its canonical markdown list line.
func (e MemoryEntry) Render() string {
	return fmt.Sprintf("- [%s, %s, %s] %s", e.Type, e.Date, e.Provenance, e.Text)
}

// memoryLine is one physical line of the file. Entry is nil for unstructured
// lines (headers, hand-written prose), which must survive every rewrite
// byte-identically via Raw.
type memoryLine struct {
	raw   string
	entry *MemoryEntry
}

// MemoryDocument is the parsed form of a MEMORY.md file.
type MemoryDocument struct {
	lines []memoryLine
}

// memoryEntryPattern matches `- [<type>, <YYYY-MM-DD>, <provenance>] <text>`.
// Type and provenance are free-form within their slots; the date shape is the
// structural anchor that separates entries from ordinary markdown bullets.
var memoryEntryPattern = regexp.MustCompile(`^-\s+\[\s*([^,\]]+?)\s*,\s*(\d{4}-\d{2}-\d{2})\s*,\s*([^\]]+?)\s*\]\s+(\S.*)$`)

// ParseMemoryDocument parses file content leniently: lines matching the entry
// pattern become entries (unknown types degrade to "fact"), everything else
// is preserved verbatim as unstructured.
func ParseMemoryDocument(content string) MemoryDocument {
	if content == "" {
		return MemoryDocument{}
	}
	rawLines := strings.Split(strings.TrimSuffix(content, "\n"), "\n")
	doc := MemoryDocument{lines: make([]memoryLine, 0, len(rawLines))}
	for _, raw := range rawLines {
		line := memoryLine{raw: raw}
		if m := memoryEntryPattern.FindStringSubmatch(strings.TrimSuffix(raw, "\r")); m != nil {
			line.entry = &MemoryEntry{
				Type:       parseMemoryEntryType(m[1]),
				Date:       m[2],
				Provenance: strings.TrimSpace(m[3]),
				Text:       strings.TrimSpace(m[4]),
			}
		}
		doc.lines = append(doc.lines, line)
	}
	return doc
}

// Render reassembles the file. Untouched lines come back byte-identical.
func (d MemoryDocument) Render() string {
	if len(d.lines) == 0 {
		return ""
	}
	raws := make([]string, len(d.lines))
	for i, l := range d.lines {
		raws[i] = l.raw
	}
	return strings.Join(raws, "\n") + "\n"
}

// WithoutDocumentsConvention removes folder-bound preferences from a generic
// chat snapshot. The Documents Manager receives its verified one separately.
func (d MemoryDocument) WithoutDocumentsConvention() MemoryDocument {
	var out MemoryDocument
	for _, line := range d.lines {
		if line.entry == nil || !strings.HasPrefix(line.entry.Provenance, DocumentsConventionPrefix) {
			out.lines = append(out.lines, line)
		}
	}
	return out
}

// Entries returns the structured entries in file order.
func (d MemoryDocument) Entries() []MemoryEntry {
	entries := make([]MemoryEntry, 0, len(d.lines))
	for _, l := range d.lines {
		if l.entry != nil {
			entries = append(entries, *l.entry)
		}
	}
	return entries
}

// UnstructuredLines returns non-entry, non-blank lines (headers, hand-written
// prose) for UI display.
func (d MemoryDocument) UnstructuredLines() []string {
	var out []string
	for _, l := range d.lines {
		if l.entry == nil && strings.TrimSpace(l.raw) != "" {
			out = append(out, l.raw)
		}
	}
	return out
}

// memoryPromptGuidance is the standing instruction about how to use workspace
// memory. Injected wherever the memory_write / memory_forget tools are
// available (mission runs, workspace chat) so the agent knows what the store
// is for and what must never go in it.
const memoryPromptGuidance = "Persistent knowledge accumulated for this workspace across runs and from the user. " +
	"Treat it as context you already established; verify load-bearing facts before relying on them. " +
	"Use memory_write to record durable operational knowledge (stable facts, decisions and their rationale, dead ends, watch-state/baselines, open threads) and memory_forget to remove what's wrong or stale. " +
	"Do not store deliverables (write a note), work items (create a task), or secrets/credentials (use the Vault) here. " +
	"When the owner corrects you or gives standing guidance, use memory_propose_rule and tell them you suggested a rule in Memory. It is not a rule until they accept it."

// RenderMemoryPromptSection renders workspace memory as a `## Workspace Memory`
// markdown section for prompt injection. Returns "" when there is nothing to
// say (no entries and no tool guidance requested).
//
// Selection under the char budget keeps the most operationally valuable
// entries: all watch and thread entries first (they carry cross-run cursors
// and open investigations), then the remaining entries newest-first by date.
// Kept entries are rendered in their original file order for stable reading,
// and a single notice line reports how many were dropped. Unstructured lines
// (the file header, hand-written prose) are not injected — the agent consumes
// structured entries, humans read the raw file.
//
// includeToolGuidance adds the standing memory_write/forget guidance; callers
// pass true where those tools are available (mission/chat) and false for the
// native-CLI path, which only reads memory as context.
func RenderMemoryPromptSection(doc MemoryDocument, includeToolGuidance bool) string {
	entries := doc.Entries()
	pick := selectMemoryPrompt(entries)
	if pick.eligible == 0 && !includeToolGuidance {
		return ""
	}

	var b strings.Builder
	b.WriteString("## Workspace Memory\n\n")
	if includeToolGuidance {
		b.WriteString(memoryPromptGuidance)
		b.WriteString("\n\n")
	}
	if pick.eligible == 0 {
		b.WriteString("_(empty — nothing recorded yet)_\n")
		return b.String()
	}

	for _, index := range pick.keptIndexes {
		b.WriteString(entries[index].Render())
		b.WriteString("\n")
	}
	if pick.dropped > 0 {
		fmt.Fprintf(&b, "\n(memory truncated — %d entr%s not shown; consider pruning)\n", pick.dropped, plural(pick.dropped, "y", "ies"))
	}
	return b.String()
}

// MemoryPromptSelection reports which of a document's entries (doc.Entries(),
// in file order) RenderMemoryPromptSection puts in the prompt. The result is
// aligned with entries: element i is for entry i, the same 0-based file-order
// index the memory API returns and EditAt/DeleteAt address. HQ-managed markers
// and rule lines are always false (they are never in the workspace memory
// section; an approved rule is "Always sent" in its own section); an
// ordinary entry is false only when the prompt budget drops it. It shares
// selectMemoryPrompt with the renderer, so the two cannot disagree.
func MemoryPromptSelection(entries []MemoryEntry) []bool {
	inPrompt := make([]bool, len(entries))
	for _, index := range selectMemoryPrompt(entries).keptIndexes {
		inPrompt[index] = true
	}
	return inPrompt
}

// memoryPromptPick is the outcome of the one prompt selection path.
type memoryPromptPick struct {
	eligible    int   // entries considered: managed markers excluded
	keptIndexes []int // index into the document's entries of each kept one, in file order
	dropped     int   // eligible entries the budget left out
}

// selectMemoryPrompt excludes HQ-managed markers and rule lines, then applies
// the prompt budget. Both RenderMemoryPromptSection and MemoryPromptSelection
// use it.
func selectMemoryPrompt(all []MemoryEntry) memoryPromptPick {
	// A raw workspace document contains no lifecycle proof. A managed HQ
	// marker is inert here even if its bytes appear to be a structured entry;
	// only a separate, bound eligibility projection may render it. A rule line
	// is never reference memory: an approved rule has its own section outside
	// the budget, and a waiting rule is sent nowhere (workspace-rules FR7, FR13).
	eligible := make([]MemoryEntry, 0, len(all))
	docIndexes := make([]int, 0, len(all))
	for i, entry := range all {
		if !IsHQManagedProvenance(entry.Provenance) && entry.Type != MemoryTypeRule {
			eligible = append(eligible, entry)
			docIndexes = append(docIndexes, i)
		}
	}
	positions, dropped := selectMemoryEntriesForBudget(eligible, memoryPromptCharBudget)
	keptIndexes := make([]int, len(positions))
	for i, position := range positions {
		keptIndexes[i] = docIndexes[position]
	}
	return memoryPromptPick{eligible: len(eligible), keptIndexes: keptIndexes, dropped: dropped}
}

// IsHQManagedProvenance reserves the Ori-managed HQ marker namespace. Other
// memory entries remain ordinary workspace data and retain existing behavior.
func IsHQManagedProvenance(provenance string) bool {
	return strings.HasPrefix(strings.TrimSpace(provenance), "ori-hq:")
}

// DocumentsConventionPrefix identifies the feedback line shared by Documents
// review and its Manager. A correction in Memory must keep its identity.
const DocumentsConventionPrefix = "documents-organizing-"

// GlobalCopyProvenancePrefix marks an ordinary workspace entry the user
// copied from global memory: "global:<item-id>". The copy is ordinary data
// that diverges on purpose; the prefix only records where it came from.
const GlobalCopyProvenancePrefix = "global:"

// IsGlobalCopyProvenance reports whether an entry was copied from global memory.
func IsGlobalCopyProvenance(provenance string) bool {
	return strings.HasPrefix(strings.TrimSpace(provenance), GlobalCopyProvenancePrefix)
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

// selectMemoryEntriesForBudget chooses which entries survive the char budget
// and returns their positions in entries, ascending (original file order),
// along with the dropped count.
// Priority: watch/thread entries first, then others newest-first by date.
func selectMemoryEntriesForBudget(entries []MemoryEntry, charBudget int) (kept []int, dropped int) {
	type indexed struct {
		entry MemoryEntry
		order int
	}
	priority := make([]indexed, 0, len(entries))
	rest := make([]indexed, 0, len(entries))
	for i, e := range entries {
		if e.Type == MemoryTypeWatch || e.Type == MemoryTypeThread {
			priority = append(priority, indexed{e, i})
		} else {
			rest = append(rest, indexed{e, i})
		}
	}
	// Newest first within the non-priority bucket (YYYY-MM-DD sorts
	// lexicographically == chronologically). Stable so equal dates keep file order.
	sort.SliceStable(rest, func(i, j int) bool {
		return rest[i].entry.Date > rest[j].entry.Date
	})

	used := 0
	selected := make([]indexed, 0, len(entries))
	take := func(buckets ...[]indexed) {
		for _, bucket := range buckets {
			for _, it := range bucket {
				cost := len(it.entry.Render()) + 1 // newline
				if used+cost > charBudget && len(selected) > 0 {
					dropped++
					continue
				}
				selected = append(selected, it)
				used += cost
			}
		}
	}
	take(priority, rest)

	// Restore original file order for readable output.
	sort.Slice(selected, func(i, j int) bool { return selected[i].order < selected[j].order })
	kept = make([]int, len(selected))
	for i, it := range selected {
		kept[i] = it.order
	}
	return kept, dropped
}

var (
	// ErrMemoryEntryNotFound is returned when a forget/edit target matches no entry.
	ErrMemoryEntryNotFound = errors.New("memory entry not found")
	// ErrMemoryAmbiguousMatch is returned when a forget match hits multiple entries.
	ErrMemoryAmbiguousMatch = errors.New("memory match is ambiguous")
	// ErrMemoryIndexOutOfRange is returned for an invalid entry index.
	ErrMemoryIndexOutOfRange = errors.New("memory entry index out of range")
	// ErrMemoryManaged prevents generic tools/index endpoints from modifying HQ
	// reviewed facts without their lifecycle transaction.
	ErrMemoryManaged = errors.New("managed memory must be changed through review")
)

// FolderResolver resolves a workspace ID to its folder path.
// *FileStore satisfies this via GetFolderPath.
type FolderResolver interface {
	GetFolderPath(workspaceID string) (string, error)
}

// memoryMu serializes all MEMORY.md mutations process-wide. MemoryStore
// instances are constructed per tool provider and per HTTP handler, so a
// struct-level mutex would not actually serialize concurrent writers; the
// lock must be shared across instances. Memory writes are tiny and rare, so
// one global lock is sufficient (per-workspace sharding is a future
// optimization if contention ever shows up).
var memoryMu sync.Mutex

// MemoryStore reads and mutates a workspace's MEMORY.md. All mutations are
// serialized process-wide (memoryMu) and re-read the file from disk first, so
// concurrent hand edits are honored on a last-write-wins basis.
type MemoryStore struct {
	resolver FolderResolver
	// approvals pins the rule approval record; nil uses the registered one
	// (SetRuleApprovals).
	approvals *RuleApprovals
	// Test-only failure seam for byte-preserving managed mutations.
	beforeExactRename func() error
}

// NewMemoryStore creates a memory store backed by the given folder resolver.
func NewMemoryStore(resolver FolderResolver) *MemoryStore {
	return &MemoryStore{resolver: resolver}
}

func (s *MemoryStore) filePath(workspaceID string) (string, error) {
	folder, err := s.resolver.GetFolderPath(workspaceID)
	if err != nil {
		return "", err
	}
	return filepath.Join(folder, MemoryFileName), nil
}

// ReadRaw returns the raw file content. A missing file is empty memory, not
// an error.
func (s *MemoryStore) ReadRaw(workspaceID string) (string, error) {
	path, err := s.filePath(workspaceID)
	if err != nil {
		return "", err
	}
	// Path is filepath.Join(store-resolved folder, constant MemoryFileName);
	// workspaceID is only a lookup key in GetFolderPath, never a path segment,
	// so there is no user-controlled path component to traverse.
	data, err := os.ReadFile(path) // #nosec G304 G703
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", fmt.Errorf("failed to read workspace memory: %w", err)
	}
	return string(data), nil
}

// ReadPromptRaw is for the raw workspace.memory prompt variable only. The
// canonical ReadRaw remains available for editing; without an authorized HQ
// binding and current lifecycle proof no managed marker may be exposed here.
// Rule lines are left out too: an approved rule reaches the prompt in its own
// section, and a waiting rule reaches none (workspace-rules FR7, FR13).
func (s *MemoryStore) ReadPromptRaw(workspaceID string) (string, error) {
	raw, err := s.ReadRaw(workspaceID)
	if err != nil {
		return "", err
	}
	var filtered strings.Builder
	for _, line := range splitPhysicalMemoryLines([]byte(raw)) {
		if strings.Contains(strings.ToLower(string(line.body)), "ori-hq:") {
			continue
		}
		if line.entry != nil && line.entry.Type == MemoryTypeRule {
			continue
		}
		filtered.WriteString(raw[line.start:line.end])
	}
	return filtered.String(), nil
}

// Read returns the parsed memory document.
func (s *MemoryStore) Read(workspaceID string) (MemoryDocument, error) {
	raw, err := s.ReadRaw(workspaceID)
	if err != nil {
		return MemoryDocument{}, err
	}
	return ParseMemoryDocument(raw), nil
}

// Append adds an entry, lazily creating MEMORY.md (with a title header) on
// first write.
func (s *MemoryStore) Append(workspaceID string, entry MemoryEntry) error {
	entry, err := validateGenericMemoryEntry(entry)
	if err != nil {
		return err
	}
	defer notifyMemoryWritten(workspaceID) // after the unlock below
	memoryMu.Lock()
	defer memoryMu.Unlock()
	raw, path, err := s.readExact(workspaceID)
	if err != nil {
		return err
	}
	return s.writeExact(path, appendMemoryBytes(raw, entry), hashMemoryBytes(raw))
}

// AppendUnique adds an entry only when the same normalized type, provenance,
// and text are not already present. The check and append share memoryMu, making
// confirmation retries idempotent even across MemoryStore instances.
func (s *MemoryStore) AppendUnique(workspaceID string, entry MemoryEntry) (bool, error) {
	entry, err := validateGenericMemoryEntry(entry)
	if err != nil {
		return false, err
	}
	defer notifyMemoryWritten(workspaceID) // after the unlock below
	memoryMu.Lock()
	defer memoryMu.Unlock()
	raw, path, err := s.readExact(workspaceID)
	if err != nil {
		return false, err
	}
	for _, line := range splitPhysicalMemoryLines(raw) {
		if line.entry != nil && line.entry.Type == entry.Type && strings.EqualFold(line.entry.Provenance, entry.Provenance) && line.entry.Text == entry.Text {
			return false, nil
		}
	}
	if err := s.writeExact(path, appendMemoryBytes(raw, entry), hashMemoryBytes(raw)); err != nil {
		return false, err
	}
	return true, nil
}

// Forget removes exactly one entry. An exact text match wins; otherwise a
// case-insensitive substring match must identify a single entry, or the call
// fails with ErrMemoryAmbiguousMatch listing the candidates. It never matches
// a rule, approved or waiting: when the match finds only rules the call fails
// with ErrMemoryRuleOwnerOnly (workspace-rules FR8).
func (s *MemoryStore) Forget(workspaceID string, match string) (MemoryEntry, error) {
	match = strings.TrimSpace(match)
	if match == "" {
		return MemoryEntry{}, errors.New("memory forget match must not be empty")
	}
	defer notifyMemoryWritten(workspaceID) // after the unlock below
	memoryMu.Lock()
	defer memoryMu.Unlock()
	raw, path, err := s.readExact(workspaceID)
	if err != nil {
		return MemoryEntry{}, err
	}
	var exact, partial []physicalMemoryLine
	matchedRule := false
	for _, line := range splitPhysicalMemoryLines(raw) {
		if line.entry == nil || IsHQManagedProvenance(line.entry.Provenance) {
			continue
		}
		if line.entry.Type == MemoryTypeRule {
			if line.entry.Text == match || strings.Contains(strings.ToLower(line.entry.Text), strings.ToLower(match)) {
				matchedRule = true
			}
			continue
		}
		if line.entry.Text == match {
			exact = append(exact, line)
		} else if strings.Contains(strings.ToLower(line.entry.Text), strings.ToLower(match)) {
			partial = append(partial, line)
		}
	}
	candidates := exact
	if len(exact) == 0 {
		candidates = partial
	}
	switch len(candidates) {
	case 0:
		if matchedRule {
			return MemoryEntry{}, ErrMemoryRuleOwnerOnly
		}
		return MemoryEntry{}, ErrMemoryEntryNotFound // do not echo possibly forgotten request text
	case 1:
		line := candidates[0]
		result := removeMemoryLine(raw, line)
		if err := s.writeExact(path, result, hashMemoryBytes(raw)); err != nil {
			return MemoryEntry{}, err
		}
		return *line.entry, nil
	default:
		texts := make([]string, len(candidates))
		for i, line := range candidates {
			texts[i] = fmt.Sprintf("%q", line.entry.Text)
		}
		return MemoryEntry{}, fmt.Errorf("%w: %d ordinary entries: %s",
			ErrMemoryAmbiguousMatch, len(candidates), strings.Join(texts, ", "))
	}
}

// EditAt replaces the entry at the given entry index (file order, 0-based)
// with the provided entry, rendered canonically.
func (s *MemoryStore) EditAt(workspaceID string, index int, entry MemoryEntry) error {
	defer notifyMemoryWritten(workspaceID) // after the unlock below
	memoryMu.Lock()
	defer memoryMu.Unlock()
	raw, path, err := s.readExact(workspaceID)
	if err != nil {
		return err
	}
	line, err := selectGenericMemoryLine(raw, index)
	if err != nil {
		return err
	}
	entry, err = validateGenericMemoryEntry(entry)
	if err != nil {
		return err
	}
	// A Desktop choice stays marked, so an edited one is seen as edited and is
	// not mistaken for never having chosen.
	if (entry.Type == MemoryTypeFeedback && strings.HasPrefix(line.entry.Provenance, DocumentsConventionPrefix)) ||
		strings.HasPrefix(line.entry.Provenance, desktopStylePrefix) || strings.HasPrefix(line.entry.Provenance, desktopWaitPrefix) {
		entry.Provenance = line.entry.Provenance
	}
	result := make([]byte, 0, len(raw)+len(entry.Render()))
	result = append(result, raw[:line.start]...)
	result = append(result, entry.Render()...)
	result = append(result, raw[line.start+len(line.body):line.end]...)
	result = append(result, raw[line.end:]...)
	return s.writeExact(path, result, hashMemoryBytes(raw))
}

// DeleteAt removes the entry at the given entry index (file order, 0-based).
func (s *MemoryStore) DeleteAt(workspaceID string, index int) error {
	defer notifyMemoryWritten(workspaceID) // after the unlock below
	memoryMu.Lock()
	defer memoryMu.Unlock()
	raw, path, err := s.readExact(workspaceID)
	if err != nil {
		return err
	}
	line, err := selectGenericMemoryLine(raw, index)
	if err != nil {
		return err
	}
	return s.writeExact(path, removeMemoryLine(raw, line), hashMemoryBytes(raw))
}
