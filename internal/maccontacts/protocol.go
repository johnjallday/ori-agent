// Package maccontacts is the contract between Ori and the helper program that
// reads your Mac's Contacts app and saves one approved change to it.
//
// macOS lets a program at the address book only through its contacts framework,
// which needs cgo. Ori's server builds with cgo switched off, so the work
// happens in a separate program, ori-contacts-helper, that the Mac app carries
// next to the server. This package holds everything about that program that can
// be written in plain Go: what crosses the process boundary, which change is
// offered for a number, the checks before and after a write, and the host side
// that finds and runs the helper.
//
// The framework itself sits behind the Store interface. Only the helper's
// darwin build implements it; tests and the demo stand-in
// (tests/fixtures/fake-mac-contacts) use a made-up address book.
//
// The rules that hold everywhere in this package:
//
//   - Asking macOS for access happens only in the request-access subcommand,
//     which only the host runs, on a person's press. Everything else checks the
//     permission first and refuses when it is not "allowed".
//   - The helper has no tool, no registry entry and no binding. Only Ori's own
//     routes run it, so no agent and no model can reach it.
//   - It writes one number onto one card, or one contact with a name and one
//     number, and takes back the same two. There is no code for anything else.
//   - Names and numbers cross on standard input and output only: never in an
//     argument, an error or a log.
package maccontacts

// Access is the macOS contacts permission as the helper reports it.
type Access string

const (
	// AccessNotAsked: macOS has not asked yet. Asking shows its dialog once.
	AccessNotAsked Access = "not_asked"
	// AccessAllowed: the person allowed it.
	AccessAllowed Access = "allowed"
	// AccessDenied: the person refused, or switched Ori off in System Settings.
	// macOS never asks a second time.
	AccessDenied Access = "denied"
	// AccessRestricted: the Mac's administrator does not allow it.
	AccessRestricted Access = "restricted"
	// AccessUnsupported: this helper cannot reach an address book here.
	// Status.Reason says why.
	AccessUnsupported Access = "unsupported"
)

// Why there is no helper to run, or why one is AccessUnsupported.
const (
	ReasonNotMac    = "not_mac"
	ReasonSandboxed = "sandboxed"
	// ReasonNoFramework: a Mac build made without cgo.
	ReasonNoFramework = "no_framework"
	// ReasonHelperMissing: no helper beside the server, or the named stand-in
	// does not exist.
	ReasonHelperMissing = "helper_missing"
)

// Status is the permission, and why there is none to have.
type Status struct {
	Access Access `json:"access"`
	Reason string `json:"reason,omitempty"`
}

// Subcommands of the helper. add and undo take an AddRequest or a Wrote on
// standard input. Every one prints one Answer.
const (
	CommandStatus        = "status"
	CommandRequestAccess = "request-access"
	CommandRead          = "read"
	CommandAdd           = "add"
	CommandUndo          = "undo"
)

// HelperBinaryName is the helper's file name, beside the server in the Mac app
// (Contents/Resources) and in bin/ for a developer's own build.
const HelperBinaryName = "ori-contacts-helper"

// LabelMobile is what macOS calls the label "mobile" on a number. It is the
// value of CNLabelPhoneNumberMobile.
const LabelMobile = "_$!<Mobile>!$_"

// Outcome is how an add or an undo ended.
type Outcome string

const (
	// OutcomeAdded and OutcomeRemoved stand on a read made after the write.
	OutcomeAdded   Outcome = "added"
	OutcomeRemoved Outcome = "removed"
	// OutcomeChanged: the address book is no longer what the change was made
	// for. Nothing was written.
	OutcomeChanged Outcome = "changed"
	// OutcomeRefused: macOS did not take the change, and a read shows that
	// nothing was written.
	OutcomeRefused Outcome = "refused"
	// OutcomeUnclear: the change was given to macOS and no read shows it.
	OutcomeUnclear Outcome = "unclear"
)

// Answer is what a subcommand prints, as one JSON object. Book is there when
// the address book was read; after a write it is the address book as it is now.
type Answer struct {
	Status  Status  `json:"status"`
	Book    *Book   `json:"book,omitempty"`
	Outcome Outcome `json:"outcome,omitempty"`
	Wrote   *Wrote  `json:"wrote,omitempty"`
}

// AddRequest is one change the person pressed Add on, and who it is for. The
// helper works the change out again from the address book as it is and writes
// only when it comes out the same.
type AddRequest struct {
	Person Person `json:"person"`
	Change Change `json:"change"`
}

// Wrote is what an add wrote, as the address book then held it. It is all that
// an undo needs.
type Wrote struct {
	Kind   Kind   `json:"kind"`
	Card   string `json:"card"`
	Given  string `json:"given,omitempty"`
	Family string `json:"family,omitempty"`
	Number Number `json:"number"`
	// History marks the moment of the write in the framework's history of
	// changes. Empty when it could not be had; a contact is then never removed.
	History []byte `json:"history,omitempty"`
}

// String keeps a number out of anything that prints a Wrote.
func (Wrote) String() string { return "an added contact change" }

// GoString does the same for %#v.
func (Wrote) GoString() string { return "an added contact change" }
