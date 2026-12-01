package homesheet

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func num(value float64) *float64 { return &value }
func whole(value int) *int       { return &value }

func sheet() *Declaration {
	return &Declaration{SchemaVersion: 1, Columns: []Column{
		{ID: "weight_kg", Type: TypeNumber, Limits: &Limits{Min: num(1), Max: num(960)}, ConsentGroup: GroupDetails},
		{ID: "heavy", Type: TypeFlag, ConsentGroup: GroupDetails},
		{ID: "parts", Type: TypeInteger, Limits: &Limits{Min: num(0), Max: num(10000)}, ConsentGroup: GroupDetails},
		{ID: "labels", Type: TypeTextList, Limits: &Limits{MaxItems: whole(3), MaxChars: whole(10)}, ConsentGroup: GroupNames},
		{ID: "stops", Type: TypeTimedTextList, Limits: &Limits{MaxItems: whole(3), MaxChars: whole(10), MaxSeconds: num(100)}, ConsentGroup: GroupNames},
	}}
}

func TestDeclarationTakesOnlyTheClosedSet(t *testing.T) {
	if err := sheet().Validate(); err != nil {
		t.Fatal(err)
	}
	if err := (*Declaration)(nil).Validate(); err != nil {
		t.Fatalf("no section: %v", err)
	}
	for name, change := range map[string]func(*Declaration){
		"another schema":          func(d *Declaration) { d.SchemaVersion = 2 },
		"no columns":              func(d *Declaration) { d.Columns = nil },
		"too many columns":        func(d *Declaration) { d.Columns = make([]Column, MaxColumns+1) },
		"an unknown type":         func(d *Declaration) { d.Columns[0].Type = "date" },
		"a duplicate column":      func(d *Declaration) { d.Columns[1].ID = d.Columns[0].ID },
		"an uncanonical id":       func(d *Declaration) { d.Columns[0].ID = "Weight" },
		"an unknown group":        func(d *Declaration) { d.Columns[0].ConsentGroup = "all" },
		"a number without limits": func(d *Declaration) { d.Columns[0].Limits = nil },
		"a number with items":     func(d *Declaration) { d.Columns[0].Limits.MaxItems = whole(1) },
		"min over max":            func(d *Declaration) { d.Columns[0].Limits.Min = num(961) },
		"a huge number":           func(d *Declaration) { d.Columns[0].Limits.Max = num(2e9) },
		"a fractional integer":    func(d *Declaration) { d.Columns[2].Limits.Max = num(1.5) },
		"a flag with limits":      func(d *Declaration) { d.Columns[1].Limits = &Limits{} },
		"too many items":          func(d *Declaration) { d.Columns[3].Limits.MaxItems = whole(MaxListItems + 1) },
		"too many characters":     func(d *Declaration) { d.Columns[3].Limits.MaxChars = whole(MaxTextRunes + 1) },
		"no items":                func(d *Declaration) { d.Columns[3].Limits.MaxItems = whole(0) },
		"seconds on a plain list": func(d *Declaration) { d.Columns[3].Limits.MaxSeconds = num(1) },
		"a timed list without":    func(d *Declaration) { d.Columns[4].Limits.MaxSeconds = nil },
		"a third list": func(d *Declaration) {
			d.Columns = append(d.Columns, Column{ID: "more", Type: TypeTextList, Limits: &Limits{MaxItems: whole(1), MaxChars: whole(1)}, ConsentGroup: GroupNames})
		},
	} {
		changed := sheet()
		change(changed)
		if err := changed.Validate(); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	original := sheet()
	clone := original.Clone()
	*clone.Columns[0].Limits.Max = 5
	if *original.Columns[0].Limits.Max != 960 {
		t.Fatal("the clone shares its limits")
	}
	if got := original.IDs(); !reflect.DeepEqual(got, []string{"weight_kg", "heavy", "parts", "labels", "stops"}) {
		t.Fatalf("ids = %v", got)
	}
}

func check(t *testing.T, id, raw string) (Cell, bool) {
	t.Helper()
	column, ok := sheet().Column(id)
	if !ok {
		t.Fatalf("no column %q", id)
	}
	return column.Check(json.RawMessage(raw))
}

func TestAValueOutsideItsTypeOrLimitsIsDropped(t *testing.T) {
	for _, accepted := range []struct {
		id, raw string
		want    Cell
	}{
		{"weight_kg", `120.5`, Cell{Number: 120.5}}, {"weight_kg", `1`, Cell{Number: 1}}, {"weight_kg", `960`, Cell{Number: 960}},
		{"heavy", `true`, Cell{Flag: true}}, {"heavy", `false`, Cell{}},
		{"parts", `24`, Cell{Number: 24}}, {"parts", `2.4e1`, Cell{Number: 24}},
		{"labels", `{"items":["Kick"],"left_out":0}`, Cell{Texts: []string{"Kick"}}},
		{"labels", `{"items":[],"left_out":7}`, Cell{LeftOut: 7}}, {"labels", `{}`, Cell{}},
		{"stops", `{"items":[{"text":"A","at":1},{"text":"B","at":2,"end":3}]}`, Cell{Timed: []TimedText{{Text: "A", At: 1}, {Text: "B", At: 2, End: 3}}}},
	} {
		if got, ok := check(t, accepted.id, accepted.raw); !ok || !reflect.DeepEqual(got, accepted.want) {
			t.Errorf("%s %s = %+v %t, want %+v", accepted.id, accepted.raw, got, ok, accepted.want)
		}
	}
	for id, values := range map[string][]string{
		"weight_kg": {`0.9`, `961`, `"120"`, `null`, ``, `true`, `1e400`, `[1]`, `120 1`},
		"heavy":     {`1`, `"true"`, `null`},
		"parts":     {`1.5`, `-1`, `10001`},
		"labels":    {`["Kick"]`, `{"items":["Kick"],"extra":1}`, `{"items":[1]}`, `{"items":["Kick"],"left_out":-1}`, `null`},
		"stops":     {`[{"text":"A","at":1}]`, `{"items":[{"text":"A","at":1,"x":2}]}`, `{"items":[{"at":"1"}]}`},
	} {
		for _, raw := range values {
			if got, ok := check(t, id, raw); ok {
				t.Errorf("%s %q was kept as %+v", id, raw, got)
			}
		}
	}
	if _, ok := (Column{ID: "x", Type: "date"}).Check(json.RawMessage(`1`)); ok {
		t.Fatal("an unknown type kept a value")
	}
}

func TestListTextIsCleanedCappedAndCounted(t *testing.T) {
	cell, ok := check(t, "labels", `{"items":["  Kick  ","bad\u0000name","/Users/me/x","","012345678901234","Fourth","Fifth"],"left_out":2}`)
	if !ok || !reflect.DeepEqual(cell.Texts, []string{"Kick", "badname", "0123456789"}) || cell.LeftOut != 4 {
		t.Fatalf("labels = %+v %t", cell, ok)
	}
	// A timed entry keeps its time when its text is not usable; a bad time or end goes.
	cell, ok = check(t, "stops", `{"items":[{"text":"/etc/passwd","at":1},{"text":"X","at":-1},{"text":"Y","at":101},{"text":"Z","at":5,"end":4},{"text":"W","at":6,"end":200},{"text":"","at":7}],"left_out":0}`)
	want := []TimedText{{At: 1}, {Text: "Z", At: 5}, {Text: "W", At: 6}}
	if !ok || !reflect.DeepEqual(cell.Timed, want) || cell.LeftOut != 1 {
		t.Fatalf("stops = %+v %t", cell, ok)
	}
	// The byte budget holds whatever the characters escape to.
	column := Column{ID: "x", Type: TypeTextList, Limits: &Limits{MaxItems: whole(MaxListItems), MaxChars: whole(MaxTextRunes)}, ConsentGroup: GroupNames}
	items := make([]string, MaxListItems)
	for i := range items {
		items[i] = strings.Repeat("<", MaxTextRunes)
	}
	encoded, _ := json.Marshal(map[string]any{"items": items})
	cell, ok = column.Check(encoded)
	total := 0
	for _, text := range cell.Texts {
		total += TextCost(text)
	}
	if !ok || total > MaxListBytes || cell.LeftOut != MaxListItems-len(cell.Texts) || len(cell.Texts) == 0 {
		t.Fatalf("%d texts, %d bytes, %d left out", len(cell.Texts), total, cell.LeftOut)
	}
}

func TestEveryKeptTextIsValidText(t *testing.T) {
	for _, raw := range []string{"a\u202eb", " x ", "mixed \x00 \xff end", `quote " and \ back`, "\u3000wide\u3000", "Vox L/R", "AC/DC", strings.Repeat("é", 200)} {
		if text, ok := CleanText([]byte(raw), MaxTextRunes); ok && !ValidText(text, MaxTextRunes) {
			t.Errorf("CleanText(%q) = %q, which ValidText refuses", raw, text)
		}
	}
	for _, text := range []string{"", " x", "x ", "a\x00b", "/x", "C:\\x", strings.Repeat("x", 81), "\xff"} {
		if ValidText(text, MaxTextRunes) {
			t.Errorf("ValidText(%q)", text)
		}
	}
}

// The generic hand-off code names no application, file extension, column or
// noun for a project (requirement 49). The one place that knows which column
// lands in which saved field is the Home library's sheet_columns.go.
func TestHandOffCodeNamesNoApplicationFormatColumnOrProjectNoun(t *testing.T) {
	forbidden := []string{"reaper", ".rpp", "ableton", "tempo", "bpm", "track", "marker", "region", "length_seconds", "song", "album", "music"}
	for _, file := range []string{"homesheet.go", "../plugin/sheet_fill.go"} {
		source, err := os.ReadFile(filepath.Clean(file)) // #nosec G304 -- package sources
		if err != nil {
			t.Fatal(err)
		}
		lower := strings.ToLower(string(source))
		for _, word := range forbidden {
			if strings.Contains(lower, word) {
				t.Errorf("%s names %q", file, word)
			}
		}
	}
}

func ExampleColumn_Check() {
	column := Column{ID: "parts", Type: TypeInteger, Limits: &Limits{Min: num(0), Max: num(10)}, ConsentGroup: GroupDetails}
	cell, ok := column.Check(json.RawMessage(`7`))
	fmt.Println(cell.Number, ok)
	// Output: 7 true
}
