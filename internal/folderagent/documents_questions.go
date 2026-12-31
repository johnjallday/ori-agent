package folderagent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// MaxDocumentsQuestions is the most one guide review can ask, follow-ups
// included.
const MaxDocumentsQuestions = 3

const (
	maxQuestionRunes = 160
	maxContextRunes  = 240
	maxLabelRunes    = 80
	maxAnswerRunes   = 160
	maxAnswers       = 3
	maxAbout         = 6
)

const questionInstructions = `Questions matter most. Ask 1 to 3, most useful first, about what the names leave open and a later answer depends on. Good questions are: which of several versions, copies or formats to use, and for what; what a folder with an unclear or personal name is for; what loose files are for; which of several similar places new things belong in; which work is active and which is finished; what to leave out unless they ask for it. Never ask about contents or counts, or about something a name already says. Use "questions":[] only when every name is plain.
Speak to the owner as "you". Name the items in the question. Limit question to 100 characters and context to 140. "about" lists every top-level item the answer applies to, at most 6. Each question is about different items.
Give 2 or 3 "choices" that are different, likely answers. Leave out answers such as "ask me", "it depends" or "something else". The owner can always say those. Use "choices":[] when you can't think of likely answers. Write guidance as a rule for you, under 130 characters, that names the item and what to use it for, like "Use Item A for signed copies, even if Item B has a newer one." Do not begin it with move, rename, delete, send or share. "example" is a short request the owner could type later that this answer settles, under 80 characters, like "Which contract is the signed one?"
Only if one answer would still leave a later request unclear, add to that choice "follow_up":{"question":"...","context":"...","choices":[{"label":"...","guidance":"..."}],"example":"..."}. Most need none.`

// DocumentsQuestion asks the owner what the names cannot say. Its wording is
// the model's. What it is about is decided by approved names alone.
type DocumentsQuestion struct {
	Section  string   `json:"section"`
	About    []string `json:"about"`
	Question string   `json:"question"`
	Context  string   `json:"context,omitempty"`
	// Choices can be empty. The owner can always answer in their own words, or
	// say to ask each time.
	Choices []DocumentsAnswer `json:"choices,omitempty"`
	// Example is a request this answer settles, to try once it is saved.
	Example string `json:"example,omitempty"`
	// Changed says why a settled matter is asked again. Only the host sets it.
	Changed string `json:"changed,omitempty"`
}

// DocumentsAnswer is one choice. Guidance is only a suggestion until the
// owner saves a guide that contains it.
type DocumentsAnswer struct {
	Label    string             `json:"label"`
	Guidance string             `json:"guidance"`
	FollowUp *DocumentsQuestion `json:"follow_up,omitempty"`
}

// DocumentsEvidence is what was approved when a question was asked, kept to
// tell changed evidence from a reworded question. It holds digests and kinds
// of file, never a second list of names.
type DocumentsEvidence struct {
	Known []string            `json:"known,omitempty"`
	Kinds map[string][]string `json:"kinds,omitempty"`
}

// answerDefers finds a choice that is no answer. The owner can always say it.
var answerDefers = regexp.MustCompile(`(?i)^(?:(?:please )?ask (?:me|first|each)|it depends|depends|other|something else|neither|none of|not sure|unsure|i don['’]t know|let me)\b`)

func boundedLine(text string, limit int) bool {
	return adviceLine(text, limit*utf8.UTFMax) && utf8.RuneCountInString(text) <= limit
}

func quotedNames(names []string) string {
	quoted := make([]string, len(names))
	for i, name := range names {
		quoted[i] = "“" + name + "”"
	}
	if last := len(quoted) - 1; last > 0 {
		return strings.Join(quoted[:last], ", ") + " and " + quoted[last]
	}
	return strings.Join(quoted, "")
}

// Valid checks the shape alone, for a question that comes back from the page.
func (q DocumentsQuestion) Valid() bool { return q.valid(true) }

func (q DocumentsQuestion) valid(first bool) bool {
	if !sectionTitle(q.Section) || !boundedLine(q.Question, maxQuestionRunes) || (q.Context != "" && !boundedLine(q.Context, maxContextRunes)) ||
		(q.Example != "" && !boundedLine(q.Example, maxLabelRunes)) || len(q.About) == 0 || len(q.About) > maxAbout || len(q.Choices) > maxAnswers {
		return false
	}
	for i, name := range q.About {
		if !safeLookName(name) || sharedNames(q.About[:i], []string{name}) > 0 {
			return false
		}
	}
	for i, a := range q.Choices {
		if !a.valid(q.Choices[:i]) || (a.FollowUp != nil && (!first || !a.FollowUp.valid(false))) {
			return false
		}
	}
	return true
}

// valid checks one choice against the ones offered before it.
func (a DocumentsAnswer) valid(before []DocumentsAnswer) bool {
	return boundedLine(a.Label, maxLabelRunes) && boundedLine(a.Guidance, maxAnswerRunes) && !guideChange.MatchString(a.Guidance) &&
		!slices.ContainsFunc(before, func(b DocumentsAnswer) bool {
			return strings.EqualFold(a.Label, b.Label) || strings.EqualFold(a.Guidance, b.Guidance)
		})
}

// sectionTitle accepts any title the guide itself accepts. It names where an
// answer lives and is never shown to a model.
func sectionTitle(title string) bool {
	return title != "" && title == strings.TrimSpace(title) && utf8.RuneCountInString(title) <= maxQuestionRunes &&
		!strings.ContainsFunc(title, unicode.IsControl)
}

// MentionedIn reports whether guidance already says something about one of the
// items of this guess.
func (s DocumentsGuideSection) MentionedIn(text string) bool {
	return slices.ContainsFunc(s.Names, func(name string) bool { return mentionsFolder(text, name) })
}

// DefersGuidance reports whether saved guidance leaves a decision open, with or
// without the names it opens with. "Confirm which one is final" does, whatever
// stands beside it. "Check with me before sending" only does on its own. Being
// asked each time is a decision.
func DefersGuidance(text string) bool {
	if _, rest, ok := strings.Cut(text, " — "); ok {
		text = rest
	}
	decided := false
	for _, line := range sentenceEnd.Split(text, -1) {
		line = strings.TrimSpace(line)
		switch {
		case line == "":
		case askEachTime.MatchString(line) || !guideDefers.MatchString(line):
			decided = true
		case openChoice.MatchString(line):
			return true
		}
	}
	return !decided
}

var (
	sentenceEnd = regexp.MustCompile(`[.!?]+(?:\s+|$)`)
	askEachTime = regexp.MustCompile(`(?i)^(?:(?:please|always) )?ask me (?:each|every) time\b`)
	openChoice  = regexp.MustCompile(`(?i)\b(?:which|whether)\b`)
)

// SettledIn reports whether guidance still answers a question, whatever its
// section is called now. Naming one of several items is not enough.
func (q DocumentsQuestion) SettledIn(text string) bool {
	named := 0
	for _, name := range q.About {
		if mentionsFolder(text, name) {
			named++
		}
	}
	return named > 1 || named == 1 && len(q.About) == 1
}

func sharedNames(a, b []string) int {
	shared := 0
	for i, name := range a {
		same := func(other string) bool { return strings.EqualFold(name, other) }
		if !slices.ContainsFunc(a[:i], same) && slices.ContainsFunc(b, same) {
			shared++
		}
	}
	return shared
}

// SameDocumentsMatter reports whether two questions are about the same items.
// Wording, order, titles and answers take no part, so a paraphrase or a newer
// version number is still the same matter.
func SameDocumentsMatter(a, b []string) bool {
	shared := sharedNames(a, b)
	return shared > 1 || shared == 1 && len(a) == 1 && len(b) == 1
}

// WithinDocumentsMatter reports whether a question is only about items that an
// earlier one covered.
func WithinDocumentsMatter(names, earlier []string) bool {
	return len(names) > 0 && sharedNames(names, earlier) == len(names)
}

func knownName(name string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(name)))
	return hex.EncodeToString(sum[:6])
}

var fileKinds = func() map[string]string {
	kinds := map[string]string{}
	for kind, extensions := range map[string]string{
		"audio":    "wav wave mp3 aif aiff flac m4a ogg",
		"video":    "mp4 mov m4v mkv avi webm",
		"image":    "png jpg jpeg heic gif tif tiff webp svg psd",
		"document": "pdf doc docx txt md rtf pages odt",
		"sheet":    "xls xlsx csv numbers ods",
		"slides":   "ppt pptx key odp",
	} {
		for _, extension := range strings.Fields(extensions) {
			kinds["."+extension] = kind
		}
	}
	return kinds
}()

// evidence describes exactly what the owner approved for one review.
func (in documentsNamesInput) evidence(inside []documentsFolderContext) DocumentsEvidence {
	e := DocumentsEvidence{Kinds: map[string][]string{}}
	for _, name := range slices.Concat(in.Folders, in.Files) {
		e.Known = append(e.Known, knownName(name))
	}
	for _, group := range inside {
		var kinds []string
		for _, name := range group.Filenames {
			extension := strings.ToLower(path.Ext(name))
			kind := fileKinds[extension]
			if kind == "" && boundedLine(extension, maxLabelRunes) {
				kind = extension
			}
			if kind != "" && !slices.Contains(kinds, kind) {
				kinds = append(kinds, kind)
			}
		}
		if len(kinds) > 0 {
			slices.Sort(kinds)
			e.Kinds[group.Folder] = kinds
		}
	}
	return e
}

// Valid checks evidence that comes back from the page.
func (e DocumentsEvidence) Valid() bool {
	if len(e.Known) > maxReviewNames || len(e.Kinds) > maxReviewNames {
		return false
	}
	for _, known := range e.Known {
		if _, err := hex.DecodeString(known); err != nil || len(known) != 12 {
			return false
		}
	}
	for name, kinds := range e.Kinds {
		if !safeLookName(name) || len(kinds) > maxInsideNames ||
			slices.ContainsFunc(kinds, func(kind string) bool { return !boundedLine(kind, maxLabelRunes) }) {
			return false
		}
	}
	return true
}

func (e DocumentsEvidence) kindsOf(name string) []string {
	for key, kinds := range e.Kinds {
		if strings.EqualFold(key, name) {
			return kinds
		}
	}
	return nil
}

// For keeps only what one matter needs.
func (e DocumentsEvidence) For(names []string) DocumentsEvidence {
	kept := DocumentsEvidence{Known: e.Known}
	for _, name := range names {
		if kinds := e.kindsOf(name); len(kinds) > 0 {
			if kept.Kinds == nil {
				kept.Kinds = map[string][]string{}
			}
			kept.Kinds[name] = kinds
		}
	}
	return kept
}

// Changed names the item whose evidence genuinely invalidates an answer given
// on earlier evidence: a candidate the owner had not approved then, or one
// that held one kind of file and now holds entirely another. A listing the
// owner chose to share less of proves nothing.
func (e DocumentsEvidence) Changed(names []string, earlier DocumentsEvidence) (name string, candidate bool) {
	for _, name := range names {
		if !slices.Contains(earlier.Known, knownName(name)) {
			return name, true
		}
		now, then := e.kindsOf(name), earlier.kindsOf(name)
		if len(now) > 0 && len(then) > 0 && !slices.ContainsFunc(now, func(kind string) bool { return slices.Contains(then, kind) }) {
			return name, false
		}
	}
	return "", false
}

type questionReply struct {
	Section  string   `json:"section"`
	About    []string `json:"about"`
	Question string   `json:"question"`
	Context  string   `json:"context"`
	Example  string   `json:"example"`
	Choices  []struct {
		Label    string          `json:"label"`
		Guidance string          `json:"guidance"`
		FollowUp json.RawMessage `json:"follow_up"`
	} `json:"choices"`
}

// Every part of a question is optional to the guide. Drop what the approved
// names do not support, and the question with it when it is about none of them.
func (in documentsNamesInput) questions(raw json.RawMessage) []DocumentsQuestion {
	var replies []json.RawMessage
	if json.Unmarshal(raw, &replies) != nil {
		return nil
	}
	var kept []DocumentsQuestion
	for _, reply := range replies {
		q := in.question(reply, nil)
		if q == nil || slices.ContainsFunc(kept, func(other DocumentsQuestion) bool {
			return strings.EqualFold(other.Question, q.Question) || SameDocumentsMatter(other.About, q.About) || WithinDocumentsMatter(q.About, other.About)
		}) {
			continue
		}
		kept = append(kept, *q)
	}
	return kept
}

// subject is the approved items a question is about: the ones the model
// listed, or else the ones its own words name.
func (in documentsNamesInput) subject(reply questionReply) []string {
	var about []string
	add := func(name string) {
		if len(about) < maxAbout && sharedNames(about, []string{name}) == 0 {
			about = append(about, name)
		}
	}
	all := slices.Concat(in.Folders, in.Files)
	for _, name := range reply.About {
		if slices.Contains(all, name) {
			add(name)
		}
	}
	if len(about) > 0 {
		return about
	}
	words := reply.Question + " " + reply.Context
	for _, c := range reply.Choices {
		words += " " + c.Label + " " + c.Guidance
	}
	for _, name := range all {
		if mentionsFolder(words, name) {
			add(name)
		}
	}
	return about
}

// A follow-up is about the same items, in the same section, as the question it
// hangs on.
func (in documentsNamesInput) question(raw json.RawMessage, parent *DocumentsQuestion) *DocumentsQuestion {
	var reply questionReply
	if len(raw) == 0 || json.Unmarshal(raw, &reply) != nil {
		return nil
	}
	q := &DocumentsQuestion{Question: reply.Question, Context: reply.Context, Example: reply.Example}
	if parent != nil {
		q.Section, q.About = parent.Section, parent.About
	} else {
		q.Section, q.About = reply.Section, in.subject(reply)
		if !plainTitle(q.Section) && len(q.About) > 0 {
			q.Section = titleFrom(q.About[0])
		}
	}
	if !boundedLine(q.Context, maxContextRunes) {
		q.Context = ""
	}
	if !boundedLine(q.Example, maxLabelRunes) || guideChange.MatchString(q.Example) {
		q.Example = ""
	}
	// "Which one is current?" says nothing on its own. Name what it is about.
	if parent == nil && !slices.ContainsFunc(q.About, func(name string) bool { return mentionsFolder(q.Question+" "+q.Context, name) }) {
		if named := strings.TrimSpace("About " + quotedNames(q.About) + ". " + q.Context); boundedLine(named, maxContextRunes) {
			q.Context = named
		}
	}
	var followUps []json.RawMessage
	for _, c := range reply.Choices {
		a := DocumentsAnswer{Label: strings.TrimRight(c.Label, ". "), Guidance: c.Guidance}
		if len(q.Choices) == maxAnswers || !a.valid(q.Choices) || answerDefers.MatchString(a.Label) || guideDefers.MatchString(a.Guidance) {
			continue
		}
		q.Choices = append(q.Choices, a)
		followUps = append(followUps, c.FollowUp)
	}
	if !q.valid(parent == nil) || parent != nil && len(q.Choices) == 0 {
		return nil
	}
	if parent == nil {
		for i, raw := range followUps {
			q.Choices[i].FollowUp = in.question(raw, q)
		}
	}
	return q
}

// titleFrom makes a plain section title out of a name such as "Lease.pdf".
func titleFrom(name string) string {
	if extension := path.Ext(name); fileKinds[strings.ToLower(extension)] != "" {
		name = strings.TrimSuffix(name, extension)
	}
	title := strings.Join(strings.FieldsFunc(name, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
	}), " ")
	if !plainTitle(title) {
		return "Other items"
	}
	return title
}
