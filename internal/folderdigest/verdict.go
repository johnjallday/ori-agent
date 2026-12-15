package folderdigest

import (
	"fmt"
	"sort"
	"time"
)

// Thresholds behind the verdicts (FR16–FR18). They are starting points,
// expected to be tuned; each carries the reasoning it began with.
const (
	// ProjectMinFiles is the smallest file count the density rule accepts.
	// Eight files is a body of work rather than a few stray exports.
	ProjectMinFiles = 8
	// ProjectDominantShare is the share of files the dominant extension must
	// reach for a folder to look like one kind of work in progress.
	ProjectDominantShare = 0.60
	// ProjectRecentWindow is how recently the folder must have been edited
	// for the density rule. Thirty days separates current work from an
	// archive that happens to be tidy.
	ProjectRecentWindow = 30 * 24 * time.Hour
	// DumpMinLooseFiles is the smallest number of files sitting directly in
	// the root that makes it look like a dump.
	DumpMinLooseFiles = 20
	// DumpMinKinds is the smallest number of distinct extensions among those
	// loose files. Twenty screenshots are a collection; twenty files of five
	// kinds are a landing zone.
	DumpMinKinds = 5
	// EmptyMaxFiles: a root with fewer files than this has nothing for the
	// assistant to do yet.
	EmptyMaxFiles = 3
	// PortfolioMinProjects is the number of immediate same-shape projects
	// needed to suggest the shape's Home, not separate workspaces.
	PortfolioMinProjects = 5
	// CollectionMinProjects is the number of immediate project subfolders that
	// makes a root a collection: a folder that holds separate projects, each of
	// which can have its own workspace. Two matches the mixed verdict.
	CollectionMinProjects = 2
)

// documentExtensions are exempt from the density rule (FR16): a folder of
// thirty scanned invoices is not a project just because it is uniform and
// recent. Only a marker makes such a folder a project signal.
var documentExtensions = map[string]bool{
	".pdf": true, ".docx": true, ".doc": true, ".epub": true, ".xlsx": true,
	".jpg": true, ".jpeg": true, ".png": true, ".heic": true,
}

// IsDocumentExtension reports whether ext (with the dot) is one of the
// document or image kinds the density rule ignores.
func IsDocumentExtension(ext string) bool { return documentExtensions[ext] }

// Kind is the verdict on a root.
type Kind string

const (
	KindProject   Kind = "project"
	KindDump      Kind = "dump"
	KindMixed     Kind = "mixed"
	KindAmbiguous Kind = "ambiguous"
	KindEmpty     Kind = "empty"
	// KindDeclined is not a shape: it is what remains when the user has
	// already said "not this one" about the root and nothing inside it is
	// left to offer (FR23).
	KindDeclined Kind = "declined"
)

// PortfolioSignal is evidence from immediate, same-shape project subfolders.
// It is independent of whether those folders already have Ori workspaces.
type PortfolioSignal struct {
	Shape    Shape
	Projects int
}

// Verdict is what the assistant concluded about a root and why.
type Verdict struct {
	Kind Kind
	// Reason is the one-line explanation shown under every offer (FR19).
	Reason string
	// Root is the root candidate's stats.
	Root Candidate
	// RootDump records whether the root met the dump rule (FR17), kept so the
	// verdict can be re-decided after declined candidates are removed.
	RootDump bool
	// Project is the candidate the offer names: the root or the top-ranked
	// subfolder. Nil unless Kind is project or mixed.
	Project *Candidate
	// Projects are every project-signal candidate in rank order (FR20). The
	// first is Project; the rest are kept for later offers.
	Projects []Candidate
	// Portfolio is derived from the unfiltered scan, even when an individual
	// project was declined: the root's shape evidence is still present.
	Portfolio *PortfolioSignal
	// LooseFiles and LooseKinds describe the root's direct children, for the
	// tidy branch of a mixed offer.
	LooseFiles int
	LooseKinds int
	Partial    bool
}

// LooseReason words the root's loose files the way a dump offer does
// ("40 loose files of 6 kinds"), for the tidy branch of a mixed offer.
func (v Verdict) LooseReason() string {
	return fmt.Sprintf("%s of %s", plural(v.LooseFiles, "loose file"), plural(v.LooseKinds, "kind"))
}

// DescribeCandidate words one candidate's contents and last edit, the way a
// project offer's reason does ("14 LaTeX files, edited yesterday").
func DescribeCandidate(c Candidate, now time.Time) string {
	return describeWork(c, now)
}

// projectSignal applies FR16 to one candidate.
func projectSignal(c Candidate, now time.Time) bool {
	if c.Backup {
		return false
	}
	if c.HasMarker() {
		return true
	}
	if c.DominantExtension == "" || IsDocumentExtension(c.DominantExtension) {
		return false
	}
	if c.FileCount < ProjectMinFiles || c.DominantShare < ProjectDominantShare {
		return false
	}
	return !c.NewestModTime.IsZero() && now.Sub(c.NewestModTime) <= ProjectRecentWindow
}

// dumpSignal applies FR17 to the root.
func dumpSignal(root Candidate) bool {
	return !root.HasMarker() && root.LooseFiles >= DumpMinLooseFiles && root.LooseKinds() >= DumpMinKinds
}

// Rank orders project-signal candidates: marker first, then most recent
// modification, then file count (FR20). Name breaks the remaining ties so
// the order is stable.
func Rank(candidates []Candidate) []Candidate {
	ranked := append([]Candidate{}, candidates...)
	sort.SliceStable(ranked, func(i, j int) bool {
		a, b := ranked[i], ranked[j]
		if a.HasMarker() != b.HasMarker() {
			return a.HasMarker()
		}
		if !a.NewestModTime.Equal(b.NewestModTime) {
			return a.NewestModTime.After(b.NewestModTime)
		}
		if a.FileCount != b.FileCount {
			return a.FileCount > b.FileCount
		}
		return a.Name < b.Name
	})
	return ranked
}

// Decide turns a scan result into a verdict (FR18). The conditions are
// checked in the order the requirement lists them: project, then mixed and
// dump, then empty, then ambiguous.
func Decide(r Result, now time.Time) Verdict {
	return decide(r, now, func(Candidate) bool { return false })
}

// Exclude re-decides the verdict without the candidates the user declined
// earlier (FR23): a declined subfolder is no longer a project signal, and a
// declined root is neither a project nor a dump, leaving only what sits
// inside it to offer.
func Exclude(r Result, now time.Time, declined func(c Candidate) bool) Verdict {
	if declined == nil {
		return Decide(r, now)
	}
	return decide(r, now, declined)
}

func decide(r Result, now time.Time, declined func(Candidate) bool) Verdict {
	root := r.RootCandidate()
	v := Verdict{
		Root:       root,
		LooseFiles: root.LooseFiles,
		LooseKinds: root.LooseKinds(),
		Partial:    r.Partial,
		Portfolio:  portfolioFromScan(r, now),
	}

	var subProjects []Candidate
	for _, c := range r.Subfolders() {
		if projectSignal(c, now) && !declined(c) {
			subProjects = append(subProjects, c)
		}
	}
	subProjects = Rank(subProjects)
	rootDeclined := declined(root)
	rootProject := !rootDeclined && projectSignal(root, now)
	// A root with no marker can only look like a project by the density of the
	// files under it. When those files sit in a subfolder that carries a marker
	// of its own, that subfolder is the project and the root is the folder that
	// holds it: a Documents folder with one repository in it is not the
	// repository. A root that holds a body of work directly keeps its signal.
	if rootProject && !root.HasMarker() && root.LooseExtensions[root.DominantExtension] < ProjectMinFiles {
		for _, c := range r.Subfolders() {
			if c.HasMarker() && projectSignal(c, now) {
				rootProject = false
				break
			}
		}
	}
	if rootProject && r.SoftwareRoot() {
		subProjects = nil
	}
	v.RootDump = !rootDeclined && dumpSignal(root)

	switch {
	case rootProject:
		v.Kind = KindProject
		v.Projects = append([]Candidate{root}, subProjects...)
	case v.RootDump && len(subProjects) >= 1, len(subProjects) >= 2:
		v.Kind = KindMixed
		v.Projects = subProjects
	case len(subProjects) == 1:
		v.Kind = KindProject
		v.Projects = subProjects
	case v.RootDump:
		v.Kind = KindDump
	case rootDeclined:
		v.Kind = KindDeclined
	case root.FileCount < EmptyMaxFiles:
		v.Kind = KindEmpty
	default:
		v.Kind = KindAmbiguous
	}
	if len(v.Projects) > 0 {
		top := v.Projects[0]
		v.Project = &top
	}
	v.Reason = reasonFor(v, r, now)
	return v
}

// IsProject reports whether a candidate carries a project signal (FR16): a
// known marker, or the density rule.
func IsProject(c Candidate, now time.Time) bool { return projectSignal(c, now) }

// IsCollection reports whether the scanned root holds separate projects that
// can be set up together: it carries no marker of its own and at least
// CollectionMinProjects of its immediate subfolders are projects. A root that
// is itself a project (a repository with packages, a session folder with its
// backups) is one project, however its subfolders look. Software projects do
// not count: each has a reviewed setup of its own, with its own assistant, and
// a folder of repositories keeps asking which one. Like the portfolio signal,
// this is read from the unfiltered scan: a declined subfolder is still evidence
// of the root's shape.
func IsCollection(r Result, now time.Time) bool {
	if r.RootCandidate().HasMarker() {
		return false
	}
	projects := 0
	for _, candidate := range r.Subfolders() {
		if projectSignal(candidate, now) && ShapeFor(candidate) != ShapeCode {
			projects += candidate.Projects()
		}
	}
	return projects >= CollectionMinProjects
}

// IsInbox reports whether an attached root is an inbox folder: the fallback
// below a collection and a recognized project. Nothing about the root's name
// counts; only the verdict does. The root is one when, without the candidates
// the user declined, it is a dump, an ambiguous or empty folder, a mixed one
// that is also a dump, or a project only by the density of files of no kind Ori
// knows (at the root or in one subfolder). A root the user declined is never one, and neither is
// a root that holds one project of a known kind. The dump thresholds do not
// gate it: attaching the folder is the ask.
func IsInbox(r Result, now time.Time, declined func(Candidate) bool) bool {
	if declined == nil {
		declined = func(Candidate) bool { return false }
	}
	if declined(r.RootCandidate()) || IsCollection(r, now) {
		return false
	}
	v := Exclude(r, now, declined)
	switch v.Kind {
	case KindDump, KindAmbiguous, KindEmpty:
		return true
	case KindMixed:
		// Projects beside loose files: the tidy hire leads only when the root is
		// a dump. Otherwise the project does (MixedHireLead).
		return v.RootDump
	case KindProject:
		return v.Project != nil && !knownProject(*v.Project)
	}
	return false
}

// knownProject is a project of a kind Ori has a name for: a marker of its own,
// or a dominant file kind with a shape.
func knownProject(c Candidate) bool {
	return c.Marker != nil || ShapeFor(c) != ""
}

func portfolioFromScan(r Result, now time.Time) *PortfolioSignal {
	counts := map[Shape]int{}
	for _, candidate := range r.Subfolders() {
		if !projectSignal(candidate, now) {
			continue
		}
		// A folder of project folders side by side is that many projects, as
		// the Base's own scan lists them (side-by-side-songs 27).
		if shape := ShapeFor(candidate); shape != "" {
			counts[shape] += candidate.Projects()
		}
	}
	var best *PortfolioSignal
	for shape, count := range counts {
		if count < PortfolioMinProjects {
			continue
		}
		if best == nil || count > best.Projects || count == best.Projects && shape < best.Shape {
			best = &PortfolioSignal{Shape: shape, Projects: count}
		}
	}
	return best
}

// IntegrationProjects counts the collection's project folders of one shape that
// a reviewed integration can set up (its marker or dominant extension is one the
// capability's integration declares), and names that integration. A collection
// of only other formats returns "" and 0: its projects are listed, never staffed.
func IntegrationProjects(r Result, shape Shape, now time.Time) (string, int) {
	key, count := "", 0
	for _, candidate := range r.Subfolders() {
		if !projectSignal(candidate, now) || ShapeFor(candidate) != shape {
			continue
		}
		markerName := ""
		if candidate.Marker != nil {
			markerName = candidate.Marker.Name
		}
		if row, ok := ProjectCapabilityFor(shape, markerName, candidate.DominantExtension); ok && row.Offer.IntegrationKey != "" {
			key = row.Offer.IntegrationKey
			count += candidate.Projects()
		}
	}
	return key, count
}

// ShapeBlueprint is one row of the shape → blueprint table in tables.go.
type ShapeBlueprint struct {
	Shape       Shape
	BlueprintID string
	// Label is the blueprint's display name, for the fallback note when it
	// is not installed.
	Label string
}

// BlueprintForShape returns the preferred blueprint for a shape, if the
// table names one. Shapes without a row start from the blank workspace.
func BlueprintForShape(shape Shape) (ShapeBlueprint, bool) {
	for _, row := range ShapeBlueprints {
		if row.Shape == shape {
			return row, true
		}
	}
	return ShapeBlueprint{}, false
}

// ShapeFor names the shape a project outcome should use for a candidate
// (FR28): the marker's shape when it has one, otherwise a document shape
// inferred from the dominant file kind, otherwise "" for the generic
// project blueprint.
func ShapeFor(c Candidate) Shape {
	if c.Marker != nil {
		return c.Marker.Shape
	}
	switch c.DominantExtension {
	case ".tex", ".md", ".docx":
		return ShapeManuscript
	case ".pdf", ".epub":
		return ShapeCorpus
	}
	return ""
}
