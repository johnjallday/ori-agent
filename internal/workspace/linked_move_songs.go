package workspace

import "encoding/json"

// A move Files makes in a linked folder may take songs with it: folders a
// Home's song list records, some of them set up with a workspace of their own
// that links the folder (home-songs-move C1, C2, C15). The workspace package
// cannot import the song list, so what a move needs from it arrives through
// LinkedMoveSongs, injected at startup. Without it a move takes no song along,
// and a folder another workspace links is refused, as before.

// LinkedMoveSongs answers for the Home a linked folder belongs to.
type LinkedMoveSongs interface {
	// ReviewLinkedMove says, before anything moves, which songs the move takes,
	// which of the workspaces whose links sit inside it are songs it can carry,
	// and what would refuse the whole move. It writes nothing.
	ReviewLinkedMove(req LinkedMoveRequest) LinkedMoveReview
	// FollowLinkedMove makes the Home's song list follow one item that has just
	// moved, in one write. It is called once per moved item that held songs,
	// after the item's song workspaces were carried, and again on the way back
	// for an Undo.
	FollowLinkedMove(req LinkedMoveRequest, item LinkedMoveItem) LinkedMoveFollowed
}

// LinkedMoveRequest is one move inside one linked folder. Paths are relative
// to Link.Path, in slash form; Link.Path is server-only.
type LinkedMoveRequest struct {
	// MoveID names the move, or the Undo of it, in the Home's own receipts.
	MoveID string
	Owner  string             // the workspace whose link holds the items
	Link   DirectoryReference // that link
	Items  []LinkedMoveItem
	// Occupants are the live workspaces, other than none, whose links sit
	// inside a moved folder, each with those links.
	Occupants map[string][]DirectoryReference
}

// LinkedMoveItem is one file or folder of a move: where it is and where it is
// going.
type LinkedMoveItem struct {
	From   string
	To     string
	Folder bool
	// Home is the Home's own note for this item: on the way out, what the Home
	// asked to have done with it (home-songs-folders); on Undo, what the Home
	// kept of its move (LinkedMoveFollowed.Home). Opaque here.
	Home json.RawMessage
	// Undo says this is the way back of an earlier move.
	Undo bool
}

// LinkedMoveReview is what a move would take with it.
type LinkedMoveReview struct {
	// Songs are every song the move takes, in item order.
	Songs []LinkedMoveSong
	// Carried names, for each occupant that is a set-up song of this Home, how
	// its project link follows. An occupant not named here refuses the move.
	Carried map[string]LinkedMoveCarry
	// Refusal, when set, refuses the whole move with these words; they name
	// the song and why.
	Refusal string
	// Unrecorded says the Home cannot record a move now: its songs that are not
	// set up will show as not found until it can be written and is scanned.
	Unrecorded bool
	// Home is the Home's name, for the words a page shows.
	Home string
}

// LinkedMoveSong is one song a move takes.
type LinkedMoveSong struct {
	Item  int    // index into the request's Items
	Name  string // the Home's own name for it
	SetUp bool
	// LeavesList says the Home's confirmed choices leave the song out at its
	// new place, so it leaves the list (C17). Never true for a set-up song.
	LeavesList bool
}

// LinkedMoveCarry is how a set-up song's project link follows its folder.
type LinkedMoveCarry struct {
	Song  string // the song's name
	RefID string // the link that names the song's folder
	File  string // the project file the Open stamp names, or ""
	// Stamp is the stamp that holds before the move: the link's own, or the
	// one committed at setup for an older song. "" carries none.
	Stamp string
}

// LinkedMoveFollowed is what the Home did after one item moved.
type LinkedMoveFollowed struct {
	Followed int // songs whose record now names the new place
	// Unmatched are songs Ori could not match to exactly one record at the new
	// place: nothing was merged, and each now shows as not available.
	Unmatched []string
	// Err is set when the Home could not be written at all; the caller puts the
	// item back.
	Err error
	// Home is what the Home kept of this item's move, saved on the move's
	// record and given back on Undo; nil for none.
	Home json.RawMessage
}
