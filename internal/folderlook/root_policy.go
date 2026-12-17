package folderlook

import "github.com/johnjallday/ori-agent/internal/foldermap"

// RootPolicy is trusted host context, never inferred from project evidence or
// supplied by the model. The zero value preserves the ordinary pure builders.
type RootPolicy string

const (
	RootOrdinary   RootPolicy = ""
	RootDownloads  RootPolicy = "downloads_inbox"
	RootDesktop    RootPolicy = "desktop_inbox"
	RootDocuments  RootPolicy = "documents_inbox"
	RootUnresolved RootPolicy = "unresolved"
)

// IsCatchAll identifies only the user's own three known folders.
func (p RootPolicy) IsCatchAll() bool {
	return p == RootDownloads || p == RootDesktop || p == RootDocuments
}

// PolicyLine explains eligibility without hiding the walk's project facts.
func PolicyLine(policy RootPolicy) string {
	switch policy {
	case RootDownloads:
		return "Downloads stays an inbox. Projects are listed for reference only. Review downloads in the Mailroom."
	case RootDesktop:
		return "Desktop stays a workbench, not a Base or group. Project folders inside it can be set up on their own."
	case RootDocuments:
		return "Documents stays a folder with its agent. Use the Library for collections. Project folders inside it can be set up on their own; the whole folder does not become a Base or group."
	case RootUnresolved:
		return "Ori could not verify this folder. Check that it is available, then reopen this report before confirming setup. Nothing has been changed."
	default:
		return ""
	}
}

// Known folders have their own native surfaces, not setup recommendations.
func CandidatesForPolicy(policy RootPolicy, facts foldermap.Facts, ready Readiness) []Candidate {
	if policy != RootOrdinary {
		return nil
	}
	return RequiredCandidates(facts, ready)
}

// StepsForPolicy filters at the catalog boundary as well as candidate
// construction: group is normally derived independently from the facts.
func StepsForPolicy(policy RootPolicy, name string, facts foldermap.Facts, candidates []Candidate) []Step {
	if policy == RootOrdinary {
		return Steps(name, facts, candidates)
	}
	return nil
}
