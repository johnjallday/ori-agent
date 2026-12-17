package homeprofile

import (
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Confirm only the server's reviewed draft, atomically with the existing rows.
// No grant, tool call, folder or project change is part of this write.
func confirmStudio(p *workspace.HomeProfile, appID string, listing *workspace.StudioListing, signatures []Option, now time.Time) error {
	d := p.StudioDraft
	if d == nil || !d.DAWs.Complete() || d.Templates == nil || d.Resources == nil || d.Goal == nil {
		return ErrInvalid
	}
	if err := validateStudioStart(d, appID, listing); err != nil {
		return err
	}
	apps := studioApps(p)
	for _, id := range d.DAWs.Apps {
		index := slices.IndexFunc(apps, func(app Option) bool { return app.Value == id })
		if index < 0 {
			return ErrChanged
		}
		if _, listed := p.App(id); !listed {
			p.Apps = append(p.Apps, workspace.HomeProfileApp{ID: id, Name: apps[index].Label})
		}
	}
	for i := range p.Apps {
		app := &p.Apps[i]
		if !slices.Contains(d.DAWs.Apps, app.ID) {
			app.ConfirmedAt = nil
		}
	}
	// A manually added row isn't a detection. Retain only real sightings,
	// explicit exclusions and rows still needed by the owner or a listing.
	p.Apps = slices.DeleteFunc(p.Apps, func(a workspace.HomeProfileApp) bool {
		return !a.Hidden && !a.Detected && a.DetectedAt == nil && !slices.Contains(d.DAWs.Apps, a.ID) &&
			(p.Templates == nil || p.Templates.AppID != a.ID || p.Templates.ReadAt == nil)
	})
	sortByToolTable(p.Apps)
	if _, _, err := applyAppEdits(p, FieldsInput{ConfirmApps: d.DAWs.Apps}, now); err != nil {
		return err
	}
	if _, err := applyMainApp(p, d.DAWs.Primary, now); err != nil {
		return err
	}
	// A skipped workflow is not an instruction to clear any saved defaults.
	prefs := &workspace.StudioPreferences{
		Templates: *d.Templates, Resources: *d.Resources, Goal: *d.Goal, WorkflowSkipped: d.Workflow == nil,
	}
	if w := d.Workflow; w != nil {
		if err := confirmWorkflowDefaults(p, w, signatures, now); err != nil {
			return err
		}
		prefs.Approach, prefs.Genres, prefs.Naming, prefs.Location = w.Approach, w.Genres, w.Naming, w.Location
	}
	p.Studio = prefs
	p.StudioDraft = nil
	return nil
}

func confirmWorkflowDefaults(p *workspace.HomeProfile, w *workspace.StudioWorkflow, signatures []Option, now time.Time) error {
	// A removed blueprint cannot erase a saved signature on an unrelated edit.
	if sig := w.TimeSignature; sig != "" && !optionAllowed(signatures, sig) {
		if p.Defaults == nil || p.Defaults.TimeSignature != sig {
			return ErrChanged
		}
		signatures = append(slices.Clone(signatures), Option{Value: sig})
	}
	_, err := applyDefaults(p, w.StudioDefaults, signatures, now)
	return err
}
