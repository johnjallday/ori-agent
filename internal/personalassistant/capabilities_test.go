package personalassistant

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

type capabilityEmail struct{ status EmailCapabilityStatus }

func (s capabilityEmail) EmailCapability(context.Context, string) EmailCapabilityStatus {
	return s.status
}

// capabilityCalendar stands in for the calendar resolver.
type capabilityCalendar struct {
	status CalendarCapabilityStatus
	err    error
	users  []string
}

func (c *capabilityCalendar) CalendarCapability(_ context.Context, userID string) (CalendarCapabilityStatus, error) {
	c.users = append(c.users, userID)
	return c.status, c.err
}

func TestCapabilityService_ProjectsExistingSourcesWithoutGrantingAnything(t *testing.T) {
	service, _, _, _, _ := serviceMatrixFixture(StatusActive)
	workspaces := workspace.NewInMemoryStore()
	hq := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Personal HQ"})
	hq.ID, hq.FolderSlug, hq.OwnerUserID = "hq-local", "personal-hq", "local"
	hq.DirectoryReferences = []workspace.DirectoryReference{{ID: "folder-1", Name: "Approved", Path: "files"}}
	project := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Launch"})
	project.ID, project.FolderSlug, project.OwnerUserID = "project-1", "launch", "local"
	calendar := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Calendar Ops"})
	calendar.ID, calendar.FolderSlug, calendar.OwnerUserID = "calendar-1", "calendar-ops", "local"
	calendar.SetTemplateProvenance(&workspace.TemplateProvenance{TemplateID: "calendar-ops", Builtin: true})
	if err := calendar.UpsertMCPBinding(workspace.MCPBinding{
		ID: "calendar-binding", ServerName: "calendar", Enabled: true,
		CapabilityMappings: []workspace.CapabilityMapping{{
			Capability: "calendar",
			Operations: map[string]workspace.OperationMapping{
				"list_calendars": {Tool: "calendar_list"},
				"list_events":    {Tool: "events_list"},
			},
		}},
	}); err != nil {
		t.Fatal(err)
	}
	foreign := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Foreign Calendar"})
	foreign.ID, foreign.FolderSlug, foreign.OwnerUserID = "foreign", "foreign-calendar", "another-user"
	foreign.SetTemplateProvenance(&workspace.TemplateProvenance{TemplateID: "calendar-ops", Builtin: true})
	for _, ws := range []*workspace.Workspace{hq, project, calendar, foreign} {
		if err := workspaces.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	capabilities := NewCapabilityService(service, workspaces, capabilityEmail{status: EmailCapabilityStatus{
		Status: CapabilityAvailable, Route: "https://evil.example/steal",
	}})
	capabilities.SetCalendarReader(&capabilityCalendar{status: CalendarCapabilityStatus{Source: CalendarSourceCalendarOps, State: "ready", WorkspaceSlug: "calendar-ops"}})
	projection, err := capabilities.Get(context.Background(), "local")
	if err != nil || len(projection.Cards) != 4 {
		t.Fatalf("capabilities=%+v err=%v", projection, err)
	}
	cards := map[string]CapabilityCard{}
	for _, card := range projection.Cards {
		cards[card.Key] = card
		if card.ActionRoute == "https://evil.example/steal" || card.CanRead == "" || card.CanPropose == "" || card.RequiresConfirmation == "" {
			t.Fatalf("unsafe/incomplete card: %+v", card)
		}
	}
	if cards["email"].Status != CapabilityAvailable || cards["calendar"].Status != CapabilityAvailable ||
		cards["projects"].Status != CapabilityAvailable || cards["folders"].Status != CapabilityAvailable {
		t.Fatalf("healthy source states=%+v", cards)
	}
}

func TestCapabilityService_DistinguishesEmptyRevokedAndPreHire(t *testing.T) {
	service, _, _, _, _ := serviceMatrixFixture(StatusPaused)
	workspaces := workspace.NewInMemoryStore()
	hq := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Personal HQ"})
	hq.ID, hq.OwnerUserID = "hq-local", "local"
	if err := workspaces.Save(hq); err != nil {
		t.Fatal(err)
	}
	capabilities := NewCapabilityService(service, workspaces, capabilityEmail{status: EmailCapabilityStatus{
		Status: CapabilityRevoked, Reason: "credential_revoked", Route: "/settings#google-account",
	}})
	capabilities.SetCalendarReader(&capabilityCalendar{})
	projection, err := capabilities.Get(context.Background(), "local")
	if err != nil {
		t.Fatal(err)
	}
	if projection.Cards[0].Status != CapabilityRevoked || projection.Cards[1].Status != CapabilityNotConfigured ||
		projection.Cards[2].Status != CapabilityHealthyEmpty || projection.Cards[3].Status != CapabilityHealthyEmpty {
		t.Fatalf("empty/revoked states=%+v", projection.Cards)
	}
	// With no Calendar Ops workspace, Set up opens the creator with the
	// blueprint preselected: a route that exists (starter missions FR41).
	if calendar := projection.Cards[1]; calendar.ActionLabel != "Set up Calendar Ops" ||
		calendar.ActionRoute != "/?create=1&blueprint=calendar-ops" {
		t.Fatalf("calendar setup action = %q %q", calendar.ActionLabel, calendar.ActionRoute)
	}

	preHire, _, _, _, _ := serviceMatrixFixture(StatusNotHired)
	projection, err = NewCapabilityService(preHire, workspaces, nil).Get(context.Background(), "local")
	if err != nil || len(projection.Cards) != 0 {
		t.Fatalf("pre-hire capabilities=%+v err=%v", projection, err)
	}
}

// Setting up email opens the setup card; a state with its own repair keeps the
// route the readiness owner named.
func TestCapabilityService_EmailCardRoutes(t *testing.T) {
	const cardURL = "/?setup=email"
	service, _, _, _, _ := serviceMatrixFixture(StatusActive)
	workspaces := workspace.NewInMemoryStore()
	cases := []struct {
		name      string
		status    EmailCapabilityStatus
		wantRoute string
		wantLabel string
	}{
		{"not configured, no repair named", EmailCapabilityStatus{Status: CapabilityNotConfigured}, cardURL, "Set up email"},
		{"not configured, the card named", EmailCapabilityStatus{Status: CapabilityNotConfigured, Route: cardURL}, cardURL, "Set up email"},
		{"not configured, a vault to unlock", EmailCapabilityStatus{Status: CapabilityNotConfigured, Route: "/vaults"}, "/vaults", "Set up email"},
		{"unavailable", EmailCapabilityStatus{Status: CapabilityUnavailable}, cardURL, "Set up email"},
		{"available stays a review", EmailCapabilityStatus{Status: CapabilityAvailable, Route: "/workspaces/email-ops"}, "/workspaces/email-ops", "Review email connection"},
		{"revoked stays a repair", EmailCapabilityStatus{Status: CapabilityRevoked, Route: "/settings#google-account"}, "/settings#google-account", "Repair email connection"},
		{"an unsafe route is ignored", EmailCapabilityStatus{Status: CapabilityNotConfigured, Route: "//evil.example"}, cardURL, "Set up email"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			projection, err := NewCapabilityService(service, workspaces, capabilityEmail{status: test.status}).Get(context.Background(), "local")
			if err != nil {
				t.Fatal(err)
			}
			email := projection.Cards[0]
			if email.Key != "email" || email.ActionRoute != test.wantRoute || email.ActionLabel != test.wantLabel || email.Status != test.status.Status {
				t.Fatalf("email card = %+v, want route %q label %q", email, test.wantRoute, test.wantLabel)
			}
		})
	}
	projection, err := NewCapabilityService(service, workspaces, nil).Get(context.Background(), "local")
	if err != nil || projection.Cards[0].ActionRoute != cardURL {
		t.Fatalf("with no reader the card = %+v, %v; want the setup card", projection.Cards[0], err)
	}
}

// The Calendar card asks the one calendar resolver and never scans workspaces
// itself (FR21): a Calendar Ops workspace answers as before, a Mac connection
// reads Available and opens the HQ's Calendar station.
func TestCapabilityService_CalendarCardAsksTheCalendarResolver(t *testing.T) {
	service, _, _, _, _ := serviceMatrixFixture(StatusActive)
	workspaces := workspace.NewInMemoryStore()
	hq := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Personal HQ"})
	hq.ID, hq.FolderSlug, hq.OwnerUserID = "hq-local", "personal-hq", "local"
	// A Calendar Ops workspace the card must not judge for itself.
	stale := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Calendar Ops"})
	stale.ID, stale.FolderSlug, stale.OwnerUserID = "calendar-1", "calendar-ops", "local"
	stale.SetTemplateProvenance(&workspace.TemplateProvenance{TemplateID: "calendar-ops", Builtin: true})
	for _, ws := range []*workspace.Workspace{hq, stale} {
		if err := workspaces.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	cases := []struct {
		name       string
		reader     *capabilityCalendar
		wantStatus CapabilityStatus
		wantReason string
		wantLabel  string
		wantRoute  string
	}{
		{"calendar ops", &capabilityCalendar{status: CalendarCapabilityStatus{Source: CalendarSourceCalendarOps, State: "auth_required", WorkspaceSlug: "calendar-ops"}},
			CapabilityAvailable, "", "Open Calendar Ops", "/workspaces/calendar-ops"},
		{"mac", &capabilityCalendar{status: CalendarCapabilityStatus{Source: CalendarSourceMac, State: "ready"}},
			CapabilityAvailable, "", "Open Calendar", "/workspaces/personal-hq?station=calendar-ops"},
		{"mac with access off", &capabilityCalendar{status: CalendarCapabilityStatus{Source: CalendarSourceMac, State: "access_denied"}},
			CapabilityNotConfigured, "access_denied", "Open Calendar", "/workspaces/personal-hq?station=calendar-ops"},
		{"mac temporarily unavailable", &capabilityCalendar{status: CalendarCapabilityStatus{Source: CalendarSourceMac, State: "degraded"}},
			CapabilityUnavailable, "temporarily_unavailable", "Open Calendar", "/workspaces/personal-hq?station=calendar-ops"},
		{"nothing connected on a Mac", &capabilityCalendar{status: CalendarCapabilityStatus{MacOffered: true}},
			CapabilityNotConfigured, "", "Connect calendar", "/workspaces/personal-hq?station=calendar-ops"},
		{"unfinished calendar ops on a Mac", &capabilityCalendar{status: CalendarCapabilityStatus{MacOffered: true, Unfinished: true, WorkspaceSlug: "calendar-ops"}},
			CapabilityNotConfigured, "connection_not_ready", "Connect calendar", "/workspaces/personal-hq?station=calendar-ops"},
		{"unfinished calendar ops", &capabilityCalendar{status: CalendarCapabilityStatus{Unfinished: true, WorkspaceSlug: "calendar-ops"}},
			CapabilityNotConfigured, "connection_not_ready", "Finish Calendar Ops setup", "/workspaces/calendar-ops"},
		{"nothing connected", &capabilityCalendar{},
			CapabilityNotConfigured, "", "Set up Calendar Ops", "/?create=1&blueprint=calendar-ops"},
		{"the resolver failed", &capabilityCalendar{err: context.DeadlineExceeded},
			CapabilityUnavailable, "read_failed", "Set up Calendar Ops", "/?create=1&blueprint=calendar-ops"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			capabilities := NewCapabilityService(service, workspaces, nil)
			capabilities.SetCalendarReader(tc.reader)
			projection, err := capabilities.Get(context.Background(), "local")
			if err != nil {
				t.Fatal(err)
			}
			var card CapabilityCard
			for _, c := range projection.Cards {
				if c.Key == "calendar" {
					card = c
				}
			}
			if card.Status != tc.wantStatus || card.Reason != tc.wantReason || card.ActionLabel != tc.wantLabel || card.ActionRoute != tc.wantRoute {
				t.Fatalf("calendar card = %+v", card)
			}
			if (tc.reader.status.Source == CalendarSourceMac || tc.reader.status.MacOffered) &&
				(strings.Contains(card.CanRead, "Calendar Ops connection") || !strings.Contains(card.CanPropose, "only reads")) {
				t.Fatalf("a Mac connection's card must describe a read-only connection: %+v", card)
			}
			if len(tc.reader.users) != 1 || tc.reader.users[0] != "local" {
				t.Fatalf("the card asks the resolver once for the user: %v", tc.reader.users)
			}
		})
	}

	// No Personal HQ to open: the door leads where it always did.
	noHQ := workspace.NewInMemoryStore()
	if err := noHQ.Save(stale); err != nil {
		t.Fatal(err)
	}
	capabilities := NewCapabilityService(service, noHQ, nil)
	capabilities.SetCalendarReader(&capabilityCalendar{status: CalendarCapabilityStatus{MacOffered: true}})
	projection, err := capabilities.Get(context.Background(), "local")
	if err != nil {
		t.Fatal(err)
	}
	if card := projection.Cards[1]; card.ActionLabel != "Set up Calendar Ops" || card.ActionRoute != "/?create=1&blueprint=calendar-ops" {
		t.Fatalf("with no HQ the card keeps today's creator: %+v", card)
	}

	projection, err = NewCapabilityService(service, workspaces, nil).Get(context.Background(), "local")
	if err != nil {
		t.Fatal(err)
	}
	if card := projection.Cards[1]; card.Key != "calendar" || card.Status != CapabilityUnavailable || card.Reason != "source_unavailable" {
		t.Fatalf("with no resolver the card is unavailable, never guessed: %+v", card)
	}
}

func capabilityKeys(cards []CapabilityCard) []string {
	keys := make([]string, 0, len(cards))
	for _, card := range cards {
		keys = append(keys, card.Key)
	}
	return keys
}

func capabilityFixture(t *testing.T, slug string) *CapabilityProjection {
	t.Helper()
	service, store, _, _, _ := serviceMatrixFixture(StatusActive)
	store.state.SpecialistSlug = slug
	workspaces := workspace.NewInMemoryStore()
	hq := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Personal HQ"})
	hq.ID, hq.FolderSlug, hq.OwnerUserID = "hq-local", "personal-hq", "local"
	if err := workspaces.Save(hq); err != nil {
		t.Fatal(err)
	}
	projection, err := NewCapabilityService(service, workspaces, nil).Get(context.Background(), "local")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	return projection
}

// The generic order is today's shipped order and must not move.
func TestCapabilityService_GenericCardOrderIsUnchanged(t *testing.T) {
	for _, slug := range []string{"", "retired_domain"} {
		projection := capabilityFixture(t, slug)
		if got := capabilityKeys(projection.Cards); !slices.Equal(got, []string{"email", "calendar", "projects", "folders"}) {
			t.Fatalf("slug %q: card order = %v", slug, got)
		}
		if projection.Suggestion != nil {
			t.Fatalf("slug %q: unexpected suggestion %+v", slug, projection.Suggestion)
		}
	}
}

func TestCapabilityService_SpecialistCardOrderPutsTheDomainFirst(t *testing.T) {
	projection := capabilityFixture(t, "music_production")
	// A producer's own work comes before email and calendar.
	if got := capabilityKeys(projection.Cards); !slices.Equal(got, []string{"projects", "folders", "calendar", "email"}) {
		t.Fatalf("card order = %v", got)
	}
	// Reordering must not drop, duplicate, or invent a card.
	if len(projection.Cards) != 4 {
		t.Fatalf("card count = %d", len(projection.Cards))
	}
}

func TestOrderCapabilityCardsKeepsUnmentionedCardsBehind(t *testing.T) {
	cards := []CapabilityCard{{Key: "email"}, {Key: "calendar"}, {Key: "projects"}, {Key: "folders"}}

	// An order naming only some keys leaves the rest in their existing order,
	// so a card added to the projection later still appears.
	got := capabilityKeys(orderCapabilityCards(cards, []string{"projects"}))
	if !slices.Equal(got, []string{"projects", "email", "calendar", "folders"}) {
		t.Fatalf("partial order = %v", got)
	}
	// Unknown and duplicated keys are ignored rather than producing a hole or
	// a repeated card.
	got = capabilityKeys(orderCapabilityCards(cards, []string{"folders", "nope", "folders", "email"}))
	if !slices.Equal(got, []string{"folders", "email", "calendar", "projects"}) {
		t.Fatalf("noisy order = %v", got)
	}
	got = capabilityKeys(orderCapabilityCards(cards, nil))
	if !slices.Equal(got, []string{"email", "calendar", "projects", "folders"}) {
		t.Fatalf("empty order = %v", got)
	}
}

func TestCapabilityService_SuggestsTheDomainWorkspaceUntilItExists(t *testing.T) {
	projection := capabilityFixture(t, "music_production")
	if projection.Suggestion == nil {
		t.Fatal("expected a post-hire workspace suggestion")
	}
	if projection.Suggestion.TemplateID != "reaper-song" {
		t.Fatalf("suggested template = %q", projection.Suggestion.TemplateID)
	}
	if !strings.HasPrefix(projection.Suggestion.ActionRoute, "/") {
		t.Fatalf("suggestion route must be app-relative: %q", projection.Suggestion.ActionRoute)
	}
	if projection.Suggestion.Title == "" || projection.Suggestion.ActionLabel == "" {
		t.Fatalf("suggestion = %+v", projection.Suggestion)
	}

	// Once the studio workspace exists the suggestion is noise. A blueprint
	// published by a plugin carries a namespaced template ID.
	service, store, _, _, _ := serviceMatrixFixture(StatusActive)
	store.state.SpecialistSlug = "music_production"
	workspaces := workspace.NewInMemoryStore()
	hq := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Personal HQ"})
	hq.ID, hq.FolderSlug, hq.OwnerUserID = "hq-local", "personal-hq", "local"
	studio := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Ivory"})
	studio.ID, studio.FolderSlug, studio.OwnerUserID = "studio-1", "ivory", "local"
	studio.SetTemplateProvenance(&workspace.TemplateProvenance{TemplateID: "plugin:reaper-plugin:reaper-song"})
	for _, ws := range []*workspace.Workspace{hq, studio} {
		if err := workspaces.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	withStudio, err := NewCapabilityService(service, workspaces, nil).Get(context.Background(), "local")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if withStudio.Suggestion != nil {
		t.Fatalf("suggestion should disappear once the workspace exists: %+v", withStudio.Suggestion)
	}
	// The domain ordering still applies.
	if got := capabilityKeys(withStudio.Cards); !slices.Equal(got, []string{"projects", "folders", "calendar", "email"}) {
		t.Fatalf("card order = %v", got)
	}
}
