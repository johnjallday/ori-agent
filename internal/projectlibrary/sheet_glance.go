package projectlibrary

// What a Base's plugin page may know of its fills (page-asks-to-learn,
// docs/plugin-dashboards.md "Filling in a Base's projects"): the standing that
// Team and settings' line is drawn from, Status and then Offer in the order the
// Base's summary reads them, reduced to a state, counts and a fixed code. It is
// not a second survey, and it carries no name, path, value, time or id.

// The states of a glance. A quiet Base is one state, so a page cannot tell
// details switched off from a read-only Base or one nothing installed fills.
const (
	GlanceNone       = "none"
	GlanceOffer      = "offer"
	GlanceWaiting    = "waiting"
	GlanceRunning    = "running"
	GlanceNeedsOwner = "needs_owner"
)

// FillGlance is that projection.
type FillGlance struct {
	State string
	// Rows is how many rows a fill would fill now (offer, waiting,
	// needs_owner), or how many the running fill is for.
	Rows int
	// Reason is the FillNeedsOwner reason, with GlanceNeedsOwner only.
	Reason string
	// Last is the newest fill that ran and ended, or nil.
	Last *FillGlanceLast
}

// FillGlanceLast is what the newest fill that ran came to. Rows is Filled +
// Empty + Unread: Filled gave a value, Empty was read with nothing to fill in,
// Unread was not read (too large, unreadable, failed, changed, or left).
type FillGlanceLast struct {
	Rows, Filled, Empty, Unread int
}

// needsOwnerReasons are the reasons a glance passes on. A reason outside them
// is still needs_owner, without one.
var needsOwnerReasons = map[string]bool{
	FillNoModel: true, FillNoAssistant: true, FillAssistantMissing: true,
	FillPluginUpdate: true, FillPackageUpdate: true,
}

// Glance is what a Base's plugin page may know of its fills now. It reads what
// Status and Offer read, grants nothing and starts nothing. A read-only Base is
// quiet, as Team and settings shows it no line.
func (r *FillRunner) Glance(scope Scope) FillGlance {
	quiet := FillGlance{State: GlanceNone}
	if !r.ready() || !r.roots.library.writable(scope) {
		return quiet
	}
	status := r.Status(scope)
	if status == nil {
		if offer := r.Offer(scope); offer != nil && offer.Rows > 0 {
			return FillGlance{State: GlanceOffer, Rows: offer.Rows}
		}
		return quiet
	}
	glance := quiet
	if request := status.Request; request != nil {
		if !request.Ended() {
			return FillGlance{State: GlanceRunning, Rows: max(request.Rows, 0)}
		}
		if !r.endedBeforeConsent(scope, *request) {
			glance.Last = glanceLast(*request)
		}
	}
	switch {
	case status.Reason != "":
		glance.State, glance.Rows = GlanceNeedsOwner, max(status.Unfilled, 0)
		if needsOwnerReasons[status.Reason] {
			glance.Reason = status.Reason
		}
	case status.Unfilled > 0:
		glance.State, glance.Rows = GlanceWaiting, status.Unfilled
	}
	return glance
}

// endedBeforeConsent says a request ended before the Base's current consent
// was given: the details were switched off since (which clears what that fill
// read) and on again, so what it came to no longer stands.
func (r *FillRunner) endedBeforeConsent(scope Scope, request FillRequest) bool {
	if request.EndedAt == nil {
		return false
	}
	home, err := r.roots.library.workspaces.Get(scope.HomeID)
	if err != nil || home == nil {
		return false
	}
	return request.EndedAt.Before(consentGivenAt(home.GetAssistantProgramState()))
}

// glanceLast is what an ended request came to, or nil for one that did no work:
// a request that needed the owner first, or one with no rows.
func glanceLast(request FillRequest) *FillGlanceLast {
	switch request.State {
	case FillCompleted, FillStopped, FillCanceled:
	default:
		return nil
	}
	if request.Rows <= 0 {
		return nil
	}
	read := min(max(request.Counts.Filled, 0), request.Rows)
	empty := min(max(request.Counts.Empty, 0), read)
	return &FillGlanceLast{Rows: request.Rows, Filled: read - empty, Empty: empty, Unread: request.Rows - read}
}
