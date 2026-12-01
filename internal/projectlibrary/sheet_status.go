package projectlibrary

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
)

// What a Home shows about its fills (docs/architecture/home-sheet.md): the
// newest request as it is now, how many rows are not filled in yet, and, when
// none can be, the one thing to update. A workspace with no sheet and no filler
// that names it has no status at all.

// FillStatus is that projection. Building it reads no folder and starts nothing.
type FillStatus struct {
	Request *FillRequest `json:"request,omitempty"`
	// Unfilled is how many rows a request made now would fill.
	Unfilled int `json:"unfilled"`
	// Reason is why a request made now would need the owner first (a
	// FillNeedsOwner reason), or "". Update is what to update when that is the
	// action, as the reviewed list names it.
	Reason string `json:"reason,omitempty"`
	Update string `json:"update,omitempty"`
}

// fillStanding is what the installed plugins can do for a Home's sheet: the
// fillers, or what must be updated first. offered is false for a Home the
// hand-off does not reach: it has no sheet and no filler names it, or no plugin
// on the reviewed list could fill it.
func fillStanding(installed []plugin.InstalledPlugin, scope Scope, sheet *homesheet.Declaration) (fillers map[string]filler, reason string, offered bool) {
	if fillers = fillersFrom(installed, scope, sheet); len(fillers) > 0 {
		return fillers, "", true
	}
	newest := 0 // The newest sheet schema a filler for this Home was written for.
	for _, candidate := range installed {
		if _, reviewed := reviewedintegration.ForPlugin(candidate.Name); !reviewed || !plugin.DeclaresSheetFill(candidate) {
			continue
		}
		if home := candidate.WorkspaceSurfaces.SheetFill.Home; home.ProviderPluginID == scope.ProviderID && home.ProgramID == scope.ProgramID {
			newest = max(newest, home.SheetSchemaVersion)
		}
	}
	switch {
	case newest > 0 && (sheet == nil || newest > sheet.SchemaVersion):
		return nil, FillPackageUpdate, true
	case sheet != nil && (newest > 0 || ReaderUpdateName(installed) != ""):
		return nil, FillPluginUpdate, true
	}
	return nil, "", false
}

// standing is fillStanding for a Home as it is now.
func (r *FillRunner) standing(scope Scope) (sheet *homesheet.Declaration, fillers map[string]filler, reason string, offered bool) {
	if r.host.Sheet != nil {
		sheet = r.host.Sheet(scope)
	}
	var installed []plugin.InstalledPlugin
	if r.roots.library.installed != nil {
		if list, err := r.roots.library.installed.List(); err == nil {
			installed = list
		}
	}
	fillers, reason, offered = fillStanding(installed, scope, sheet)
	return sheet, fillers, reason, offered
}

// Offered says the hand-off reaches this Home: a request would run, or say what
// must be updated first. It does not look at the Home's consent.
func (r *FillRunner) Offered(scope Scope) bool {
	if !r.ready() {
		return false
	}
	_, _, _, offered := r.standing(scope)
	return offered
}

// Status is what the Home shows, or nil for a Home the hand-off does not reach
// or whose details are off. The reason is looked at now, not taken from the
// newest request, so it goes away when the owner has acted on it.
func (r *FillRunner) Status(scope Scope) *FillStatus {
	plan, doc, err := r.survey(scope, nil)
	if err != nil {
		return nil
	}
	status := &FillStatus{Unfilled: len(plan.rows)}
	if latest, found := latestFill(doc); found {
		presented := r.presented(scope, latest)
		status.Request = &presented
	}
	if plan.reason == "" && len(plan.rows) > 0 && (status.Request == nil || status.Request.Ended()) {
		plan.reason = r.preflight(context.Background(), scope, &plan)
	}
	status.Reason = plan.reason
	status.Update = r.updateName(scope, plan.reason)
	return status
}

// FillOffer is what a Home that was never asked about its details is offered: how
// many rows a fill would be for once its owner has answered. Nothing is read for
// it, and it grants nothing.
type FillOffer struct {
	Rows int `json:"rows"`
}

// Offer is that offer, or nil: the Home was asked (its details are on, or were
// switched off), it is read-only, nothing installed fills it now, or no row needs
// it.
func (r *FillRunner) Offer(scope Scope) *FillOffer {
	if !r.ready() {
		return nil
	}
	doc, state, err := r.roots.library.readSnapshot(scope)
	if err != nil || !neverAsked(state) || !r.roots.library.writable(scope) {
		return nil
	}
	plan, err := r.surveyUnder(scope, doc, state, offeredGrant, nil)
	if err != nil || plan.reason != "" || len(plan.rows) == 0 {
		return nil
	}
	return &FillOffer{Rows: len(plan.rows)}
}

// updateName is what a FillPluginUpdate or a FillPackageUpdate asks to update.
func (r *FillRunner) updateName(scope Scope, reason string) string {
	name := ""
	switch reason {
	case FillPackageUpdate:
		provider, _ := reviewedintegration.HomeProviderFor(scope.ProviderID)
		return provider.DisplayName
	case FillPluginUpdate:
		if r.host.Team != nil {
			if team, ok := r.host.Team(scope); ok {
				name = team.PluginID
			}
		}
		if name == "" && r.roots.library.installed != nil {
			if installed, err := r.roots.library.installed.List(); err == nil {
				return ReaderUpdateName(installed)
			}
		}
	}
	if entry, reviewed := reviewedintegration.ForPlugin(name); reviewed {
		return entry.DisplayName
	}
	return ""
}

// wait returns a request once it has ended, or as it is when ctx ends first or
// nothing in this process is running it.
func (r *FillRunner) wait(ctx context.Context, scope Scope, request FillRequest) FillRequest {
	if request.ID == "" || request.Ended() {
		return request
	}
	r.claiming.Lock() // The request is recorded a moment before its run is.
	r.mu.Lock()
	job := r.running[scope.HomeID]
	r.mu.Unlock()
	r.claiming.Unlock()
	if job == nil || job.id != request.ID {
		if doc, err := r.roots.library.Read(scope); err == nil {
			for _, stored := range doc.FillRequests {
				if stored.ID == request.ID {
					return r.presented(scope, stored)
				}
			}
		}
		return request
	}
	select {
	case <-ctx.Done():
		return request
	case <-job.done:
		return job.final
	}
}
