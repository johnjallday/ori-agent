package folderagent

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

const studioQuote = "Save takes in REAPER Media. Log the mix in Session notes."
const studioAnswer = `{"connections":[{"document":1,"folders":["REAPER Media","Session notes"],"quote":"` + studioQuote + `"}]}`

type overviewFixture struct {
	s              *Service
	a              *EverydayLook
	view           DocumentsSummary
	model          DocumentsDestination
	selection      DocumentsSelection
	calls          int
	payload, reply string
}

func overview(t *testing.T) *overviewFixture {
	t.Helper()
	l, a, v := startDocumentsFixture(t, func(s *Service, a *EverydayLook) {
		s.deps.DocumentsAccess = func(owner, id string) (DocumentsAccess, error) {
			return DocumentsAccess{Root: a.Root, Lead: a.Agent, Binding: strings.Join([]string{a.Instance, a.Reference, a.Binding}, "\x00")}, nil
		}
		if err := os.WriteFile(filepath.Join(a.Root, "Studio.md"), []byte(studioQuote), 0600); err != nil {
			t.Fatal(err)
		}
	}, (*Service).StartLocalDocumentsLook, "REAPER Media", "Audio presets", "Session notes", "Left out")
	if v.NamesListed != 5 || v.NamesChecked != 0 || len(v.ReviewNames) != 5 || len(v.Readable) != 0 {
		t.Fatal(v)
	}
	f := &overviewFixture{s: l.svc, a: a, view: v, selection: DocumentsSelection{Names: []string{"REAPER Media", "Audio presets", "Session notes", "Studio.md"}}, reply: `{"observation":"Session notes might be separate.","question":"Do you use Session notes for music?","groups":[{"name":"Music","folders":["REAPER Media","Audio presets"],"reason":"REAPER Media may go with Audio presets."}]}`}
	f.model = DocumentsDestination{Model: "test", Pin: "configured", Provider: "local", Send: func(ctx context.Context, instructions, payload string) (string, error) {
		f.calls++
		f.payload = payload
		return f.reply, nil
	}}
	return f
}
func (f *overviewFixture) request(t *testing.T, key string) (DocumentsPreview, error) {
	t.Helper()
	return f.s.ReviewDocuments(t.Context(), f.a.Owner, f.a.WorkspaceID, f.view.Revision, f.selection, key, func(a EverydayLook) DocumentsDestination { return f.model })
}
func (f *overviewFixture) preview(t *testing.T) DocumentsPreview {
	t.Helper()
	p, err := f.request(t, "")
	if err != nil || p.Approval == "" || p.Model != f.model.Model || p.Provider != f.model.Provider {
		t.Fatal(err, p)
	}
	return p
}
func (f *overviewFixture) read(t *testing.T) {
	t.Helper()
	p := f.preview(t)
	if f.calls != 0 || strings.Contains(p.Payload, "Left out") || strings.Contains(p.Payload, studioQuote) {
		t.Fatal(p.Payload)
	}
	result, err := f.request(t, p.Approval)
	if err != nil || f.calls != 1 || f.payload != p.Payload || result.Report == nil {
		t.Fatal(err, result)
	}
	f.view = *result.Report
	if f.view.NamesChecked != 4 || !slices.Equal(f.view.Readable, []string{"Studio.md"}) || f.view.Overview != "Session notes might be separate." {
		t.Fatal(f.view)
	}
	f.readStudio(t)
	f.reply = studioAnswer
}

func (f *overviewFixture) readStudio(t *testing.T) {
	t.Helper()
	read := func(key string) (DocumentRead, error) {
		return f.s.ReadDocumentOnce(t.Context(), f.a.Owner, f.a.WorkspaceID, f.view.Revision, "Studio.md", key)
	}
	offer, err := read("")
	if err != nil {
		t.Fatal(err)
	}
	local, err := read(offer.Approval)
	if err != nil || local.Text != studioQuote || local.Receipt == "" {
		t.Fatal(err, local)
	}
	f.selection = DocumentsSelection{Excerpts: []DocumentsExcerpt{{Name: "Studio.md", Text: local.Text, Receipt: local.Receipt}}}
}

func TestDocumentsOverviewExactSelectionAndTransientEvidence(t *testing.T) {
	f := overview(t)
	f.read(t)
	preview := f.preview(t)
	if f.calls != 1 || preview.Payload != `[{"name":"Studio.md","text":"`+studioQuote+`"}]` {
		t.Fatal(preview.Payload)
	}
	result, err := f.request(t, preview.Approval)
	if err != nil || f.calls != 2 || f.payload != preview.Payload || len(result.Connections) != 1 || result.Connections[0].Quote != studioQuote {
		t.Fatal(err, result)
	}
	if _, err = f.request(t, preview.Approval); err == nil || f.calls != 2 {
		t.Fatal("replayed")
	}
	record, err := f.s.deps.Store.Read(f.a.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(record)
	if record.documentsSummary().Revision != f.view.Revision || strings.Contains(string(raw), studioQuote) {
		t.Fatal("excerpt became durable")
	}
}

func TestDocumentsOverviewRechecksPreview(t *testing.T) {
	for _, mode := range []string{"altered", "extra", "duplicate", "selection", "model", "endpoint", "expired", "revoked", "replaced", "protected", "omitted"} {
		t.Run(mode, func(t *testing.T) {
			f := overview(t)
			if mode == "omitted" {
				f.selection.Names = slices.Delete(f.selection.Names, 2, 3)
				f.reply = strings.ReplaceAll(f.reply, "Session notes", "Audio presets")
			}
			if mode == "extra" || mode == "duplicate" || mode == "selection" {
				p := f.preview(t)
				switch mode {
				case "extra":
					f.selection.Names = append(f.selection.Names, "other")
				case "duplicate":
					f.selection.Names = append(f.selection.Names, "Studio.md")
				case "selection":
					f.selection.Names = f.selection.Names[:2]
				}
				if _, err := f.request(t, p.Approval); err == nil || f.calls != 0 {
					t.Fatal("changed names sent")
				}
				return
			}
			if mode == "omitted" {
				p := f.preview(t)
				result, err := f.request(t, p.Approval)
				if err != nil || result.Report.NamesChecked != 3 {
					t.Fatal(err)
				}
				f.view = *result.Report
				f.readStudio(t)
				if _, err := f.request(t, ""); err == nil {
					t.Fatal("omitted name leaked")
				}
				return
			}
			f.read(t)
			p := f.preview(t)
			switch mode {
			case "altered":
				f.selection.Excerpts[0].Text += " different"
			case "model":
				f.model.Model = "changed"
			case "endpoint":
				f.model.Pin = "changed"
			case "expired":
				later := f.s.deps.Now().Add(6 * time.Minute)
				f.s.deps.Now = func() time.Time { return later }
			case "revoked":
				f.s.deps.DocumentsAccess = nil
			case "protected":
				f.s.deps.DocumentsProtected = func() []string { return []string{f.a.Root} }
			case "replaced":
				if err := os.WriteFile(filepath.Join(f.a.Root, "Studio.md"), []byte("changed"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := f.request(t, p.Approval); err == nil || f.calls != 1 {
				t.Fatal("stale or tampered payload sent")
			}
		})
	}
}

func TestDocumentsOverviewRejectsUngroundedAndLateReplies(t *testing.T) {
	f := overview(t)
	f.read(t)
	for _, reply := range []string{`{}`, studioAnswer + " {}", strings.Replace(studioAnswer, "Log", "Edit", 1), strings.Replace(studioAnswer, "Session notes", "Left out", 1), strings.Replace(studioAnswer, "1", "2", 1)} {
		f.reply = reply
		if _, err := f.request(t, f.preview(t).Approval); err == nil {
			t.Fatal(reply)
		}
	}
	f.model.Send = func(context.Context, string, string) (string, error) {
		f.model.Pin = "removed"
		return studioAnswer, nil
	}
	if _, err := f.request(t, f.preview(t).Approval); err == nil {
		t.Fatal("late result")
	}
}

func TestDocumentsOverviewNeverIncludesLooseFilesOrGuessesPositions(t *testing.T) {
	in := documentsNamesInput{Folders: []string{"A", "B"}, Files: []string{"C.txt"}}
	const ok = `{"name":"Studio","folders":["B","A"],"reason":"A and B may be related."}`
	const bad = `{"name":"Wrong","folders":["A","B","C.txt"],"reason":"A is listed."}`
	const start = `{"observation":"A stands out.","question":"Where is B?","groups":[`
	got := in.parseOverview(start + ok + "," + bad + "]}")
	if got == nil || len(got.Groups) != 1 || got.Groups[0].Name != "Studio" || !slices.Equal(got.Next, []string{"A"}) {
		t.Fatal(got)
	}
	for _, group := range []string{bad, strings.Replace(ok, `"B","A"`, "1,2", 1), strings.Replace(ok, `"B","A"`, `"A","A"`, 1)} {
		if in.parseOverview(start+group+"]}") != nil {
			t.Fatalf("accepted %q", group)
		}
	}
}

func TestDocumentsChangingSelectionsDoesNotBlockReads(t *testing.T) {
	f := overview(t)
	read, err := f.s.documentOffer("local", false)
	if err != nil {
		t.Fatal(err)
	}
	for i := range maxReviewNames {
		if _, err = f.s.documentOffer(strconv.Itoa(i), true); err != nil {
			t.Fatal(i, err)
		}
	}
	if !f.s.checkDocumentOffer(read, "local", true) {
		t.Fatal("local read was evicted")
	}
	if _, err = f.request(t, f.preview(t).Approval); err != nil {
		t.Fatal(err)
	}
}

func TestDocumentsOverviewExclusionsFollowTheSavedReport(t *testing.T) {
	f := overview(t)
	f.read(t)
	next, err := f.s.DocumentsFirstLook(f.a.Owner, f.a.WorkspaceID)
	if err != nil || !slices.Equal(next.Withheld, []string{"Left out"}) || !slices.Contains(next.ReviewNames, "Left out") {
		t.Fatal(err, next)
	}
	f.selection = DocumentsSelection{Names: next.ReviewNames}
	f.reply = `{"observation":"Left out may be separate.","question":"How do you use Left out?","groups":[]}`
	result, err := f.request(t, f.preview(t).Approval)
	if err != nil || result.Report == nil || result.Report.NamesChecked != 5 || len(result.Report.Withheld) != 0 {
		t.Fatal(err, result)
	}
}

func TestDocumentsOverviewIndependentTabs(t *testing.T) {
	f := overview(t)
	f.read(t)
	first, second := f.preview(t), f.preview(t)
	if first.Approval == second.Approval {
		t.Fatal("shared approval")
	}
	original := f.selection
	f.model.Send = func(_ context.Context, _, _ string) (string, error) {
		f.readStudio(t)
		return studioAnswer, nil
	}
	for _, p := range []DocumentsPreview{first, second} {
		f.selection = original
		if result, err := f.request(t, p.Approval); err != nil || len(result.Connections) != 1 {
			t.Fatal(err, result)
		}
		if _, err := f.request(t, p.Approval); err == nil {
			t.Fatal("approval replayed")
		}
	}
}

func TestDocumentsOverviewRequiresDistinctMentions(t *testing.T) {
	for _, quote := range []string{"Open Art Prints", "Art Prints by Arthur", "Open Art Prints and Art2"} {
		if distinctMentions(quote, "Art", "Art Prints") || distinctMentions(quote, "Art Prints", "Art") {
			t.Fatal(quote)
		}
	}
	for _, quote := range []string{"Art and Art Prints", "Art Prints,Art", "Art Prints and then Art Prints and Art"} {
		if !distinctMentions(quote, "Art", "Art Prints") {
			t.Fatal(quote)
		}
	}
}

func TestDocumentsOverviewExclusionsLeaveRoomForNewNames(t *testing.T) {
	f := overview(t)
	f.read(t)
	r, err := f.s.deps.Store.Read(f.a.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	for i := range maxReviewNames {
		name := "held" + strconv.Itoa(i) + ".txt"
		r.DocumentsLook.Files = append(r.DocumentsLook.Files, ObservedName{Name: name})
		r.DocumentsLook.Withheld = append(r.DocumentsLook.Withheld, name)
	}
	r.DocumentsLook.Files = append(r.DocumentsLook.Files, ObservedName{Name: "new.txt"})
	view := r.documentsSummary()
	if len(view.ReviewNames) != maxReviewNames || !slices.Contains(view.ReviewNames, "new.txt") {
		t.Fatal(view.ReviewNames)
	}
}

func TestDocumentsOverviewKeepsIndependentValidTags(t *testing.T) {
	f := overview(t)
	f.reply = `{"observation":"Unrelated statement","question":"Not a question","groups":[
		{"name":"Wrong","folders":["Session notes","Audio presets","Studio.md"],"reason":"Session notes matches."},
		{"name":"Invalid","folders":["Session notes","Session notes"],"reason":"Session notes matches."},
		{"name":"Invalid","folders":["Session notes","REAPER Media"],"reason":"Everything is related."},
		{"name":"Invalid","folders":[1,2],"reason":"REAPER Media matches."},
		{"name":"Invalid","folders":["Session notes","REAPER Media"],"reason":"REAPER Media / secret"},
		{"name":"Music","folders":["REAPER Media","Audio presets"],"reason":"REAPER Media and Audio presets are for music."}
	]}`
	result, err := f.request(t, f.preview(t).Approval)
	if err != nil || f.calls != 1 || result.Omitted != 5 || result.Report == nil || len(result.Report.Suggestions) != 1 {
		t.Fatal(result, err, f.calls)
	}
	g := result.Report.Suggestions[0]
	if g.Name != "Music" || result.Report.Overview != g.Reason || !strings.HasSuffix(result.Report.Question, "?") {
		t.Fatal(result.Report)
	}
}

func TestDocumentsOverviewInvalidReplyDoesNotConsumeSelection(t *testing.T) {
	f := overview(t)
	valid := f.reply
	for _, bad := range []string{`{}`, valid + " {}", strings.Replace(valid, "REAPER Media may go with Audio presets.", "Related.", 1)} {
		f.reply = bad
		key := f.preview(t).Approval
		if _, err := f.request(t, key); !errors.Is(err, ErrDocumentsReply) {
			t.Fatal(err)
		}
		if _, err := f.request(t, key); err == nil {
			t.Fatal("replayed approval")
		}
	}
	f.reply = valid
	if result, err := f.request(t, f.preview(t).Approval); err != nil || result.Report == nil || f.calls != 4 {
		t.Fatal(result, err, f.calls)
	}
}
