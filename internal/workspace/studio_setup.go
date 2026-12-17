package workspace

import (
	"slices"
	"strings"
)

// StudioDraft is an owner's unfinished interview. A nil answer is unanswered,
// not an implicit "no preference". Agents never receive the draft.
type StudioDraft struct {
	DAWs      *StudioDAWs      `json:"daws,omitempty"`
	Templates *StudioTemplates `json:"templates,omitempty"`
	Resources *StudioResources `json:"resources,omitempty"`
	Workflow  *StudioWorkflow  `json:"workflow,omitempty"`
	Goal      *StudioGoal      `json:"goal,omitempty"`
}

type StudioDAWs struct {
	Apps         []string `json:"apps,omitempty"`
	Primary      string   `json:"primary,omitempty"`
	NoPreference bool     `json:"no_preference,omitempty"`
	// Earlier drafts answered both DAW questions in one step. Only the new
	// main-DAW-only save needs to stop before templates on resume.
	PendingOthers bool `json:"pending_others,omitempty"`
}

func (d *StudioDAWs) Complete() bool {
	return d != nil && !d.PendingOthers
}

type StudioResources struct {
	Items        []string `json:"items,omitempty"`
	NoPreference bool     `json:"no_preference,omitempty"`
}

type StudioDefaults struct {
	TempoBPM      int    `json:"tempo_bpm,omitempty"`
	TimeSignature string `json:"time_signature,omitempty"`
	SampleRateHz  int    `json:"sample_rate_hz,omitempty"`
	BitDepth      int    `json:"bit_depth,omitempty"`
}

type StudioWorkflow struct {
	StudioDefaults
	Approach     string `json:"approach,omitempty"`
	Genres       string `json:"genres,omitempty"`
	Naming       string `json:"naming,omitempty"`
	Location     string `json:"location,omitempty"`
	NoPreference bool   `json:"no_preference,omitempty"`
}

func (w StudioWorkflow) Empty() bool {
	w.NoPreference = false
	return w == (StudioWorkflow{})
}

type StudioGoal struct {
	Text         string `json:"text,omitempty"`
	NoPreference bool   `json:"no_preference,omitempty"`
}

func (d *StudioDraft) Clone() *StudioDraft {
	if d == nil {
		return nil
	}
	out := *d
	if d.DAWs != nil {
		apps := *d.DAWs
		apps.Apps = slices.Clone(apps.Apps)
		out.DAWs = &apps
	}
	if d.Templates != nil {
		t := *d.Templates
		t.Picks = slices.Clone(t.Picks)
		out.Templates = &t
	}
	if d.Resources != nil {
		r := *d.Resources
		r.Items = slices.Clone(r.Items)
		out.Resources = &r
	}
	if d.Workflow != nil {
		w := *d.Workflow
		out.Workflow = &w
	}
	if d.Goal != nil {
		g := *d.Goal
		out.Goal = &g
	}
	return &out
}

func (d *StudioDraft) validate() error {
	if d == nil {
		return nil
	}
	if a := d.DAWs; a != nil {
		if len(a.Apps) > HomeProfileMaxApps || a.NoPreference != (a.Primary == "") ||
			(a.Primary != "" && !slices.Contains(a.Apps, a.Primary)) {
			return invalidHomeProfile("studio primary app")
		}
		for i, id := range a.Apps {
			if !homeProfileIDPattern.MatchString(id) || slices.Contains(a.Apps[:i], id) {
				return invalidHomeProfile("studio app")
			}
		}
	}
	if r := d.Resources; r != nil {
		if r.NoPreference != (len(r.Items) == 0) {
			return invalidHomeProfile("studio resources")
		}
		for i, item := range r.Items {
			if !slices.Contains([]string{"samples", "kits", "loops", "references", "exports"}, item) || slices.Contains(r.Items[:i], item) {
				return invalidHomeProfile("studio resource")
			}
		}
	}
	if w := d.Workflow; w != nil {
		if w.NoPreference != w.Empty() || !homeProfileLine(w.Approach, 240, true) ||
			!homeProfileLine(w.Genres, 120, true) || !homeProfileLine(w.Naming, 120, true) ||
			!homeProfileLine(w.Location, 120, true) || strings.ContainsAny(w.Location, `/\`) ||
			!homeProfileLine(w.TimeSignature, 16, true) ||
			(w.TempoBPM != 0 && (w.TempoBPM < HomeProfileMinTempo || w.TempoBPM > HomeProfileMaxTempo)) ||
			(w.SampleRateHz != 0 && !containsInt(HomeProfileSampleRates, w.SampleRateHz)) ||
			(w.BitDepth != 0 && !containsInt(HomeProfileBitDepths, w.BitDepth)) {
			return invalidHomeProfile("studio workflow")
		}
	}
	// Session goals must fit the library's 500-byte field, including for non-ASCII input.
	if g := d.Goal; g != nil && (g.NoPreference != (g.Text == "") || len(g.Text) > 500 || !homeProfileLine(g.Text, 240, true)) {
		return invalidHomeProfile("studio goal")
	}
	return d.Templates.validate()
}
