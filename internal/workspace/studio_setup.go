package workspace

import "slices"

// StudioDraft is an owner's unfinished interview. A nil answer is unanswered,
// not an implicit "no preference". Agents never receive the draft.
type StudioDraft struct {
	DAWs      *StudioDAWs      `json:"daws,omitempty"`
	Templates *StudioTemplates `json:"templates,omitempty"`
}

type StudioDAWs struct {
	Apps         []string `json:"apps,omitempty"`
	Primary      string   `json:"primary,omitempty"`
	NoPreference bool     `json:"no_preference,omitempty"`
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
	return d.Templates.validate()
}
