package personalassistant

import (
	"context"
	"fmt"
	"strings"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/emailsetup"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/specialist"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type CapabilityStatus string

const (
	CapabilityAvailable     CapabilityStatus = "available"
	CapabilityHealthyEmpty  CapabilityStatus = "healthy_empty"
	CapabilityNotConfigured CapabilityStatus = "not_configured"
	CapabilityUnavailable   CapabilityStatus = "unavailable"
	CapabilityRevoked       CapabilityStatus = "revoked"
)

type CapabilityCard struct {
	Key                  string           `json:"key"`
	Label                string           `json:"label"`
	Status               CapabilityStatus `json:"status"`
	Reason               string           `json:"reason,omitempty"`
	CanRead              string           `json:"can_read"`
	CanPropose           string           `json:"can_propose"`
	RequiresConfirmation string           `json:"requires_confirmation"`
	MappedWrite          bool             `json:"mapped_write"`
	ActionLabel          string           `json:"action_label"`
	ActionRoute          string           `json:"action_route"`
}

type CapabilityProjection struct {
	State string           `json:"state"`
	Cards []CapabilityCard `json:"cards"`
	// Suggestion is the domain workspace this user was told about during the
	// hire but has not created yet. Hiring deliberately creates no workspace
	// and runs no setup wizard, so this stays a suggestion the user acts on.
	// It is nil for a generic relationship, and disappears once the workspace
	// exists.
	Suggestion *CapabilitySuggestion `json:"suggestion,omitempty"`
}

// CapabilitySuggestion is one bounded post-hire recommendation. Its copy comes
// from the specialist mapping; its route is validated like any other.
type CapabilitySuggestion struct {
	TemplateID  string `json:"template_id"`
	Title       string `json:"title"`
	Body        string `json:"body"`
	ActionLabel string `json:"action_label"`
	ActionRoute string `json:"action_route"`
}

type EmailCapabilityStatus struct {
	Status CapabilityStatus
	Reason string
	Route  string
}

// EmailCapabilityReader answers "is email working?". Implementations judge the
// workspace mail is linked to, which is the user's Email Ops workspace, not the
// HQ workspace passed in when Email Ops exists.
type EmailCapabilityReader interface {
	EmailCapability(ctx context.Context, workspaceID string) EmailCapabilityStatus
}

// Calendar sources, mirroring calendarhttp.SourceKind.
const (
	CalendarSourceCalendarOps = "calendar_ops"
	CalendarSourceMac         = "mac"
)

// CalendarStationKey is the Personal HQ's Calendar station: a link to
// workspace.StationURL(<HQ slug>, CalendarStationKey) opens its panel.
const CalendarStationKey = "calendar-ops"

// CalendarCapabilityStatus is the Calendar card's answer, read from the one
// calendar resolver (calendarhttp.Handler.CalendarSource) without starting
// anything.
type CalendarCapabilityStatus struct {
	// Source is CalendarSourceCalendarOps, CalendarSourceMac, or empty when
	// nothing is connected.
	Source string
	// State is the source's state as the resolver last saw it.
	State string
	// WorkspaceSlug is the Calendar Ops workspace's: the one that answers, or
	// one that was never finished.
	WorkspaceSlug string
	// Unfinished: nothing is connected and a Calendar Ops workspace exists
	// that was never finished.
	Unfinished bool
	// MacOffered: nothing is connected and the calendars on this Mac can be
	// connected here.
	MacOffered bool
}

// CalendarCapabilityReader answers "where does the user's calendar come
// from?" for the Calendar card. It must not start a helper or a connector:
// the card is read on every page load.
type CalendarCapabilityReader interface {
	CalendarCapability(ctx context.Context, userID string) (CalendarCapabilityStatus, error)
}

type CapabilityService struct {
	relationships    *Service
	workspaces       workspace.Store
	email            EmailCapabilityReader
	calendar         CalendarCapabilityReader
	backups          dailybrief.BackupSource
	backupWorkspaces dailybrief.WorkspaceSource
}

// SetCalendarReader gives the Calendar card the calendar resolver. Unset, the
// card reads as unavailable. Startup wiring only.
func (s *CapabilityService) SetCalendarReader(reader CalendarCapabilityReader) {
	if s != nil {
		s.calendar = reader
	}
}

func NewCapabilityService(relationships *Service, workspaces workspace.Store, email EmailCapabilityReader) *CapabilityService {
	return &CapabilityService{relationships: relationships, workspaces: workspaces, email: email}
}

func (s *CapabilityService) Get(ctx context.Context, userID string) (*CapabilityProjection, error) {
	if s == nil || s.relationships == nil {
		return nil, fmt.Errorf("personal assistant: capability service is unavailable")
	}
	relationship, err := s.relationships.Get(ctx, strings.TrimSpace(userID))
	if err != nil {
		return nil, err
	}
	if relationship.State != APIStateActive && relationship.State != APIStatePaused {
		return &CapabilityProjection{State: string(relationship.State), Cards: []CapabilityCard{}}, nil
	}
	// An unrecognised persisted slug reads as no specialist, which is the
	// current fixed order and no suggestion.
	entry, hasSpecialist := specialist.Get(relationship.SpecialistSlug)
	emailCard := emailCapabilityCard(ctx, s.email, relationship.HQWorkspaceID)
	cards := []CapabilityCard{emailCard}
	workspaceCards, domainWorkspaceExists, hqSlug := s.workspaceCapabilityCards(userID, relationship.HQWorkspaceID, entry, hasSpecialist)
	calendarCard := s.calendarCapabilityCard(ctx, userID, hqSlug)
	cards = append(cards, calendarCard)
	cards = append(cards, workspaceCards...)
	if s.backups != nil {
		cards = append(cards, s.backupCapabilityCard(ctx, userID, relationship))
	}
	projection := &CapabilityProjection{State: string(relationship.State), Cards: cards}
	if !hasSpecialist {
		return projection, nil
	}
	projection.Cards = orderCapabilityCards(cards, entry.CapabilityOrder)
	if !domainWorkspaceExists && safeCapabilityRoute(entry.Suggestion.ActionRoute) {
		projection.Suggestion = &CapabilitySuggestion{
			TemplateID:  entry.SuggestedTemplateID,
			Title:       entry.Suggestion.Title,
			Body:        entry.Suggestion.Body,
			ActionLabel: entry.Suggestion.ActionLabel,
			ActionRoute: entry.Suggestion.ActionRoute,
		}
	}
	return projection, nil
}

// orderCapabilityCards puts the domain's preferred keys first, in the order it
// asked for. Keys the domain does not mention keep their existing relative
// order behind them, so a new card added to the projection later still appears
// on the specialist path without the mapping having to be updated.
func orderCapabilityCards(cards []CapabilityCard, order []string) []CapabilityCard {
	if len(order) == 0 {
		return cards
	}
	byKey := make(map[string]CapabilityCard, len(cards))
	for _, card := range cards {
		byKey[card.Key] = card
	}
	out := make([]CapabilityCard, 0, len(cards))
	placed := make(map[string]struct{}, len(cards))
	for _, key := range order {
		card, ok := byKey[key]
		if !ok {
			continue
		}
		if _, duplicate := placed[key]; duplicate {
			continue
		}
		placed[key] = struct{}{}
		out = append(out, card)
	}
	for _, card := range cards {
		if _, done := placed[card.Key]; done {
			continue
		}
		out = append(out, card)
	}
	return out
}

func emailCapabilityCard(ctx context.Context, reader EmailCapabilityReader, hqID string) CapabilityCard {
	card := CapabilityCard{
		Key: "email", Label: "Email", Status: CapabilityUnavailable, Reason: "source_unavailable",
		CanRead:              "Attention signals and message context from the mailbox linked to Email Ops.",
		CanPropose:           "Follow-ups and draft replies.",
		RequiresConfirmation: "No external email write is mapped in Personal Assistant v1.",
		// Setting up email is the setup card, whatever the account turns out to
		// be; a state with its own repair replaces this route below.
		MappedWrite: false, ActionLabel: "Set up email", ActionRoute: emailsetup.SetupURL,
	}
	if reader == nil {
		return card
	}
	status := reader.EmailCapability(ctx, hqID)
	card.Status, card.Reason = status.Status, status.Reason
	if safeCapabilityRoute(status.Route) {
		card.ActionRoute = status.Route
	}
	switch status.Status {
	case CapabilityAvailable:
		card.ActionLabel = "Review email connection"
	case CapabilityRevoked:
		card.ActionLabel = "Repair email connection"
	}
	return card
}

// calendarCapabilityCard is the Calendar card, answered by the one calendar
// resolver: it never looks at workspaces itself.
func (s *CapabilityService) calendarCapabilityCard(ctx context.Context, userID, hqSlug string) CapabilityCard {
	card := CapabilityCard{
		Key: "calendar", Label: "Calendar", Status: CapabilityNotConfigured,
		CanRead:              "Events exposed by an existing Calendar Ops connection.",
		CanPropose:           "Meeting preparation and internal follow-up records.",
		RequiresConfirmation: "No external calendar write is mapped in Personal Assistant v1.",
		// The unified creator's deep link with Calendar Ops preselected. The old
		// /construct?template= route no longer existed anywhere.
		MappedWrite: false, ActionLabel: "Set up Calendar Ops", ActionRoute: progression.CalendarOpsCreateURL,
	}
	if s.calendar == nil {
		card.Status, card.Reason = CapabilityUnavailable, "source_unavailable"
		return card
	}
	status, err := s.calendar.CalendarCapability(ctx, userID)
	if err != nil {
		card.Status, card.Reason = CapabilityUnavailable, "read_failed"
		return card
	}
	workspaceRoute := ""
	if safeWorkspaceCapabilitySlug(status.WorkspaceSlug) {
		workspaceRoute = "/workspaces/" + status.WorkspaceSlug
	}
	switch {
	case status.Source == CalendarSourceCalendarOps:
		card.Status, card.ActionLabel = CapabilityAvailable, "Open Calendar Ops"
		if workspaceRoute != "" {
			card.ActionRoute = workspaceRoute
		}
	case status.Source == CalendarSourceMac:
		// A read-only connection with no workspace and no agent: what the
		// card says the assistant can read and propose must be true of it
		// (FR39). Every state opens the station, which says what is wrong.
		macCalendarCardWords(&card)
		card.ActionLabel = "Open Calendar"
		card.ActionRoute = calendarStationRoute(hqSlug)
		switch status.State {
		case "ready":
			card.Status = CapabilityAvailable
		case "degraded":
			card.Status, card.Reason = CapabilityUnavailable, "temporarily_unavailable"
		default:
			card.Reason = status.State
		}
	case status.MacOffered && workspace.StationURL(hqSlug, CalendarStationKey) != "":
		// Nothing finished, and the calendars on this Mac can be connected
		// here: the door is the station, not the creator (FR39, FR48). The
		// station also offers to finish an unfinished Calendar Ops workspace.
		// The card says what that connection would give, not Calendar Ops'.
		macCalendarCardWords(&card)
		card.ActionLabel = "Connect calendar"
		card.ActionRoute = calendarStationRoute(hqSlug)
		if status.Unfinished {
			card.Reason = "connection_not_ready"
		}
	case status.Unfinished:
		card.Reason, card.ActionLabel = "connection_not_ready", "Finish Calendar Ops setup"
		if workspaceRoute != "" {
			card.ActionRoute = workspaceRoute
		}
	}
	return card
}

// macCalendarCardWords says what the assistant can read and propose through
// the calendars on this Mac: a read-only connection.
func macCalendarCardWords(card *CapabilityCard) {
	card.CanRead = "Today's meetings from the calendars you tick on this Mac: titles, times and places."
	card.CanPropose = "Nothing on your calendar: this connection only reads. Meeting prep needs Calendar Ops."
	card.RequiresConfirmation = "Ori cannot change this calendar."
}

// calendarStationRoute opens the Personal HQ with its Calendar station's
// panel open, or Home when there is no HQ to open.
func calendarStationRoute(hqSlug string) string {
	if route := workspace.StationURL(hqSlug, CalendarStationKey); route != "" {
		return route
	}
	return "/"
}

// workspaceCapabilityCards returns the two workspace-backed cards, the HQ's
// slug and, when a specialist is set, whether a workspace built from its
// suggested blueprint already exists — a suggestion to create something the
// user already created is noise.
func (s *CapabilityService) workspaceCapabilityCards(userID, hqID string, entry specialist.Entry, hasSpecialist bool) ([]CapabilityCard, bool, string) {
	projects := CapabilityCard{
		Key: "projects", Label: "Projects and workspaces", Status: CapabilityHealthyEmpty,
		CanRead:              "Bounded task, result, and activity summaries from your existing workspaces.",
		CanPropose:           "Internal tasks and follow-ups in a workspace you choose.",
		RequiresConfirmation: "Creating or starting work uses the existing confirmation gate.",
		MappedWrite:          true, ActionLabel: "Create or choose a workspace", ActionRoute: "/?create=1",
	}
	folders := CapabilityCard{
		Key: "folders", Label: "Approved folders", Status: CapabilityHealthyEmpty,
		CanRead:              "Only folders already approved on one of your workspaces.",
		CanPropose:           "Workspace-internal file organization where an installed capability supports it.",
		RequiresConfirmation: "Folder access and file-changing operations keep their existing approval gates.",
		MappedWrite:          false, ActionLabel: "Review workspace access", ActionRoute: "/",
	}
	if s.workspaces == nil {
		projects.Status, folders.Status = CapabilityUnavailable, CapabilityUnavailable
		projects.Reason, folders.Reason = "source_unavailable", "source_unavailable"
		// The workspace read failed, so whether the domain workspace exists is
		// unknown. Claiming it does not exist would push a create suggestion at
		// a user who may already have one; report it as present instead.
		return []CapabilityCard{projects, folders}, true, ""
	}
	workspaces, err := s.workspaces.ListActive()
	if err != nil {
		projects.Status, folders.Status = CapabilityUnavailable, CapabilityUnavailable
		projects.Reason, folders.Reason = "read_failed", "read_failed"
		return []CapabilityCard{projects, folders}, true, ""
	}
	projectCount := 0
	folderCount := 0
	domainWorkspaceExists := false
	hqSlug := ""
	for _, ws := range workspaces {
		if ws == nil || (strings.TrimSpace(ws.OwnerUserID) != "" && strings.TrimSpace(ws.OwnerUserID) != strings.TrimSpace(userID)) {
			continue
		}
		if ws.ID != hqID {
			projectCount++
		} else {
			hqSlug = ws.FolderSlug
		}
		if hasSpecialist && ws.TemplateProvenance != nil && entry.MatchesTemplate(ws.TemplateProvenance.TemplateID) {
			domainWorkspaceExists = true
		}
		if len(ws.DirectoryReferences) > 0 {
			folderCount += len(ws.DirectoryReferences)
			if safeWorkspaceCapabilitySlug(ws.FolderSlug) {
				folders.ActionRoute = "/workspaces/" + ws.FolderSlug + "?panel=settings"
			}
		}
	}
	if projectCount > 0 {
		projects.Status = CapabilityAvailable
		projects.ActionLabel = "Open workspace Map"
		projects.ActionRoute = "/"
	}
	if folderCount > 0 {
		folders.Status = CapabilityAvailable
		folders.ActionLabel = "Review approved folders"
	}
	return []CapabilityCard{projects, folders}, domainWorkspaceExists, hqSlug
}

func safeCapabilityRoute(route string) bool {
	return strings.HasPrefix(route, "/") && !strings.HasPrefix(route, "//") && !strings.ContainsAny(route, "\r\n")
}

func safeWorkspaceCapabilitySlug(slug string) bool {
	return slug != "" && !strings.Contains(slug, "/") && !strings.Contains(slug, "..") && !strings.ContainsAny(slug, "?#\r\n")
}
