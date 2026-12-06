package calendar

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestGoogleCalendarPreset_Shape(t *testing.T) {
	p := GoogleCalendarPreset()
	if p.ID != GoogleCalendarPresetID || p.ServerName != GoogleCalendarServerName {
		t.Fatalf("unexpected preset identity: %+v", p)
	}
	if p.Transport != StreamableHTTPTransport {
		t.Fatalf("preset transport = %q, want %q", p.Transport, StreamableHTTPTransport)
	}
	if p.URL != GoogleCalendarMCPURL {
		t.Fatalf("preset URL = %q, want the official endpoint", p.URL)
	}
	if !p.DeveloperPreview {
		t.Fatal("Google Calendar preset must be marked developer_preview")
	}
	if len(p.Prerequisites) == 0 {
		t.Fatal("preset must explain the Cloud project/API/consent/redirect prerequisites")
	}
	if !strings.HasPrefix(p.URL, "https://") {
		t.Fatalf("preset endpoint must be HTTPS, got %q", p.URL)
	}
}

// TestGoogleCalendarPreset_NoEmbeddedSecret is the FR2/3.4 guard: the shipped
// preset must never embed OAuth client credentials. Assert against the
// serialized form so a future field addition can't sneak a secret in.
func TestGoogleCalendarPreset_NoEmbeddedSecret(t *testing.T) {
	data, err := json.Marshal(GoogleCalendarPreset())
	if err != nil {
		t.Fatalf("marshal preset: %v", err)
	}
	lower := strings.ToLower(string(data))
	for _, banned := range []string{"client_secret", "clientsecret", "client_id", "clientid", "refresh_token", "access_token", "auth_ref"} {
		if strings.Contains(lower, banned) {
			t.Fatalf("shipped preset must not contain %q; serialized form: %s", banned, data)
		}
	}
}

func TestFindPreset(t *testing.T) {
	if _, ok := FindPreset(GoogleCalendarPresetID); !ok {
		t.Fatal("expected to find the google-calendar preset")
	}
	if _, ok := FindPreset("does-not-exist"); ok {
		t.Fatal("expected no preset for an unknown id")
	}
}

func TestShippedPresets_AllCredentialFree(t *testing.T) {
	// Guard against credential-bearing KEYS, not the word "secret" in prose:
	// the prerequisite copy legitimately tells the user to have their own
	// "client secret" ready.
	bannedKeys := []string{"client_secret", "clientsecret", "client_id", "clientid", "refresh_token", "access_token", "auth_ref"}
	for _, p := range ShippedPresets() {
		data, _ := json.Marshal(p)
		lower := strings.ToLower(string(data))
		for _, banned := range bannedKeys {
			if strings.Contains(lower, banned) {
				t.Fatalf("preset %q serialized form contains credential key %q: %s", p.ID, banned, data)
			}
		}
	}
}

func TestMacCalendarsPreset_NamesTheHelperAndCarriesAValidMapping(t *testing.T) {
	p, ok := FindPreset(MacCalendarsPresetID)
	if !ok || !p.Local || p.DeveloperPreview || len(p.Prerequisites) != 0 || p.URL != "" {
		t.Fatalf("Mac preset: %+v", p)
	}
	if p.Command != "ori:mac-calendars" || strings.Contains(p.Command, "/") || strings.Join(p.Args, " ") != "mcp" {
		t.Fatalf("the preset must name the helper, never locate it: %q %v", p.Command, p.Args)
	}
	data, _ := json.Marshal(p)
	if strings.Contains(string(data), "ori:mac-calendars") || strings.Contains(strings.ToLower(string(data)), "oauth") {
		t.Fatalf("the page needs neither the command nor any OAuth wording: %s", data)
	}

	mapping, ok := BuiltInMapping(p.ServerName)
	if !ok {
		t.Fatal("the Mac connector ships its mapping")
	}
	if err := ValidateMapping(mapping); err != nil {
		t.Fatalf("shipped mapping: %v", err)
	}
	for _, name := range []string{OpCreateEvent, OpUpdateEvent, OpConnectAccount} {
		if _, mapped := mapping.Operation(name); mapped {
			t.Fatalf("the Mac connector maps %s; it must never write", name)
		}
	}
	if got := strings.Join(ReadOnlyAllowedTools(mapping), ","); got != "get_event,list_calendars,list_events" {
		t.Fatalf("read-only allowlist = %s", got)
	}
	if _, ok := BuiltInMapping(GoogleCalendarServerName); ok {
		t.Fatal("Google's mapping is the person's, not built in")
	}
}

// The account name and the two markers are optional, so a mapping saved
// before they existed is still valid and still applies.
func TestListCalendarsMapping_AccountNameAndMarkersAreOptional(t *testing.T) {
	old := MacCalendarsMapping()
	op := old.Operations[OpListCalendars]
	op.Fields = map[string]string{"id": "/id", "name": "/name"}
	old.Operations[OpListCalendars] = op
	if err := ValidateMapping(old); err != nil {
		t.Fatalf("a mapping without the new fields: %v", err)
	}
	full := ApplyCalendar(map[string]any{"id": "c", "name": "Work", "account_name": "iCloud", "subscribed": true, "birthdays": false},
		MacCalendarsMapping().Operations[OpListCalendars])
	if full.AccountName != "iCloud" || !full.Subscribed || full.Birthdays {
		t.Fatalf("applied: %+v", full)
	}
	if got := SanitizeCalendar(Calendar{ID: "c", AccountName: "Work\x00 "}); got.AccountName != "Work" {
		t.Fatalf("account names pass through the sanitising: %q", got.AccountName)
	}
}
