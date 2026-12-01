// Package homesheet is the generic half of a Home's sheet
// (docs/architecture/home-sheet.md): the column types a Home package may
// declare, the limits each type has, and the check every returned cell passes.
// A column is known only by its declared ID, type and limits; nothing here
// names an application, a format, a column or what one row stands for.
package homesheet

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"unicode"
	"unicode/utf8"
)

// SchemaVersion is the one version of the sheet declaration.
const SchemaVersion = 1

// The closed set of column types.
const (
	TypeNumber        = "number"
	TypeInteger       = "integer"
	TypeFlag          = "flag"
	TypeTextList      = "text_list"
	TypeTimedTextList = "timed_text_list"
)

// The consent groups a column belongs to: the two scopes of a Home's details
// consent.
const (
	GroupDetails = "details"
	GroupNames   = "names"
)

// Bounds of a declaration. Two full lists are what one file's answer is sized
// for, so a sheet has at most two.
const (
	MaxColumns     = 16
	MaxListColumns = 2
	maxIDBytes     = 64
	maxMagnitude   = 1e9
	MaxListItems   = 128
	MaxTextRunes   = 80
	// MaxListBytes bounds one list cell's text as it is written in JSON.
	MaxListBytes = 12 << 10
	// MaxLeftOut is where a left-out counter stops counting.
	MaxLeftOut = 1 << 20
)

// ErrInvalid is a declaration a host refuses at install.
var ErrInvalid = errors.New("the sheet declaration is invalid")

// Limits are a column's declared bounds. Which apply is the type's: min and max
// for numbers, max_items and max_chars for lists, max_seconds for a timed list.
type Limits struct {
	Min        *float64 `json:"min,omitempty"`
	Max        *float64 `json:"max,omitempty"`
	MaxItems   *int     `json:"max_items,omitempty"`
	MaxChars   *int     `json:"max_chars,omitempty"`
	MaxSeconds *float64 `json:"max_seconds,omitempty"`
}

// Column is one declared column.
type Column struct {
	ID           string  `json:"id"`
	Type         string  `json:"type"`
	Limits       *Limits `json:"limits,omitempty"`
	ConsentGroup string  `json:"consent_group"`
}

// Declaration is a Home package's sheet section.
type Declaration struct {
	SchemaVersion int      `json:"schema_version"`
	Columns       []Column `json:"columns"`
}

// Clone returns a deep copy.
func (d *Declaration) Clone() *Declaration {
	if d == nil {
		return nil
	}
	clone := *d
	clone.Columns = append([]Column(nil), d.Columns...)
	for i := range clone.Columns {
		clone.Columns[i].Limits = clone.Columns[i].Limits.clone()
	}
	return &clone
}

func (l *Limits) clone() *Limits {
	if l == nil {
		return nil
	}
	copied := *l
	number := func(p *float64) *float64 {
		if p == nil {
			return nil
		}
		value := *p
		return &value
	}
	whole := func(p *int) *int {
		if p == nil {
			return nil
		}
		value := *p
		return &value
	}
	copied.Min, copied.Max, copied.MaxSeconds = number(l.Min), number(l.Max), number(l.MaxSeconds)
	copied.MaxItems, copied.MaxChars = whole(l.MaxItems), whole(l.MaxChars)
	return &copied
}

var idPattern = regexp.MustCompile(`^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$`)

// ValidID is the plugin identifier form a column ID uses; it becomes a property
// name in an operation's schema.
func ValidID(id string) bool {
	return len(id) >= 1 && len(id) <= maxIDBytes && idPattern.MatchString(id)
}

// Validate refuses a declaration outside the closed set of types, with a
// duplicate column ID, an unknown consent group, or limits that do not belong to
// the type or exceed its own maximum.
func (d *Declaration) Validate() error {
	if d == nil {
		return nil
	}
	if d.SchemaVersion != SchemaVersion {
		return fmt.Errorf("%w: schema_version must be %d", ErrInvalid, SchemaVersion)
	}
	if len(d.Columns) == 0 || len(d.Columns) > MaxColumns {
		return fmt.Errorf("%w: a sheet has 1 to %d columns", ErrInvalid, MaxColumns)
	}
	seen := map[string]bool{}
	lists := 0
	for _, column := range d.Columns {
		if !ValidID(column.ID) {
			return fmt.Errorf("%w: a column id is not a canonical identifier", ErrInvalid)
		}
		if seen[column.ID] {
			return fmt.Errorf("%w: column %q is declared twice", ErrInvalid, column.ID)
		}
		seen[column.ID] = true
		if column.ConsentGroup != GroupDetails && column.ConsentGroup != GroupNames {
			return fmt.Errorf("%w: column %q has an unknown consent group", ErrInvalid, column.ID)
		}
		if err := column.validateLimits(); err != nil {
			return err
		}
		if column.IsList() {
			if lists++; lists > MaxListColumns {
				return fmt.Errorf("%w: a sheet has at most %d list columns", ErrInvalid, MaxListColumns)
			}
		}
	}
	return nil
}

func (c Column) validateLimits() error {
	refuse := func(what string) error { return fmt.Errorf("%w: column %q %s", ErrInvalid, c.ID, what) }
	l := c.Limits
	if l == nil {
		l = &Limits{}
	}
	numbers, lists := l.Min != nil || l.Max != nil, l.MaxItems != nil || l.MaxChars != nil
	switch c.Type {
	case TypeNumber, TypeInteger:
		if l.Min == nil || l.Max == nil || lists || l.MaxSeconds != nil {
			return refuse("needs min and max and no other limit")
		}
		low, high := *l.Min, *l.Max
		if !finite(low) || !finite(high) || math.Abs(low) > maxMagnitude || math.Abs(high) > maxMagnitude || low > high {
			return refuse("has limits outside its type's range")
		}
		if c.Type == TypeInteger && (low != math.Trunc(low) || high != math.Trunc(high)) {
			return refuse("needs whole-number limits")
		}
	case TypeFlag:
		if c.Limits != nil {
			return refuse("takes no limits")
		}
	case TypeTextList, TypeTimedTextList:
		if l.MaxItems == nil || l.MaxChars == nil || numbers {
			return refuse("needs max_items and max_chars and no min or max")
		}
		if *l.MaxItems < 1 || *l.MaxItems > MaxListItems || *l.MaxChars < 1 || *l.MaxChars > MaxTextRunes {
			return refuse("has limits outside its type's range")
		}
		if timed := c.Type == TypeTimedTextList; timed != (l.MaxSeconds != nil) {
			return refuse("has max_seconds only when its type is timed")
		}
		if l.MaxSeconds != nil && (!finite(*l.MaxSeconds) || *l.MaxSeconds <= 0 || *l.MaxSeconds > maxMagnitude) {
			return refuse("has limits outside its type's range")
		}
	default:
		return refuse("has an unknown type")
	}
	return nil
}

// IsList reports a column whose cell is a list.
func (c Column) IsList() bool { return c.Type == TypeTextList || c.Type == TypeTimedTextList }

// Column returns the declared column with this ID.
func (d *Declaration) Column(id string) (Column, bool) {
	if d == nil {
		return Column{}, false
	}
	for _, column := range d.Columns {
		if column.ID == id {
			return column, true
		}
	}
	return Column{}, false
}

// IDs are the declared column IDs in order.
func (d *Declaration) IDs() []string {
	if d == nil {
		return nil
	}
	ids := make([]string, 0, len(d.Columns))
	for _, column := range d.Columns {
		ids = append(ids, column.ID)
	}
	return ids
}

// TimedText is one item of a timed list. Text may be empty; End is 0 for a point.
type TimedText struct {
	Text string
	At   float64
	End  float64
}

// Cell is one checked value. Which field holds it is the column's type.
type Cell struct {
	Number  float64
	Flag    bool
	Texts   []string
	Timed   []TimedText
	LeftOut int
}

// Check decodes one returned cell against the column's type and limits. false
// is a value the host drops; the row's other cells are kept. A list's items are
// cleaned: text that is empty or reads as a path is dropped from a plain list
// and emptied in a timed one, and what exceeds a cap is counted as left out.
func (c Column) Check(raw json.RawMessage) (Cell, bool) {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return Cell{}, false
	}
	switch c.Type {
	case TypeNumber, TypeInteger:
		var value float64
		if !strict(raw, &value) || !finite(value) || c.Limits == nil || c.Limits.Min == nil || c.Limits.Max == nil ||
			value < *c.Limits.Min || value > *c.Limits.Max || (c.Type == TypeInteger && value != math.Trunc(value)) {
			return Cell{}, false
		}
		return Cell{Number: value}, true
	case TypeFlag:
		var value bool
		if !strict(raw, &value) {
			return Cell{}, false
		}
		return Cell{Flag: value}, true
	case TypeTextList:
		var value struct {
			Items   []string `json:"items"`
			LeftOut int      `json:"left_out"`
		}
		if !strict(raw, &value) || c.Limits == nil || c.Limits.MaxItems == nil || c.Limits.MaxChars == nil || value.LeftOut < 0 {
			return Cell{}, false
		}
		cell := Cell{LeftOut: min(value.LeftOut, MaxLeftOut)}
		size := 0
		for _, item := range value.Items {
			text, ok := CleanText([]byte(item), *c.Limits.MaxChars)
			if !ok {
				continue
			}
			cost := TextCost(text)
			if len(cell.Texts) >= *c.Limits.MaxItems || size+cost > MaxListBytes {
				cell.LeftOut = min(cell.LeftOut+1, MaxLeftOut)
				continue
			}
			cell.Texts = append(cell.Texts, text)
			size += cost
		}
		return cell, true
	case TypeTimedTextList:
		var value struct {
			Items []struct {
				Text string   `json:"text"`
				At   *float64 `json:"at"`
				End  *float64 `json:"end"`
			} `json:"items"`
			LeftOut int `json:"left_out"`
		}
		if !strict(raw, &value) || c.Limits == nil || c.Limits.MaxItems == nil || c.Limits.MaxChars == nil ||
			c.Limits.MaxSeconds == nil || value.LeftOut < 0 {
			return Cell{}, false
		}
		cell := Cell{LeftOut: min(value.LeftOut, MaxLeftOut)}
		size := 0
		for _, item := range value.Items {
			if item.At == nil || !finite(*item.At) || *item.At < 0 || *item.At > *c.Limits.MaxSeconds {
				continue
			}
			text, _ := CleanText([]byte(item.Text), *c.Limits.MaxChars)
			cost := TextCost(text)
			if len(cell.Timed) >= *c.Limits.MaxItems || size+cost > MaxListBytes {
				cell.LeftOut = min(cell.LeftOut+1, MaxLeftOut)
				continue
			}
			entry := TimedText{Text: text, At: *item.At}
			if item.End != nil && finite(*item.End) && *item.End > *item.At && *item.End <= *c.Limits.MaxSeconds {
				entry.End = *item.End
			}
			cell.Timed = append(cell.Timed, entry)
			size += cost
		}
		return cell, true
	}
	return Cell{}, false
}

func finite(value float64) bool { return !math.IsNaN(value) && !math.IsInf(value, 0) }

// strict decodes exactly one JSON value of the target's shape.
func strict(raw json.RawMessage, target any) bool {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return false
	}
	var tail any
	return errors.Is(decoder.Decode(&tail), io.EOF)
}

// CleanText is one piece of text a reader returned, as the host keeps it:
// invalid UTF-8 and every control, line-separator and bidirectional-control
// rune is dropped, leading and trailing space is trimmed, and at most maxRunes
// runes are kept. false is text that is empty afterwards or shaped like a path.
func CleanText(raw []byte, maxRunes int) (string, bool) {
	out := make([]byte, 0, min(len(raw), maxRunes*utf8.UTFMax))
	runes := 0
	for len(raw) > 0 && runes < maxRunes {
		r, size := utf8.DecodeRune(raw)
		raw = raw[size:]
		if (r == utf8.RuneError && size <= 1) || droppedRune(r) || (runes == 0 && unicode.IsSpace(r)) {
			continue
		}
		out = utf8.AppendRune(out, r)
		runes++
	}
	out = bytes.TrimRightFunc(out, unicode.IsSpace)
	if len(out) == 0 || PathShaped(string(out)) {
		return "", false
	}
	return string(out), true
}

// ValidText says text is one CleanText could have produced, so what a reader
// keeps is what a stored document accepts.
func ValidText(text string, maxRunes int) bool {
	if text == "" || !utf8.ValidString(text) || utf8.RuneCountInString(text) > maxRunes {
		return false
	}
	for _, r := range text {
		if droppedRune(r) {
			return false
		}
	}
	first, _ := utf8.DecodeRuneInString(text)
	last, _ := utf8.DecodeLastRuneInString(text)
	return !unicode.IsSpace(first) && !unicode.IsSpace(last) && !PathShaped(text)
}

// droppedRune is a rune no kept text has: controls, the line and paragraph
// separators, and the bidirectional controls that can reorder the text around it.
func droppedRune(r rune) bool {
	return unicode.IsControl(r) || r == 0x2028 || r == 0x2029 ||
		(r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069)
}

// PathShaped says text reads as a location on a disk: ".", "..", one starting
// with a separator, a home shorthand, "./", "../" or a drive letter, or one
// holding a backslash or a separator that follows a space or an opening
// bracket. A separator in the middle of a word is allowed: "L/R" is a name.
func PathShaped(s string) bool {
	switch {
	case s == "." || s == ".." || s == "~":
		return true
	case len(s) > 0 && s[0] == '/', startsWith(s, "~/"), startsWith(s, "./"), startsWith(s, "../"):
		return true
	case containsAny(s, `\`, " /", " ~/", "(/"):
		return true
	case len(s) >= 3 && isASCIILetter(s[0]) && s[1] == ':' && (s[2] == '/' || s[2] == '\\'):
		return true
	}
	return false
}

func startsWith(s, prefix string) bool { return len(s) >= len(prefix) && s[:len(prefix)] == prefix }

func containsAny(s string, parts ...string) bool {
	for _, part := range parts {
		if bytes.Contains([]byte(s), []byte(part)) {
			return true
		}
	}
	return false
}

func isASCIILetter(b byte) bool { return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') }

// TextCost is what text costs as it is written in JSON, where a quote or
// backslash takes two bytes and the characters escaped for HTML take six.
func TextCost(text string) int {
	cost := 0
	for i := 0; i < len(text); i++ {
		switch text[i] {
		case '"', '\\':
			cost += 2
		case '<', '>', '&':
			cost += 6
		default:
			cost++
		}
	}
	return cost
}
