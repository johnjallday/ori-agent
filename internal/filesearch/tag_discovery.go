package filesearch

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/sensitive"
)

type TagSelection struct {
	Tokens     []string `json:"tokens"`
	Subfolders bool     `json:"subfolders"`
	Exclude    []string `json:"exclude"`
}
type TagCoverage struct {
	Scanned    bool `json:"scanned"`
	Names      int  `json:"names"`
	Read       int  `json:"read"`
	Partial    int  `json:"partial"`
	Unreadable int  `json:"unreadable"`
	Skipped    int  `json:"skipped"`
	Limited    bool `json:"limited"`
	Text       bool `json:"text"`
	AI         bool `json:"ai"`
}

const tagScanLimit = 1000

var errTagLimit = errors.New("document tag review limit")

func (t *tagSession) scanNames(ctx context.Context, selection *TagSelection) error {
	if selection == nil || len(selection.Tokens) == 0 || len(selection.Tokens) > 500 || !validExclusions(selection.Exclude) {
		return ErrRequest
	}
	root := t.scope.Root
	opts, _, err := root.tagOptions(ctx)
	if err != nil {
		return err
	}
	chosen := map[string]TagOption{}
	for _, opt := range opts {
		if slices.Contains(selection.Tokens, opt.Token) {
			chosen[opt.Name] = opt
		}
	}
	if len(chosen) != len(selection.Tokens) {
		return ErrChoice
	}
	root.Exclude = append(slices.Clone(root.Exclude), selection.Exclude...)
	for _, p := range selection.Exclude {
		top, _, _ := strings.Cut(p, "/")
		if !chosen[top].Folder || top == p {
			return ErrRequest
		}
	}
	// A previous selection is not a permanent catalogue of untagged files.
	// Keep pins referenced by a paused edit or by an undo receipt.
	pins := map[string]bool{}
	for _, edit := range t.Draft {
		pins[edit.Version] = true
	}
	for _, h := range t.History {
		for _, edit := range h.Receipt.Edits {
			pins[edit.Version] = true
		}
	}
	for id, r := range t.Records {
		if len(r.Tags) == 0 && !pins[tagDigest(r.File)] && !t.keepsOriginal(id) {
			delete(t.Records, id)
		}
	}
	t.Last = nil
	t.Coverage = TagCoverage{Scanned: true}
	// Never walk a branch simply to discard its results later.
	walk := &awayWalk{current: t.current}
	walk.include = func(rel string) bool {
		top, _, nested := strings.Cut(rel, "/")
		opt, ok := chosen[top]
		return ok && (!nested || opt.Folder) && !sensitive.ContainsSecretLikeText(rel)
	}
	walk.enter = func(rel, witness string) bool {
		if !strings.Contains(rel, "/") {
			opt := chosen[rel]
			return opt.Folder && witness == opt.identity
		}
		return selection.Subfolders
	}
	skipped, err := root.inventory(ctx, walk, func(files []AwayFile) error {
		for _, f := range files {
			if len(t.Last) == tagScanLimit {
				return errTagLimit
			}
			if !strings.Contains(f.Path, "/") && chosen[f.Path].identity != f.ObjectID() {
				return ErrChoice
			}
			if f.Changed == 0 || f.ObjectID() == "" {
				t.Coverage.Skipped++
				continue
			}
			f.Downloaded = 0
			r := t.observe(f)
			r.suggestFrom(strings.TrimSuffix(filepath.Base(f.Path), filepath.Ext(f.Path)), "Filename")
			t.Last = append(t.Last, f)
		}
		return nil
	})
	if err != nil {
		if !errors.Is(err, errTagLimit) && !errors.Is(err, ErrLimit) && !errors.Is(err, ErrMissing) && !errors.Is(err, errUnreadable) {
			return err
		}
		t.Coverage.Limited = true
	}
	// A substituted folder cannot turn a confirmed name selection into a
	// different text review. Recheck the selected options after the walk.
	after, _, err := t.scope.Root.tagOptions(ctx)
	if err != nil {
		return err
	}
	for name, opt := range chosen {
		if !slices.Contains(after, opt) || opt.Name != name {
			return ErrChoice
		}
	}
	t.Coverage.Names = len(t.Last)
	t.Coverage.Skipped += skipped
	t.ScanSkipped = t.Coverage.Skipped
	slices.SortFunc(t.Last, func(a, b AwayFile) int { return strings.Compare(a.Path, b.Path) })
	return nil
}

// Keep only the matched clue, never a full excerpt or a search index.
// The same scanner categories can overlap with topic, vendor and reference.
var tagClues = []struct {
	name  string
	match *regexp.Regexp
}{
	{"Music production", regexp.MustCompile(`(?i)\b(fabfilter|pro[- ]q\s*[2-4]?|ableton|logic pro|midi|synthesizers?|audio plug[- ]?ins?|music production|uad)\b`)},
	{"FabFilter", regexp.MustCompile(`(?i)\bfabfilter\b`)},
	{"Software licenses", regexp.MustCompile(`(?i)\b(software licen[cs]es?|licen[cs]e key|plug[- ]?in licen[cs]es?)\b`)},
	{"Travel", regexp.MustCompile(`(?i)\b(itinerar(y|ies)|flight booking|boarding pass|hotel reservation|airfare|airline tickets?)\b`)},
	{"Taxes", regexp.MustCompile(`(?i)\b(w-?2|1099|tax returns?|income tax|taxes)\b`)},
	{"Insurance", regexp.MustCompile(`(?i)\b(insurance|policy number|insurance claims?)\b`)},
	{"Warranties", regexp.MustCompile(`(?i)\b(warrant(y|ies)|proof of purchase)\b`)},
}

func (r *tagRecord) suggest(name, source, quote string) {
	key := folded(name)
	if _, exists := r.Tags[key]; exists || len(r.Tags) >= 32 || !validTag(name) || quote == "" || sensitive.ContainsSecretLikeText(quote) {
		return
	}
	r.Tags[key] = Tag{Name: name, State: "pending", Reason: fmt.Sprintf("%s · “%s”", source, quote)}
}
func (r *tagRecord) suggestFrom(text, source string) {
	text = strings.ReplaceAll(text, "_", " ")
	for _, hit := range awayCategory.FindAllStringSubmatch(text, 32) {
		word := strings.ToLower(hit[1])
		r.suggest(strings.ToUpper(word[:1])+word[1:]+"s", source, hit[0])
	}
	if ref := projectCode.FindStringSubmatch(text); ref != nil {
		r.suggest(strings.ToUpper(ref[2]), source, ref[1])
	}
	for _, rule := range tagClues {
		if hit := rule.match.FindString(text); hit != "" {
			r.suggest(rule.name, source, hit)
		}
	}
}
