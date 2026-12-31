package folderagent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"path"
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
)

const questionInstructions = `
Use "questions" for what the names cannot settle. Ask when two or three top-level items could serve the same purpose and a later request would go wrong with the wrong one. Two items that hold versions or copies of the same work always need a question about which one to use and for what. The section guidance for those items stays neutral: say to ask which one, never pick. Do not ask when the items have different purposes, and never ask about contents or counts. Use "questions":[] when no items compete.
Ask at most 3, most useful first. Each choice is a different top-level item. Limit question to 100 characters and context to 140. Write each choice's guidance as a rule for a future assistant that names the item and the purpose, under 130 characters, like "Use Item A for signed copies, even if Item B has a newer one." Do not begin it with move, rename, delete, send or share.
Only if an answer would still leave a later request unclear, add to that choice "follow_up":{"question":"...","context":"...","choices":[{"label":"short answer","name":"exact top-level name","guidance":"..."}]}. Most need none.`

// DocumentsQuestion asks the owner to choose between approved names. Its
// wording is the model's. What it settles is decided by the names alone.
type DocumentsQuestion struct {
	Section  string            `json:"section"`
	Question string            `json:"question"`
	Context  string            `json:"context,omitempty"`
	Choices  []DocumentsAnswer `json:"choices"`
	// Changed says why a settled matter is asked again. Only the host sets it.
	Changed string `json:"changed,omitempty"`
}

// DocumentsAnswer is one choice. Guidance is only a suggestion until the
// owner saves a guide that contains it.
type DocumentsAnswer struct {
	Name     string             `json:"name"`
	Label    string             `json:"label,omitempty"`
	Clue     string             `json:"clue,omitempty"`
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

// askBefore is guidance that takes no side.
func askBefore(names []string) string {
	line := "Ask me before using " + names[0] + "."
	if last := len(names) - 1; last > 0 {
		line = "Ask me before choosing between " + strings.Join(names[:last], ", ") + " and " + names[last] + "."
	}
	if !boundedLine(line, 240) {
		return "Ask me which of these to use."
	}
	return line
}

func boundedLine(text string, limit int) bool {
	return adviceLine(text, limit*utf8.UTFMax) && utf8.RuneCountInString(text) <= limit
}

func (a DocumentsAnswer) caption() string {
	if a.Label != "" {
		return a.Label
	}
	return a.Name
}

// Valid checks the shape alone, for a question that comes back from the page.
// A follow-up may offer two answers about one item. A question may not: its
// distinct names are its identity.
func (q DocumentsQuestion) Valid() bool { return q.valid(true) }

func (q DocumentsQuestion) valid(first bool) bool {
	if !sectionTitle(q.Section) || !boundedLine(q.Question, maxQuestionRunes) ||
		(q.Context != "" && !boundedLine(q.Context, maxContextRunes)) || len(q.Choices) < 2 || len(q.Choices) > maxAnswers {
		return false
	}
	for i, a := range q.Choices {
		if !a.valid(q.Choices[:i], first) || (a.FollowUp != nil && (!first || !a.FollowUp.valid(false))) {
			return false
		}
	}
	return true
}

// valid checks one choice against the ones offered before it.
func (a DocumentsAnswer) valid(before []DocumentsAnswer, first bool) bool {
	return safeLookName(a.Name) && (a.Label == "" || boundedLine(a.Label, maxLabelRunes)) && (a.Clue == "" || safeLookName(a.Clue)) &&
		boundedLine(a.Guidance, maxAnswerRunes) && !guideChange.MatchString(a.Guidance) &&
		!slices.ContainsFunc(before, func(b DocumentsAnswer) bool {
			return strings.EqualFold(a.caption(), b.caption()) || strings.EqualFold(a.Guidance, b.Guidance) || (first && strings.EqualFold(a.Name, b.Name))
		})
}

// sectionTitle accepts any title the guide itself accepts. It names where an
// answer lives and is never shown to a model.
func sectionTitle(title string) bool {
	return title != "" && title == strings.TrimSpace(title) && utf8.RuneCountInString(title) <= maxQuestionRunes &&
		!strings.ContainsFunc(title, unicode.IsControl)
}

// SettledIn reports whether guidance still decides between the items of a
// question, whatever its section is called now.
func (q DocumentsQuestion) SettledIn(text string) bool {
	named := 0
	for i, name := range q.Names() {
		if !slices.Contains(q.Names()[:i], name) && mentionsFolder(text, name) {
			named++
		}
	}
	return named > 1
}

// Names are the items a question asks the owner to choose between.
func (q DocumentsQuestion) Names() []string {
	names := make([]string, 0, len(q.Choices))
	for _, a := range q.Choices {
		names = append(names, a.Name)
	}
	return names
}

// SameDocumentsMatter reports whether two questions ask the owner to decide
// between the same items. Wording, order, titles and clues take no part, so a
// paraphrase or a newer version number is still the same matter.
func SameDocumentsMatter(a, b []string) bool {
	shared := 0
	for i, name := range a {
		same := func(other string) bool { return strings.EqualFold(name, other) }
		if !slices.ContainsFunc(a[:i], same) && slices.ContainsFunc(b, same) {
			shared++
		}
	}
	return shared > 1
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
	Section  string `json:"section"`
	Question string `json:"question"`
	Context  string `json:"context"`
	Choices  []struct {
		Name     string          `json:"name"`
		Label    string          `json:"label"`
		Clue     string          `json:"clue"`
		Guidance string          `json:"guidance"`
		FollowUp json.RawMessage `json:"follow_up"`
	} `json:"choices"`
}

// Every part of a question is optional to the guide. Drop what the approved
// names do not support, and the question with it when no real choice is left.
func (in documentsNamesInput) questions(raw json.RawMessage, sections []DocumentsGuideSection, inside []documentsFolderContext) []DocumentsQuestion {
	var replies []json.RawMessage
	if json.Unmarshal(raw, &replies) != nil {
		return nil
	}
	var kept []DocumentsQuestion
	for _, reply := range replies {
		q := in.question(reply, "", sections, inside)
		if q == nil || slices.ContainsFunc(kept, func(other DocumentsQuestion) bool {
			return strings.EqualFold(other.Question, q.Question) || SameDocumentsMatter(other.Names(), q.Names())
		}) {
			continue
		}
		kept = append(kept, *q)
	}
	return kept
}

// keepUnsettled puts the items of each question in one section and replaces its
// guidance with a neutral line. The model may have written its own guess there,
// and a question the owner skips must never save one.
func keepUnsettled(sections []DocumentsGuideSection, questions []DocumentsQuestion) []DocumentsGuideSection {
	contested := map[string][]string{}
	claimed := map[string]bool{} // an item stays with the first question about it
	for i := range questions {
		q := &questions[i]
		at := slices.IndexFunc(sections, func(s DocumentsGuideSection) bool { return s.Title == q.Section })
		if at < 0 {
			// An earlier question took this section's items. A choice need not be
			// in any section, but the one that tied it to this section still is.
			at = slices.IndexFunc(sections, func(s DocumentsGuideSection) bool {
				return slices.ContainsFunc(q.Names(), func(name string) bool { return slices.Contains(s.Names, name) })
			})
		}
		if at < 0 {
			continue
		}
		home := sections[at]
		alone := len(home.Names) == 1 && strings.EqualFold(home.Title, home.Names[0])
		for _, name := range q.Names() {
			taken := claimed[name]
			claimed[name] = true
			if taken {
				continue
			}
			if !slices.Contains(home.Names, name) {
				home.Names = append(slices.Clone(home.Names), name)
			}
			for j, s := range sections {
				if j != at && slices.Contains(s.Names, name) {
					sections[j].Names = slices.DeleteFunc(slices.Clone(s.Names), func(n string) bool { return n == name })
					// An emptied section leaves its evidence behind.
					if both := home.Observation + " " + s.Observation; len(sections[j].Names) == 0 && adviceLine(both, 960) {
						home.Observation = both
					}
					// What it says about the item was a guess too.
					if mentionsFolder(s.Guidance, name) && len(sections[j].Names) > 0 {
						sections[j].Guidance = askBefore(sections[j].Names)
					}
				}
			}
		}
		for _, name := range q.Names() {
			if !slices.Contains(contested[home.Title], name) {
				contested[home.Title] = append(contested[home.Title], name)
			}
		}
		if title := home.Names[0] + " and " + home.Names[len(home.Names)-1]; alone && len(home.Names) == 2 && boundedLine(title, maxQuestionRunes) && guideTitle.MatchString(title) {
			contested[title] = contested[home.Title]
			for j := range questions {
				if questions[j].Section == home.Title {
					questions[j].Section = title
				}
			}
			home.Title = title
		}
		q.Section = home.Title
		home.Guidance = askBefore(contested[home.Title])
		sections[at] = home
		sections = slices.DeleteFunc(sections, func(s DocumentsGuideSection) bool { return len(s.Names) == 0 })
	}
	for i := range questions {
		for j := range questions[i].Choices {
			if next := questions[i].Choices[j].FollowUp; next != nil {
				next.Section = questions[i].Section
			}
		}
	}
	return sections
}

// A follow-up passes the section of the question it hangs on.
func (in documentsNamesInput) question(raw json.RawMessage, section string, sections []DocumentsGuideSection, inside []documentsFolderContext) *DocumentsQuestion {
	var reply questionReply
	if len(raw) == 0 || json.Unmarshal(raw, &reply) != nil {
		return nil
	}
	first := section == ""
	q := &DocumentsQuestion{Section: section, Question: reply.Question, Context: reply.Context}
	if !boundedLine(q.Context, maxContextRunes) {
		q.Context = ""
	}
	var followUps []json.RawMessage
	for _, c := range reply.Choices {
		if len(q.Choices) == maxAnswers {
			break
		}
		if !slices.Contains(in.Folders, c.Name) && !slices.Contains(in.Files, c.Name) {
			continue
		}
		a := DocumentsAnswer{Name: c.Name, Label: c.Label, Clue: c.Clue, Guidance: c.Guidance}
		// The names are the choices. Only a follow-up has answers of its own.
		if first || !boundedLine(a.Label, maxLabelRunes) || a.Label == a.Name {
			a.Label = ""
		}
		if !slices.ContainsFunc(inside, func(group documentsFolderContext) bool {
			return group.Folder == a.Name && (slices.Contains(group.Filenames, a.Clue) || slices.Contains(group.Subfolders, a.Clue))
		}) {
			a.Clue = ""
		}
		// A rule that does not say which item it means is no use in a chat.
		if a.Guidance != "" && !guideChange.MatchString(a.Guidance) && !mentionsFolder(a.Guidance, a.Name) {
			a.Guidance = a.Name + ": " + a.Guidance
		}
		if a.valid(q.Choices, first) {
			q.Choices = append(q.Choices, a)
			followUps = append(followUps, c.FollowUp)
		}
	}
	// The question has to be about an item in the section it would change.
	for _, s := range sections {
		if first && (q.Section == "" || strings.EqualFold(s.Title, reply.Section)) &&
			slices.ContainsFunc(q.Choices, func(a DocumentsAnswer) bool { return slices.Contains(s.Names, a.Name) }) {
			q.Section = s.Title
		}
	}
	if !q.valid(first) {
		return nil
	}
	if first {
		for i, raw := range followUps {
			q.Choices[i].FollowUp = in.question(raw, q.Section, sections, inside)
		}
	}
	return q
}
