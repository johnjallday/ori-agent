package folderagent

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

var mixNames = documentsNamesInput{Folders: []string{"Prints", "Exports", "Receipts", "Archive"}, Files: []string{"Mix log.md"}}

var mixClues = []documentsFolderContext{
	{Folder: "Prints", Filenames: []string{"Harbor v6.wav"}},
	{Folder: "Exports", Filenames: []string{"Harbor v7.wav"}, Subfolders: []string{"Stems"}},
}

const mixQuestion = `{"section":"Client mixes","about":["Prints","Exports"],"question":"Which folder holds client-ready mixes?","context":"Harbor is in Prints and in Exports.","choices":[
	{"label":"Prints","guidance":"Use Prints for client-ready mixes, even if Exports has a newer one."},
	{"label":"Exports","guidance":"Use Exports for client-ready mixes, even if Prints has another one."}],"example":"Which Harbor mix is ready?"}`

const receiptsQuestion = `{"section":"Records","about":["Receipts"],"question":"Is Receipts for your own spending or for clients?","choices":[{"label":"My own","guidance":"Use Receipts for your own spending."}]}`

func mixReply(questions string) string {
	return `{"overview":"These names suggest music work.","sections":[
		{"title":"Old work","names":["Archive"],"observation":"Archive suggests finished work.","guidance":"Leave Archive out unless asked for old work."}],"questions":` + questions + `}`
}

func asked(t *testing.T, questions string) []DocumentsQuestion {
	t.Helper()
	g := mixNames.parseGuide(mixReply(questions), mixClues)
	if g == nil || len(g.Sections) == 0 {
		t.Fatal("a question cost the draft: ", questions)
	}
	return g.Questions
}

func TestDocumentsQuestionsAreAboutApprovedNames(t *testing.T) {
	got := asked(t, `[`+mixQuestion+`,`+receiptsQuestion+`]`)
	if len(got) != 2 || got[0].Section != "Client mixes" || got[0].Example != "Which Harbor mix is ready?" || len(got[0].Choices) != 2 || !got[0].Valid() {
		t.Fatal(got)
	}
	// A manager may ask about one item, not only which of two to use.
	if !slices.Equal(got[1].About, []string{"Receipts"}) || len(got[1].Choices) != 1 || !got[1].Valid() {
		t.Fatal(got[1])
	}
	for name, questions := range map[string]string{
		"none":                      `[]`,
		"missing":                   `null`,
		"text instead of a list":    `"Which folder?"`,
		"text entries":              `["Which folder?"]`,
		"markup":                    `[` + strings.Replace(mixQuestion, `Which folder holds client-ready mixes?`, `<b>Which?</b>`, 1) + `]`,
		"no question":               `[` + strings.Replace(mixQuestion, `Which folder holds client-ready mixes?`, ``, 1) + `]`,
		"about nothing approved":    `[{"section":"Taxes","about":["Left out"],"question":"What is Left out for?","choices":[]}]`,
		"about a nested name alone": `[{"section":"Stems","about":["Stems"],"question":"What are Stems for?","choices":[]}]`,
	} {
		if got := asked(t, questions); len(got) != 0 {
			t.Errorf("%s: kept %+v", name, got)
		}
	}
}

// The owner can always answer in their own words, so a poor choice costs only
// itself. The question stays.
func TestDocumentsQuestionsKeepOnlyRealChoices(t *testing.T) {
	replace := func(old, next string) string { return `[` + strings.Replace(mixQuestion, old, next, 1) + `]` }
	second := `Use Exports for client-ready mixes, even if Prints has another one.`
	for name, questions := range map[string]string{
		"an answer that acts":        replace(second, `Send the mix in Exports.`),
		"answers that agree":         replace(second, `Use Prints for client-ready mixes, even if Exports has a newer one.`),
		"the same label twice":       replace(`"label":"Exports"`, `"label":"Prints"`),
		"an answer that only defers": replace(second, `Confirm which mix is approved.`),
		"no answer at all":           replace(`"label":"Exports"`, `"label":"It depends"`),
		"ask me, which Ori adds":     replace(`"label":"Exports"`, `"label":"Ask me each time"`),
	} {
		if got := asked(t, questions); len(got) != 1 || len(got[0].Choices) != 1 || got[0].Choices[0].Label != "Prints" {
			t.Errorf("%s: %+v", name, got)
		}
	}
	open := asked(t, `[{"section":"Client mixes","about":["Prints"],"question":"What do you use Prints for?","choices":[]}]`)
	if len(open) != 1 || len(open[0].Choices) != 0 || !open[0].Valid() {
		t.Fatal("dropped an open question", open)
	}
	fourth := strings.Replace(mixQuestion, `"choices":[`, `"choices":[{"label":"Both","guidance":"Use Prints and Exports alike."},{"label":"The newest","guidance":"Use the newest mix in either folder."},`, 1)
	if got := asked(t, `[`+fourth+`]`); len(got) != 1 || len(got[0].Choices) != 3 {
		t.Fatal(got)
	}
}

func TestDocumentsQuestionsRepairOnlyWhatTheHostKnows(t *testing.T) {
	// Names the model left out of the list are read from its own words.
	got := asked(t, `[`+strings.Replace(mixQuestion, `"about":["Prints","Exports"]`, `"about":["Stems"]`, 1)+`]`)
	if len(got) != 1 || !slices.Equal(got[0].About, []string{"Prints", "Exports"}) {
		t.Fatal(got)
	}
	// A question that names nothing says what it is about.
	got = asked(t, `[{"section":"a/b","about":["Mix log.md"],"question":"Is this one still in use?"}]`)
	if len(got) != 1 || got[0].Context != "About “Mix log.md”." || got[0].Section != "Mix log" {
		t.Fatal(got)
	}
	// An invented item is left out. The rest of the question is still real.
	got = asked(t, `[`+strings.Replace(mixQuestion, `"about":[`, `"about":["Invented",`, 1)+`]`)
	if len(got) != 1 || !slices.Equal(got[0].About, []string{"Prints", "Exports"}) {
		t.Fatal(got)
	}
	if got = asked(t, `[`+strings.Replace(mixQuestion, `Which Harbor mix is ready?`, `Send Harbor to the client`, 1)+`]`); got[0].Example != "" {
		t.Fatal("suggested a request that acts", got)
	}
	for name, want := range map[string]string{"Lease.pdf": "Lease", "2026_taxes (old)": "2026 taxes old", "???": "Other items"} {
		if got := titleFrom(name); got != want {
			t.Errorf("title of %q: %q", name, got)
		}
	}
}

func TestDocumentsQuestionsFollowOneAnswer(t *testing.T) {
	follow := `,"follow_up":{"question":"What if Prints has no mix of a song?","choices":[{"label":"Say so","guidance":"Say so when Prints has no mix of a song."},{"label":"Use the newest export","guidance":"Use the newest mix in Exports when Prints has none."}]}}`
	with := strings.Replace(mixQuestion, `has a newer one."}`, `has a newer one."`+follow, 1)
	got := asked(t, `[`+with+`]`)
	if len(got) != 1 || got[0].Choices[0].FollowUp == nil || got[0].Choices[1].FollowUp != nil {
		t.Fatal(got)
	}
	next := got[0].Choices[0].FollowUp
	if next.Section != "Client mixes" || !slices.Equal(next.About, got[0].About) || len(next.Choices) != 2 || !got[0].Valid() {
		t.Fatal(next)
	}
	// An unusable follow-up leaves its question.
	for _, bad := range []string{`{"question":"Anything else?","choices":[]}`, `"none"`, `null`, `{}`} {
		broken := strings.Replace(mixQuestion, `has a newer one."}`, `has a newer one.","follow_up":`+bad+`}`, 1)
		if got = asked(t, `[`+broken+`]`); len(got) != 1 || got[0].Choices[0].FollowUp != nil {
			t.Fatal(bad, got)
		}
	}
	// A third level is never asked.
	deep := got[0]
	inner := *next
	inner.Choices = slices.Clone(next.Choices)
	inner.Choices[0].FollowUp = next
	deep.Choices = slices.Clone(deep.Choices)
	deep.Choices[0].FollowUp = &inner
	if deep.Valid() {
		t.Fatal("accepted a nested follow-up")
	}
}

func TestDocumentsMatterIgnoresWording(t *testing.T) {
	reworded := strings.NewReplacer(
		"Which folder holds client-ready mixes?", "Where do approved mixes live?",
		"Harbor is in Prints and in Exports.", "Two versions of Harbor.",
		`"section":"Client mixes"`, `"section":"Records"`,
	).Replace(mixQuestion)
	if got := asked(t, `[`+mixQuestion+`,`+reworded+`]`); len(got) != 1 {
		t.Fatal("asked a paraphrase twice", got)
	}
	// A narrower question about an item of the first adds nothing.
	if got := asked(t, `[`+mixQuestion+`,{"section":"Prints","about":["Prints"],"question":"What are Prints?"}]`); len(got) != 1 {
		t.Fatal(got)
	}
	for _, c := range []struct {
		a, b []string
		same bool
	}{
		{[]string{"Prints", "Exports"}, []string{"exports", "Prints"}, true},
		{[]string{"Prints", "Exports"}, []string{"Prints", "Exports", "Archive"}, true},
		{[]string{"Prints", "Exports"}, []string{"Prints", "Archive"}, false},
		{[]string{"Prints"}, []string{"prints"}, true},
		{[]string{"Prints"}, []string{"Prints", "Exports"}, false},
		{nil, nil, false},
	} {
		if SameDocumentsMatter(c.a, c.b) != c.same || SameDocumentsMatter(c.b, c.a) != c.same {
			t.Error(c)
		}
	}
	other := strings.Replace(receiptsQuestion, `"about":["Receipts"]`, `"about":["Prints","Receipts"]`, 1)
	if got := asked(t, `[`+mixQuestion+`,`+other+`]`); len(got) != 2 {
		t.Fatal("dropped a different matter", got)
	}
}

func TestDocumentsEvidenceChangesOnlyWhenItMatters(t *testing.T) {
	names := []string{"Prints", "Exports"}
	was := mixNames.evidence(mixClues).For(names)
	clues := func(prints ...string) []documentsFolderContext {
		return []documentsFolderContext{{Folder: "Prints", Filenames: prints}, mixClues[1]}
	}
	for _, c := range []struct {
		name    string
		in      documentsNamesInput
		inside  []documentsFolderContext
		offered []string
		want    string
	}{
		{"nothing", mixNames, mixClues, names, ""},
		{"a newer version", mixNames, clues("Harbor v6.wav", "Harbor v8.wav"), names, ""},
		{"another audio format", mixNames, clues("Harbor v8.mp3"), names, ""},
		{"no clues shared this time", mixNames, nil, names, ""},
		{"fewer names", documentsNamesInput{Folders: names}, mixClues, names, ""},
		{"an unrelated new folder", documentsNamesInput{Folders: append(slices.Clone(mixNames.Folders), "Taxes")}, mixClues, names, ""},
		{"a new candidate", documentsNamesInput{Folders: append(slices.Clone(mixNames.Folders), "Finals")}, mixClues, []string{"Prints", "Exports", "Finals"}, "Finals"},
		{"an old name now offered", mixNames, mixClues, []string{"Prints", "Exports", "Archive"}, ""},
		{"another kind of file", mixNames, clues("Budget.xlsx"), names, "Prints"},
	} {
		if got, fresh := c.in.evidence(c.inside).Changed(c.offered, was); got != c.want || fresh != (c.want == "Finals") {
			t.Errorf("%s: changed = %q (new %v), want %q", c.name, got, fresh, c.want)
		}
	}
	raw, _ := json.Marshal(was)
	if !was.Valid() || strings.Contains(string(raw), "Receipts") || strings.Contains(string(raw), "Harbor") {
		t.Fatalf("evidence keeps a list of names: %s", raw)
	}
	if (DocumentsEvidence{Known: []string{"Receipts"}}).Valid() || (DocumentsEvidence{Kinds: map[string][]string{"../x": {"audio"}}}).Valid() {
		t.Fatal("accepted unsafe evidence")
	}
}

func section(title, guidance string, names ...string) DocumentsGuideSection {
	return DocumentsGuideSection{Title: title, Names: names, Observation: names[0] + " is one of the names.", Guidance: guidance}
}

func guideOf(t *testing.T, questions string, sections ...DocumentsGuideSection) *DocumentsGuide {
	t.Helper()
	raw, _ := json.Marshal(sections)
	g := mixNames.parseGuide(`{"overview":"Music work.","sections":`+string(raw)+`,"questions":`+questions+`}`, mixClues)
	if g == nil {
		t.Fatal("no guide")
	}
	return g
}

func titles(g *DocumentsGuide) (list []string) {
	for _, s := range g.Sections {
		list = append(list, s.Title)
	}
	return list
}

// Models often write the answer they expect next to the question. Skipping the
// question must never leave that guess behind.
func TestDocumentsGuideMakesNoGuessAboutAnOpenQuestion(t *testing.T) {
	g := guideOf(t, `[`+mixQuestion+`]`,
		section("Newest work", "Use this for the newest version.", "Exports"),
		section("Paperwork", "Use Exports first.", "Receipts", "Exports"),
		section("Reference", "Treat these as finished work.", "Archive", "Prints"),
		section("Money", "Look in Receipts for tax papers.", "Receipts"))
	if !slices.Equal(titles(g), []string{"Reference", "Money"}) || !slices.Equal(g.Sections[0].Names, []string{"Archive"}) {
		t.Fatalf("%+v", g.Sections)
	}
}

// "Confirm which mix is approved" is what a model writes when it does not
// know. It is a question, never something the manager learned.
func TestDocumentsGuideAsksInsteadOfDeferring(t *testing.T) {
	g := guideOf(t, `[]`,
		section("Client mixes", "Confirm which mix is approved before using one.", "Prints", "Exports"),
		section("Records", "Look in Receipts for tax papers.", "Receipts"))
	if len(g.Questions) != 1 || !slices.Equal(titles(g), []string{"Records"}) {
		t.Fatalf("%+v", g)
	}
	q := g.Questions[0]
	if q.Question != "What should I know about “Prints” and “Exports”?" || q.Context != "Prints is one of the names." || q.Section != "Client mixes" || len(q.Choices) != 0 || !q.Valid() {
		t.Fatalf("%+v", q)
	}
	// It never repeats a question the model asked itself, or asks a fourth.
	g = guideOf(t, `[`+mixQuestion+`]`, section("Mixes", "Ask which one is final.", "Prints"))
	if len(g.Questions) != 1 || len(g.Sections) != 0 {
		t.Fatalf("%+v", g)
	}
	full := `[{"section":"A","about":["Prints"],"question":"What is Prints?"},{"section":"B","about":["Exports"],"question":"What is Exports?"},{"section":"C","about":["Archive"],"question":"What is Archive?"}]`
	if g = guideOf(t, full, section("Records", "Check which year is needed.", "Receipts")); len(g.Questions) != MaxDocumentsQuestions || len(g.Sections) != 0 {
		t.Fatalf("%+v", g)
	}
	for text, defers := range map[string]bool{
		"Confirm which version is current.":              true,
		"Always ask the owner first.":                    true,
		"Check references before renaming.":              true,
		"Keep versions together, and confirm which one.": true,
		"Verify the year.":                               true,
		"Check Invoices first for bills.":                false,
		"Use the newest Harbor mix.":                     false,
		"Leave Archive out unless asked for old work.":   false,
		"Treat Reading as other people's papers.":        false,
	} {
		if guideDefers.MatchString(text) != defers {
			t.Errorf("%q: defers = %v", text, !defers)
		}
	}
	// What the owner saved is read as a whole.
	for text, defers := range map[string]bool{
		"Prints, Exports — Confirm which one is approved.":                     true,
		"Keep versions together. Confirm which one is approved.":               true,
		"Check with me before sending.":                                        true,
		"Use Exports for client-ready mixes. Check with me before sending.":    false,
		"Ask me each time which mix to send from Prints or Exports.":           false,
		"Prints, Exports — Ask me each time: Which folder holds client mixes?": false,
	} {
		if DefersGuidance(text) != defers {
			t.Errorf("%q: saved guidance defers = %v", text, !defers)
		}
	}
	// Nothing to ask and nothing to guess is an answer too.
	if g = guideOf(t, `[]`); len(g.Questions) != 0 || g.Sections == nil || len(g.Sections) != 0 {
		t.Fatalf("%+v", g)
	}
}

func TestDocumentsGuideQuestionsStayWithinTheApprovedRequest(t *testing.T) {
	f := overview(t)
	f.selection.Guide = true
	f.reply = `{"overview":"These names suggest recording projects.","sections":[],"questions":[
		{"section":"Audio","about":["REAPER Media","Left out"],"question":"Where do shared sounds live?","choices":[{"label":"REAPER Media","guidance":"Use REAPER Media for shared sounds."},{"label":"Audio presets","guidance":"Use Audio presets for shared sounds."}]},
		{"section":"Takes","about":["Left out"],"question":"Is anything kept elsewhere?","choices":[]}]}`
	p := f.preview(t)
	result, err := f.request(t, p.Approval)
	if err != nil || f.calls != 1 || f.payload != p.Payload || len(result.Guide.Questions) != 1 {
		t.Fatal(err, result.Guide)
	}
	raw, _ := json.Marshal(result)
	if len(result.Guide.Evidence.Known) != 4 || strings.Contains(string(raw), "Left out") {
		t.Fatalf("%s", raw)
	}
}
