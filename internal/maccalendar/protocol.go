// Package maccalendar is the contract between Ori and the helper program that
// reads the calendars already on this Mac ("Calendars on this Mac").
//
// macOS only lets a program read calendars through its calendar framework
// (EventKit), which needs cgo. Ori's server must build with cgo switched off,
// so the reading happens in a separate program, ori-calendar-helper, that the
// Mac app carries next to the server. This package holds everything about that
// program that can be written in plain Go: the subcommands and tool names, the
// shapes that cross the process boundary, the logic that turns what the
// framework returns into calendars and events, the read-only MCP server, and
// the host side that finds and runs the helper.
//
// The framework itself sits behind the Store interface. Only the helper's
// darwin build implements it against EventKit; tests and the demo stand-in use
// a fake, so no automated test can put a permission dialog on anyone's screen.
//
// Two rules hold everywhere in this package:
//
//   - Asking macOS for access happens only in the request-access subcommand,
//     which only the host runs, on a person's click. No MCP tool asks, and every
//     read checks the permission first and refuses when it is not "allowed", so
//     a read can never cause the dialog.
//   - Nothing read from a calendar is logged or written anywhere but the
//     subcommand's own answer.
package maccalendar

// Access is the macOS calendar permission state as the helper reports it.
// The values are contract strings shared with the setup page; do not rename
// them.
type Access string

const (
	// AccessNotAsked: macOS has not asked yet. Asking shows its dialog once.
	AccessNotAsked Access = "not_asked"
	// AccessAllowed: full access to events was granted.
	AccessAllowed Access = "allowed"
	// AccessDenied: the person refused, or switched Ori off in System Settings.
	// macOS never asks a second time.
	AccessDenied Access = "denied"
	// AccessRestricted: the Mac's administrator does not allow calendar access.
	AccessRestricted Access = "restricted"
	// AccessAddOnly: macOS granted adding events but not reading them, which is
	// no use to a reader.
	AccessAddOnly Access = "add_only"
	// AccessUnsupported: this helper cannot read calendars here: macOS is older
	// than 14, it is not a Mac, or the sandbox switch is on. Status.Reason says
	// which.
	AccessUnsupported Access = "unsupported"
)

// Reasons an Access is AccessUnsupported.
const (
	ReasonMacOSVersion = "macos_version"
	ReasonNotMac       = "not_mac"
	ReasonSandboxed    = "sandboxed"
	// ReasonNoEventKit: a Mac build made without cgo, which cannot link the
	// calendar framework.
	ReasonNoEventKit = "no_eventkit"
)

// Status is what the status and request-access subcommands print, as one JSON
// object on stdout.
type Status struct {
	Access Access `json:"access"`
	Reason string `json:"reason,omitempty"`
}

// Subcommands of the helper.
const (
	CommandStatus        = "status"
	CommandRequestAccess = "request-access"
	CommandMCP           = "mcp"
)

// HelperBinaryName is the helper's file name, beside the server in the Mac
// app (Contents/Resources) and in bin/ for a developer build.
const HelperBinaryName = "ori-calendar-helper"

// ServerName is the MCP server name the helper is registered under, and the
// name a workspace's calendar binding points at.
const ServerName = "mac-calendars"

// BuiltinCommand is the command stored for the helper in Ori's MCP config. It
// is a name, not a path: the MCP registry resolves it each time it starts the
// helper (see Host.ResolveCommand), so moving or updating the app never leaves
// a stale path behind.
const BuiltinCommand = "ori:mac-calendars"

// Read-only MCP tools the helper's mcp subcommand serves. There is
// deliberately no tool that asks for access, and none that writes.
const (
	ToolListCalendars = "list_calendars"
	ToolListEvents    = "list_events"
	ToolGetEvent      = "get_event"
)

// CalendarInfo is one calendar as list_calendars returns it.
type CalendarInfo struct {
	// ID is the calendar's stable identifier on this Mac.
	ID string `json:"id"`
	// Name is the calendar's name. It is empty, but present, for a calendar
	// with no name.
	Name string `json:"name"`
	// AccountName is the name of the account the calendar belongs to, such as
	// "iCloud" or an email address.
	AccountName string `json:"account_name"`
	// Color is the calendar's colour as #RRGGBB, when it has one.
	Color string `json:"color,omitempty"`
	// Subscribed marks a calendar subscribed to from a web address.
	Subscribed bool `json:"subscribed"`
	// Birthdays marks the calendar macOS builds from contacts' birthdays.
	Birthdays bool `json:"birthdays"`
}

// AttendeeInfo is one person invited to an event.
type AttendeeInfo struct {
	Email          string `json:"email,omitempty"`
	DisplayName    string `json:"display_name,omitempty"`
	ResponseStatus string `json:"response_status,omitempty"`
	Organizer      bool   `json:"organizer,omitempty"`
}

// EventInfo is one event, or one occurrence of a repeating event, as
// list_events and get_event return it. Times are RFC3339 with an offset; an
// all-day event has full timestamps (midnight to the following midnight) plus
// AllDay, never a bare date.
type EventInfo struct {
	// ID is stable for this event, and for a repeating event it names this one
	// occurrence: get_event fetches exactly it again.
	ID             string         `json:"id"`
	CalendarID     string         `json:"calendar_id"`
	Title          string         `json:"title"`
	Description    string         `json:"description,omitempty"`
	Location       string         `json:"location,omitempty"`
	StartTime      string         `json:"start_time"`
	EndTime        string         `json:"end_time"`
	TimeZone       string         `json:"time_zone,omitempty"`
	AllDay         bool           `json:"all_day"`
	Recurring      bool           `json:"recurring"`
	Canceled       bool           `json:"canceled"`
	ResponseStatus string         `json:"response_status,omitempty"`
	Attendees      []AttendeeInfo `json:"attendees,omitempty"`
	SourceLink     string         `json:"source_link,omitempty"`
}

// ListCalendarsOutput is list_calendars' result.
type ListCalendarsOutput struct {
	Calendars []CalendarInfo `json:"calendars"`
}

// ListEventsInput is list_events' arguments.
type ListEventsInput struct {
	CalendarID string `json:"calendar_id,omitempty" jsonschema:"one calendar's id; leave out to read every calendar"`
	Start      string `json:"start" jsonschema:"start of the window, RFC3339"`
	End        string `json:"end" jsonschema:"end of the window, RFC3339; at most 400 days after start"`
}

// ListEventsOutput is list_events' result.
type ListEventsOutput struct {
	Events []EventInfo `json:"events"`
}

// GetEventInput is get_event's arguments.
type GetEventInput struct {
	ID         string `json:"id" jsonschema:"the event id list_events returned"`
	CalendarID string `json:"calendar_id,omitempty" jsonschema:"the event's calendar id, when known"`
}
