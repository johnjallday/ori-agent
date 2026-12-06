package calendar

import (
	"github.com/johnjallday/ori-agent/internal/maccalendar"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Transport identifiers used by shipped calendar connector presets. Kept as a
// local constant so this package never imports internal/mcp; the setup HTTP
// layer maps a preset onto an mcp.ServerConfig.
const StreamableHTTPTransport = "streamable_http"

// Google Calendar's official remote MCP endpoint and the stable identifiers the
// setup flow uses to add/resolve it. The endpoint is a Developer Preview
// capability; production availability depends on the connected Google account
// being enrolled (see the docs URL in GoogleCalendarPreset).
const (
	GoogleCalendarPresetID   = "google-calendar"
	GoogleCalendarServerName = "google-calendar"
	GoogleCalendarMCPURL     = "https://calendarmcp.googleapis.com/mcp/v1"
	GoogleCalendarDocsURL    = "https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server"
)

// ConnectorPreset is a shipped, credential-free MCP calendar connector
// descriptor the guided setup UI can offer to add with one click. A remote
// preset carries only the official endpoint/transport and human-facing
// prerequisites — never an OAuth client id or secret. The user supplies their
// own Web OAuth client credentials through the existing MCP connect flow,
// which stores them in the vault; nothing credential-bearing is ever embedded
// in this struct, so a serialized preset can never leak a secret (see
// preset_test.go). A local preset (Calendars on this Mac) runs a program Ori
// ships and needs no credentials at all.
type ConnectorPreset struct {
	// ID is the stable preset identifier (not a secret).
	ID string `json:"id"`
	// ServerName is the MCP server name the connector is registered under.
	ServerName string `json:"server_name"`
	// DisplayName is the human-facing connector name shown in setup.
	DisplayName string `json:"display_name"`
	// Transport is the MCP transport ("streamable_http" for remote endpoints).
	Transport string `json:"transport"`
	// URL is the connector's HTTPS MCP endpoint.
	URL string `json:"url"`
	// DeveloperPreview marks a connector whose availability depends on the
	// user's account being enrolled in a provider preview program.
	DeveloperPreview bool `json:"developer_preview"`
	// Prerequisites are the human-facing steps the user must complete in their
	// own cloud console before authentication can succeed. They are copy, not
	// configuration — Ori never performs them.
	Prerequisites []string `json:"prerequisites,omitempty"`
	// DocsURL links the provider's official setup documentation.
	DocsURL string `json:"docs_url,omitempty"`
	// Description is one plain line said under the connector's name.
	Description string `json:"description,omitempty"`
	// Local marks a connector that runs on this machine as a program Ori
	// ships, rather than a remote endpoint. Ori already knows its operations
	// (BuiltInMapping), so setup has no sign-in and no mapping step.
	Local bool `json:"local,omitempty"`
	// Command and Args start a local connector. Command names the program
	// (mcp.BuiltinCommandPrefix) and is never a path, so the saved MCP config
	// cannot go stale when the app moves.
	Command string   `json:"-"`
	Args    []string `json:"-"`
}

// Calendars on this Mac: the helper inside the Mac app that reads the
// calendars macOS already has (internal/maccalendar).
const (
	MacCalendarsPresetID   = "mac-calendars"
	MacCalendarsServerName = maccalendar.ServerName
	// MacStdioTransport is the MCP transport the helper speaks.
	MacStdioTransport = "stdio"
)

// MacCalendarsPreset returns the Calendars on this Mac connector. The setup
// handler offers it only where it can work (see calendarhttp's offering
// rules), never on another platform or in a sandbox without a stand-in.
func MacCalendarsPreset() ConnectorPreset {
	return ConnectorPreset{
		ID:          MacCalendarsPresetID,
		ServerName:  MacCalendarsServerName,
		DisplayName: "Calendars on this Mac",
		Description: "The calendars already in the Calendar app on this Mac: iCloud, Google, Exchange and any other account added in System Settings. Read only.",
		Transport:   MacStdioTransport,
		Local:       true,
		Command:     maccalendar.BuiltinCommand,
		Args:        []string{maccalendar.CommandMCP},
	}
}

// MacCalendarsMapping is the calendar mapping for the helper's own tools.
// Ori ships both sides, so nobody maps them by hand; the helper's tests
// check that every field here resolves against what its tools return.
func MacCalendarsMapping() workspace.CapabilityMapping {
	eventFields := map[string]string{
		"id":              "/id",
		"calendar_id":     "/calendar_id",
		"title":           "/title",
		"description":     "/description",
		"location":        "/location",
		"start_time":      "/start_time",
		"end_time":        "/end_time",
		"time_zone":       "/time_zone",
		"all_day":         "/all_day",
		"recurring":       "/recurring",
		"canceled":        "/canceled",
		"response_status": "/response_status",
		"attendees":       "/attendees",
		"source_link":     "/source_link",
	}
	return workspace.CapabilityMapping{
		Capability: CapabilityKey,
		Operations: map[string]workspace.OperationMapping{
			OpListCalendars: {
				Tool:             maccalendar.ToolListCalendars,
				ResultCollection: "/calendars",
				Fields: map[string]string{
					"id":           "/id",
					"name":         "/name",
					"color":        "/color",
					"account_name": "/account_name",
					"subscribed":   "/subscribed",
					"birthdays":    "/birthdays",
				},
			},
			OpListEvents: {
				Tool:             maccalendar.ToolListEvents,
				ResultCollection: "/events",
				Arguments: map[string]string{
					"calendar_id": "/calendar_id",
					"start_time":  "/start",
					"end_time":    "/end",
				},
				Fields: eventFields,
			},
			OpGetEvent: {
				Tool: maccalendar.ToolGetEvent,
				Arguments: map[string]string{
					"id":          "/id",
					"calendar_id": "/calendar_id",
				},
				Fields: eventFields,
			},
		},
	}
}

// BuiltInMapping returns the mapping Ori ships for a connector whose tools it
// also ships, and whether there is one. Setup uses it in place of whatever a
// request sends for such a connector.
func BuiltInMapping(serverName string) (workspace.CapabilityMapping, bool) {
	if serverName == MacCalendarsServerName {
		return MacCalendarsMapping(), true
	}
	return workspace.CapabilityMapping{}, false
}

// GoogleCalendarPreset returns the shipped Google Calendar (Developer Preview)
// connector preset. It fills only the official endpoint/transport and the
// prerequisite copy; it never contains OAuth client credentials.
func GoogleCalendarPreset() ConnectorPreset {
	return ConnectorPreset{
		ID:               GoogleCalendarPresetID,
		ServerName:       GoogleCalendarServerName,
		DisplayName:      "Google Calendar (Developer Preview)",
		Transport:        StreamableHTTPTransport,
		URL:              GoogleCalendarMCPURL,
		DeveloperPreview: true,
		Prerequisites: []string{
			"Enroll the Google account in the Calendar MCP Developer Preview; production access depends on that enrollment.",
			"In a Google Cloud project, enable both the Google Calendar API and the Calendar MCP API.",
			"Configure the OAuth consent screen and request the Calendar scopes for that project.",
			"Create a Web application OAuth client and add Ori's redirect URI (shown during Connect) to its authorized redirect URIs.",
			"Have that client's own client id and client secret ready — you enter them in the Connect step; Ori stores them only in your vault and never ships them.",
		},
		DocsURL: GoogleCalendarDocsURL,
	}
}

// ShippedPresets returns every shipped calendar connector preset: the Google
// Calendar Developer Preview connector and Calendars on this Mac. Setup offers
// the Mac one only where it can work; this list is what exists, not what a
// given machine offers.
func ShippedPresets() []ConnectorPreset {
	return []ConnectorPreset{GoogleCalendarPreset(), MacCalendarsPreset()}
}

// FindPreset returns the shipped preset with the given id (case-insensitive on
// exact match) and whether it exists.
func FindPreset(id string) (ConnectorPreset, bool) {
	for _, p := range ShippedPresets() {
		if p.ID == id {
			return p, true
		}
	}
	return ConnectorPreset{}, false
}
