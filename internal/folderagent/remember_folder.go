package folderagent

// A linked folder's report can keep one Memory line saying what the folder is
// (hire-starts-look PRD 32 to 44). The line is the lead's own "what it is"
// sentence from the look, under the checks a fed folder's memory note passes.
// It is saved only when Set it up runs the ticked step; the look itself still
// writes nothing. Each link has its own entry, found by provenance, so setting
// one folder up again replaces that folder's entry and no other, and the fed
// folder's "What this folder is" entry is never touched.

import (
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// StepRemember is the report's step that saves what a linked folder is.
const StepRemember = "remember-folder"

// LinkedMemorySource begins the provenance of a linked folder's Memory entry:
// "linked_look/<link id>/<model>". A link id is a plain file name (validLink),
// so it never holds the separator.
const LinkedMemorySource = "linked_look"

// LinkedMemoryPrefix is what every entry for this link's folder begins with.
func LinkedMemoryPrefix(link string) string { return LinkedMemorySource + "/" + link + "/" }

// LinkedMemoryProvenance is the provenance the entry for this record is saved
// with: the link, and the model whose sentence it is.
func LinkedMemoryProvenance(rec Record) string {
	model := ""
	if rec.Sections != nil {
		model = rec.Sections.Model
	}
	return LinkedMemoryPrefix(rec.Link) + provenanceWord(model)
}

// rememberText is the Memory entry a linked folder's report offers, or "":
// no finished turn, no sentence, or one that fails the checks (three sentences
// at most, no path, within Memory's line, Memory's own text rules; PRD 34, 35).
func (r Record) rememberText() string {
	if !r.Linked() || r.Sections == nil || r.Turn == nil || r.Turn.Status != TurnFinished {
		return ""
	}
	sentence := strings.TrimSpace(r.Sections.WhatItIs)
	folder := strings.TrimSpace(r.FolderName)
	if sentence == "" || folder == "" {
		return ""
	}
	text := "What " + folder + " is: " + sentence
	if sentences(text) > maxMemorySentences || folderlook.NamesPath(text, nil) || utf8.RuneCountInString(text) > MemoryMaxRunes {
		return ""
	}
	// Memory's own rules (no control characters, nothing secret-like); the
	// line saved is exactly the line shown.
	clean, err := workspace.ValidateMemoryText(text)
	if err != nil {
		return ""
	}
	return clean
}

// rememberStep is the step in the report's one list: ticked by default, the
// sentence it saves shown under it (PRD 32).
func (r Record) rememberStep(text string) folderlook.Step {
	return folderlook.Step{Handle: StepRemember, Kind: StepRemember, Name: "Memory",
		Title: "Remember what " + r.FolderName + " is", Why: text, Default: true}
}
