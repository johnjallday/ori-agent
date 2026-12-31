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

const mixQuestion = `{"section":"Client mixes","question":"Which folder holds client-ready mixes?","context":"Harbor is in Prints and in Exports.","choices":[
	{"name":"Prints","clue":"Harbor v6.wav","guidance":"Use Prints for client-ready mixes, even if Exports has a newer one."},
	{"name":"Exports","clue":"Harbor v7.wav","guidance":"Use Exports for client-ready mixes, even if Prints has another one."}]}`

func mixReply(questions string) string {
	return `{"overview":"These names suggest music work.","sections":[
		{"title":"Client mixes","names":["Prints","Exports"],"observation":"Harbor appears in Prints and Exports.","guidance":"Check which mix is approved."},
		{"title":"Records","names":["Receipts"],"observation":"Receipts suggests records.","guidance":"Ask which year is needed."}],"questions":` + questions + `}`
}

func asked(t *testing.T, questions string) []DocumentsQuestion {
	t.Helper()
	g := mixNames.parseGuide(mixReply(questions), mixClues)
	if g == nil || len(g.Sections) == 0 {
		t.Fatal("a question cost the draft: ", questions)
	}
	return g.Questions
}

func TestDocumentsQuestionsAreGroundedInApprovedNames(t *testing.T) {
	got := asked(t, `[`+mixQuestion+`]`)
	if len(got) != 1 || got[0].Section != "Client mixes" || got[0].Choices[0].Clue != "Harbor v6.wav" || !got[0].Valid() {
		t.Fatal(got)
	}
	replace := func(old, next string) string { return `[` + strings.Replace(mixQuestion, old, next, 1) + `]` }
	for name, questions := range map[string]string{
		"none":                    `[]`,
		"missing":                 `null`,
		"text instead of a list":  `"Which folder?"`,
		"text entries":            `["Which folder?"]`,
		"one real choice left":    replace(`"name":"Exports"`, `"name":"Left out"`),
		"a nested name as choice": replace(`"name":"Exports"`, `"name":"Stems"`),
		"the same item twice":     replace(`"name":"Exports"`, `"name":"Prints"`),
		"answers that agree":      replace(`Use Exports for client-ready mixes, even if Prints has another one.`, `Use Prints for client-ready mixes, even if Exports has a newer one.`),
		"an answer that acts":     replace(`Use Exports for client-ready mixes, even if Prints has another one.`, `Send the mix in Exports.`),
		"markup":                  replace(`Which folder holds client-ready mixes?`, `<b>Which?</b>`),
		"no question":             replace(`Which folder holds client-ready mixes?`, ``),
		"about another section":   strings.NewReplacer(`"Prints"`, `"Archive"`, `"Exports"`, `"Mix log.md"`).Replace(`[` + mixQuestion + `]`),
	} {
		if got := asked(t, questions); len(got) != 0 {
			t.Errorf("%s: kept %+v", name, got)
		}
	}
}

func TestDocumentsQuestionsRepairOnlyWhatTheHostKnows(t *testing.T) {
	// A clue that was not in the request is dropped, never shown as evidence.
	got := asked(t, `[`+strings.Replace(mixQuestion, "Harbor v7.wav", "Harbor final.wav", 1)+`]`)
	if len(got) != 1 || got[0].Choices[1].Clue != "" || got[0].Choices[0].Clue == "" {
		t.Fatal(got)
	}
	// The section comes from the names when its title is wrong, and a rule
	// always says which item it is about.
	got = asked(t, `[`+strings.NewReplacer(`"section":"Client mixes"`, `"section":"Mixes"`, "Use Exports for client-ready mixes, even if Prints has another one.", "Look here for client-ready mixes.").Replace(mixQuestion)+`]`)
	if len(got) != 1 || got[0].Section != "Client mixes" || got[0].Choices[1].Guidance != "Exports: Look here for client-ready mixes." {
		t.Fatal(got)
	}
	// One unusable choice does not take the other two with it.
	got = asked(t, `[`+strings.Replace(mixQuestion, `"choices":[`, `"choices":[{"name":"Invented","guidance":"Use Invented for mixes."},`, 1)+`]`)
	if len(got) != 1 || !slices.Equal(got[0].Names(), []string{"Prints", "Exports"}) {
		t.Fatal(got)
	}
}

func TestDocumentsQuestionsFollowOneAnswer(t *testing.T) {
	follow := `,"follow_up":{"question":"What if Prints has no mix of a song?","choices":[{"label":"Ask me","name":"Prints","guidance":"Ask me when Prints has no mix of a song."},{"label":"Use the newest export","name":"Exports","guidance":"Use the newest mix in Exports when Prints has none."}]}}`
	with := strings.Replace(mixQuestion, `has a newer one."}`, `has a newer one."`+follow, 1)
	got := asked(t, `[`+with+`]`)
	if len(got) != 1 || got[0].Choices[0].FollowUp == nil || got[0].Choices[1].FollowUp != nil {
		t.Fatal(got)
	}
	next := got[0].Choices[0].FollowUp
	if next.Section != "Client mixes" || next.Choices[0].Label != "Ask me" || !got[0].Valid() {
		t.Fatal(next)
	}
	// Two answers about one item make a follow-up, never a question.
	same := strings.Replace(with, `"label":"Use the newest export","name":"Exports","guidance":"Use the newest mix in Exports when Prints has none."`, `"label":"Check older mixes","name":"Prints","guidance":"Check older mixes in Prints first."`, 1)
	if got = asked(t, `[`+same+`]`); len(got) != 1 || got[0].Choices[0].FollowUp == nil {
		t.Fatal(got)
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
		"Harbor v7.wav", "Harbor v9.wav",
	).Replace(mixQuestion)
	if got := asked(t, `[`+mixQuestion+`,`+reworded+`]`); len(got) != 1 {
		t.Fatal("asked a paraphrase twice", got)
	}
	for _, c := range []struct {
		a, b []string
		same bool
	}{
		{[]string{"Prints", "Exports"}, []string{"exports", "Prints"}, true},
		{[]string{"Prints", "Exports"}, []string{"Prints", "Exports", "Archive"}, true},
		{[]string{"Prints", "Exports"}, []string{"Prints", "Archive"}, false},
		{[]string{"Prints", "prints"}, []string{"Prints", "Exports"}, false},
		{nil, nil, false},
	} {
		if SameDocumentsMatter(c.a, c.b) != c.same || SameDocumentsMatter(c.b, c.a) != c.same {
			t.Error(c)
		}
	}
	other := strings.NewReplacer("Which folder holds client-ready mixes?", "Where do receipts go?", `"name":"Exports"`, `"name":"Receipts"`, "Use Exports for client-ready mixes, even if Prints has another one.", "Use Receipts for records.").Replace(mixQuestion)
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

// Skipping a question must not save the model's own guess. Models often give
// each item a section that already takes a side.
func TestDocumentsGuideStaysNeutralWhileAQuestionIsOpen(t *testing.T) {
	split := `{"overview":"Music work.","sections":[
		{"title":"Exports","names":["Exports"],"observation":"Exports holds Harbor v7.wav.","guidance":"Use this for the newest version."},
		{"title":"Prints","names":["Prints"],"observation":"Prints holds Harbor v6.wav.","guidance":"Only older versions are here."},
		{"title":"Records","names":["Receipts","Archive"],"observation":"Receipts suggests records.","guidance":"Ask which year is needed."}],
		"questions":[` + strings.Replace(mixQuestion, "Client mixes", "Prints", 1) + `]}`
	g := mixNames.parseGuide(split, mixClues)
	if g == nil || len(g.Sections) != 2 || len(g.Questions) != 1 {
		t.Fatal(g)
	}
	open := g.Sections[0]
	if open.Title != "Prints and Exports" || open.Observation != "Prints holds Harbor v6.wav. Exports holds Harbor v7.wav." || g.Questions[0].Section != open.Title || !slices.Equal(open.Names, []string{"Prints", "Exports"}) ||
		open.Guidance != "Ask me before choosing between Prints and Exports." || g.Sections[1].Guidance != "Ask which year is needed." {
		t.Fatalf("%+v", g)
	}
	// An item two questions share stays with the first one. Both sections
	// still say which items to ask about.
	second := `{"section":"Records","question":"Where are signed copies?","choices":[{"name":"Exports","guidance":"Use Exports for signed copies."},{"name":"Archive","guidance":"Use Archive for signed copies."}]}`
	g = mixNames.parseGuide(mixReply(`[`+mixQuestion+`,`+strings.Replace(second, `"Archive"`, `"Receipts"`, 1)+`]`), mixClues)
	if g == nil || len(g.Questions) != 2 {
		t.Fatal(g)
	}
	for _, q := range g.Questions {
		i := slices.IndexFunc(g.Sections, func(s DocumentsGuideSection) bool { return s.Title == q.Section })
		if i < 0 || !strings.HasPrefix(g.Sections[i].Guidance, "Ask me before choosing between ") || !q.Valid() {
			t.Fatalf("%+v", g)
		}
		for _, name := range q.Names() {
			if !strings.Contains(g.Sections[i].Guidance, name) {
				t.Fatalf("%s left out of %+v", name, g.Sections[i])
			}
		}
	}
	if !slices.Equal(g.Sections[0].Names, []string{"Prints", "Exports"}) || !slices.Equal(g.Sections[1].Names, []string{"Receipts"}) {
		t.Fatalf("%+v", g.Sections)
	}
	// The first question can take the whole section of the second, whose first
	// choice is in no section at all.
	outside := `{"section":"Exports","question":"Where are masters?","choices":[{"name":"Archive","guidance":"Use Archive for masters."},{"name":"Exports","guidance":"Use Exports for masters."}]}`
	taken := strings.Replace(strings.Replace(split, `,"Archive"]`, `]`, 1), `]}]}`, `]},`+outside+`]}`, 1)
	g = mixNames.parseGuide(taken, mixClues)
	if g == nil || len(g.Questions) != 2 || g.Questions[1].Section != "Prints and Exports" || !slices.Contains(g.Sections[0].Names, "Archive") {
		t.Fatalf("%+v", g)
	}
	// A guess about a contested item goes even when the model wrote it twice.
	twice := strings.Replace(mixReply(`[`+mixQuestion+`]`), `{"title":"Records","names":["Receipts"]`,
		`{"title":"Newest work","names":["Exports"],"observation":"Exports holds v7.","guidance":"Use this for the newest version."},
		{"title":"Paperwork","names":["Receipts","Exports"],"observation":"Both hold forms.","guidance":"Use Exports first."},
		{"title":"Records","names":["Archive"]`, 1)
	g = mixNames.parseGuide(twice, mixClues)
	if g == nil || len(g.Sections) != 3 || g.Sections[1].Title != "Paperwork" || !slices.Equal(g.Sections[1].Names, []string{"Receipts"}) ||
		g.Sections[1].Guidance != "Ask me before using Receipts." {
		t.Fatalf("%+v", g)
	}
	// With no question the draft keeps its own words.
	if g = mixNames.parseGuide(mixReply(`[]`), mixClues); g.Sections[0].Guidance != "Check which mix is approved." {
		t.Fatal(g)
	}
}

func TestDocumentsGuideQuestionsStayWithinTheApprovedRequest(t *testing.T) {
	f := overview(t)
	f.selection.Guide = true
	f.reply = `{"overview":"These names suggest recording projects.","sections":[{"title":"Audio","names":["REAPER Media","Audio presets"],"observation":"REAPER Media suggests audio.","guidance":"Check references first."}],"questions":[
		{"section":"Audio","question":"Where do shared sounds live?","choices":[{"name":"REAPER Media","guidance":"Use REAPER Media for shared sounds."},{"name":"Audio presets","guidance":"Use Audio presets for shared sounds."}]},
		{"section":"Audio","question":"Is anything kept elsewhere?","choices":[{"name":"REAPER Media","guidance":"Use REAPER Media for takes."},{"name":"Left out","guidance":"Use Left out for takes."}]}]}`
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
