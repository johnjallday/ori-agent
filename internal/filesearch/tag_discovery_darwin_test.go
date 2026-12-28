package filesearch

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestDocumentTagScanConsentExclusionsAndModelEvidence(t *testing.T) {
	f, scope := tagFixture(t)
	ctx := t.Context()
	resolve := func() (TagScope, error) { return scope, nil }
	post := func(q TagRequest) TagView {
		t.Helper()
		v, err := f.DocumentTags(ctx, "local", resolve, q)
		must(t, err)
		return v
	}
	must(t, os.MkdirAll(filepath.Join(f.docs, "Filed", "Private"), 0700))
	for path, body := range map[string]string{"Filed/Unknown.txt": "FabFilter receipt. Confidential customer address.", "Filed/Private/Invoice.txt": "hidden", "Outside.txt": "outside", "FabFilter manual.txt": "Manual", "Scan.txt": "uncertain", "Binary.abc": "unreadable"} {
		must(t, os.WriteFile(filepath.Join(f.docs, path), []byte(body), 0600))
	}
	called := 0
	pin := "first"
	var reviewed *LibraryPreview
	f.LibraryModel = func(id, lead string) LibraryModel {
		return LibraryModel{Provider: "Cloud", Model: "test", Pin: pin, Send: func(_ context.Context, system, payload string) (string, error) {
			called++
			if system != reviewed.System || payload != reviewed.Payload || strings.Contains(payload, "customer") || strings.Contains(payload, "Outside") || strings.Contains(payload, "Private") {
				t.Error("different evidence", payload)
			}
			return `[{"file":2,"tag":"Studio","quote":"FabFilter"},{"file":2,"tag":"Invented","quote":"absent"}]`, nil
		}}
	}
	opts := post(TagRequest{Action: "options"})
	selection := &TagSelection{Subfolders: true, Exclude: []string{"Filed/private"}}
	for _, o := range opts.Options {
		if o.Name != "Outside.txt" {
			selection.Tokens = append(selection.Tokens, o.Token)
		}
	}
	v := post(TagRequest{Action: "names", Selection: selection})
	if len(v.Files) != 4 || v.Coverage.Names != 4 || v.Coverage.Text || len(v.Files[2].Tags) != 0 || len(v.Files[1].Tags) < 3 || called != 0 {
		t.Fatal(v)
	}
	q := TagRequest{Action: "text", Revision: v.Revision}
	if _, err := f.DocumentTags(ctx, "local", resolve, q); err == nil {
		t.Fatal("unapproved read")
	}
	preview := post(TagRequest{Action: "offer-text", Revision: v.Revision})
	if len(preview.Selected) != 4 || !slices.Contains(preview.Selected, "Filed/Unknown.txt") {
		t.Fatal(preview)
	}
	q.Approval = preview.Approval
	v = post(q)
	if v.Coverage.Read != 3 || v.Coverage.Skipped != 1 || len(v.Files[2].Tags) != 3 || len(v.Files[3].Tags) != 0 || called != 0 {
		t.Fatal(v)
	}
	for _, tag := range v.Files[2].Tags {
		if !strings.Contains(tag.Reason, "Local text") {
			t.Fatal(tag)
		}
	}
	q.Revision = v.Revision
	if _, err := f.DocumentTags(ctx, "local", resolve, q); err == nil {
		t.Fatal("replayed read")
	}
	again := post(TagRequest{Action: "offer-text", Revision: v.Revision})
	q.Approval = again.Approval
	v = post(q)
	if v.Coverage.Skipped != 1 {
		t.Fatal("fresh approval double-counted skipped files", v.Coverage)
	}
	ai := post(TagRequest{Action: "offer-ai", Revision: v.Revision})
	pin = "second"
	send := TagRequest{Action: "ai", Revision: v.Revision, Approval: ai.Approval}
	if _, err := f.DocumentTags(ctx, "local", resolve, send); err == nil || called != 0 {
		t.Fatal("changed destination")
	}
	ai = post(TagRequest{Action: "offer-ai", Revision: v.Revision})
	reviewed = ai.Preview
	send.Approval = ai.Approval
	v = post(send)
	if called != 1 || !slices.ContainsFunc(v.Files[1].Tags, func(tag Tag) bool { return tag.Name == "Studio" }) || slices.ContainsFunc(v.Files[1].Tags, func(tag Tag) bool { return tag.Name == "Invented" }) {
		t.Fatal(v)
	}
	selection.Tokens = selection.Tokens[:1]
	selection.Exclude = nil
	v = post(TagRequest{Action: "names", Selection: selection, Revision: v.Revision})
	if slices.ContainsFunc(v.Files, func(file TaggedFile) bool { return file.Path == "Scan.txt" }) {
		t.Fatal("retained untagged file from previous selection")
	}
}

func TestDocumentTagScanLimitsDepthAndRejectsSwappedOriginal(t *testing.T) {
	f, scope := tagFixture(t)
	folder := filepath.Join(f.docs, "Files")
	must(t, os.MkdirAll(filepath.Join(folder, "Nested"), 0700))
	for _, rel := range []string{"Invoice.txt", "Nested/Receipt.txt"} {
		must(t, os.WriteFile(filepath.Join(folder, rel), []byte("manual"), 0600))
	}
	ctx := t.Context()
	resolve := func() (TagScope, error) { return scope, nil }
	options, _, err := scope.Root.tagOptions(ctx)
	must(t, err)
	names := TagRequest{Action: "names", Selection: &TagSelection{Tokens: []string{options[0].Token}}}
	v, err := f.DocumentTags(ctx, "local", resolve, names)
	must(t, err)
	if len(v.Files) != 1 || v.Files[0].Path != "Files/Invoice.txt" {
		t.Fatal(v)
	}
	offer, err := f.DocumentTags(ctx, "local", resolve, TagRequest{Action: "offer-text", Revision: v.Revision})
	must(t, err)
	must(t, os.Rename(folder, folder+"-old"))
	must(t, os.Mkdir(folder, 0700))
	must(t, os.WriteFile(filepath.Join(folder, "Invoice.txt"), []byte("replacement receipt"), 0600))
	names.Revision = v.Revision
	for _, q := range []TagRequest{names, {Action: "text", Revision: v.Revision, Approval: offer.Approval}} {
		if _, err = f.DocumentTags(ctx, "local", resolve, q); err == nil {
			t.Fatal("swapped file or folder")
		}
	}
}

func TestDocumentTagLargeReviewReportsPartialAndDoesNotIndex(t *testing.T) {
	f, scope := tagFixture(t)
	folder := filepath.Join(f.docs, "Filed")
	must(t, os.Mkdir(folder, 0700))
	for i := 0; i < tagScanLimit+20; i++ {
		must(t, os.WriteFile(filepath.Join(folder, fmt.Sprintf("Receipt %04d.txt", i)), []byte("test"), 0600))
	}
	ctx := t.Context()
	opts, _, err := scope.Root.tagOptions(ctx)
	must(t, err)
	q := TagRequest{Action: "names", Selection: &TagSelection{Tokens: []string{opts[0].Token}}}
	v, err := f.DocumentTags(ctx, "local", func() (TagScope, error) { return scope, nil }, q)
	must(t, err)
	if !v.Coverage.Limited || len(v.Files) != tagScanLimit || v.Coverage.Read != 0 {
		t.Fatal(v.Coverage)
	}
	var count int
	must(t, f.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM filename_sources").Scan(&count))
	if count != 0 {
		t.Fatal("scan created a permanent source")
	}
}
