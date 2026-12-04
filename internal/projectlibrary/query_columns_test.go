package projectlibrary

import (
	"errors"
	"math"
	"slices"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A Home's list sorts and filters by the number columns its release declares
// (home-songs-list B6–B8). The server does it, a song with no value comes last
// in both directions and never matches a range, and the sort and ranges are
// part of the page cursor.

func pagedIDs(t *testing.T, s *Store, scope Scope, query Search) []string {
	t.Helper()
	query.PageSize = 2
	var ids []string
	for pages := 0; pages < 20; pages++ {
		page, err := s.Query(scope, query)
		if err != nil {
			t.Fatalf("page %d of %+v: %v", pages, query, err)
		}
		for _, row := range page.Rows {
			ids = append(ids, row.ID)
		}
		if page.NextCursor == "" {
			return ids
		}
		query.Cursor = page.NextCursor
	}
	t.Fatal("cursor never ended")
	return nil
}

func tempos(t *testing.T, s *Store, scope Scope) map[string]float64 {
	t.Helper()
	page, err := s.Query(scope, Search{PageSize: 50})
	if err != nil {
		t.Fatal(err)
	}
	values := map[string]float64{}
	for _, row := range page.Rows {
		if value, ok := rowColumnValue(row, columnTempo); ok {
			values[row.ID] = value
		}
	}
	return values
}

func TestQuery_NumberColumnSortsWithNoValueLastBothWays(t *testing.T) {
	s, scope := seedFactsLibrary(t)
	known := tempos(t, s, scope)
	if len(known) < 3 {
		t.Fatalf("fixture has too few songs with a tempo: %v", known)
	}
	for _, direction := range []string{"asc", "desc"} {
		ids := pagedIDs(t, s, scope, Search{Sort: columnTempo, Direction: direction})
		if len(ids) != 7 {
			t.Fatalf("%s: %v", direction, ids)
		}
		withValue, without := ids[:len(known)], ids[len(known):]
		for _, id := range without {
			if _, ok := known[id]; ok {
				t.Fatalf("%s: %s has a tempo but sorted after songs with none: %v", direction, id, ids)
			}
		}
		if !slices.IsSorted(without) {
			t.Fatalf("%s: songs with no tempo are not in a stable order: %v", direction, without)
		}
		if !slices.IsSortedFunc(withValue, func(a, b string) int {
			if direction == "desc" {
				a, b = b, a
			}
			switch {
			case known[a] < known[b]:
				return -1
			case known[a] > known[b]:
				return 1
			}
			return 0
		}) {
			t.Fatalf("%s: not in tempo order: %v (%v)", direction, withValue, known)
		}
	}
}

func TestQuery_RangesKeepOnlySongsWithAValueWithinThem(t *testing.T) {
	s, scope := seedFactsLibrary(t)
	known := tempos(t, s, scope)
	values := make([]float64, 0, len(known))
	for _, value := range known {
		values = append(values, value)
	}
	slices.Sort(values)
	low, high := values[1], values[len(values)-2]
	within := func(r ColumnRange) []string {
		var want []string
		for id, value := range known {
			if (r.Min == nil || value >= *r.Min) && (r.Max == nil || value <= *r.Max) {
				want = append(want, id)
			}
		}
		slices.Sort(want)
		return want
	}
	for _, r := range []ColumnRange{
		{Column: columnTempo, Min: &low, Max: &high},
		{Column: columnTempo, Min: &low},
		{Column: columnTempo, Max: &high},
	} {
		got := pagedIDs(t, s, scope, Search{Ranges: []ColumnRange{r}})
		slices.Sort(got)
		if want := within(r); !slices.Equal(got, want) {
			t.Fatalf("range %v–%v: %v, want %v", deref(r.Min), deref(r.Max), got, want)
		}
	}
	// A column no song has a value for matches nothing.
	zero := 0.0
	if page, err := s.Query(scope, Search{Ranges: []ColumnRange{{Column: columnLength, Min: &zero}}}); err != nil || page.Total != 0 {
		t.Fatalf("songs with no length matched a length range: %+v %v", page, err)
	}
}

func deref(v *float64) any {
	if v == nil {
		return "open"
	}
	return *v
}

func TestQuery_RangesAndColumnSortsRefuseWhatTheyCannotMean(t *testing.T) {
	s, scope := seedFactsLibrary(t)
	one, two, minus, nan := 1.0, 2.0, -1.0, math.NaN()
	for name, query := range map[string]Search{
		"a sort by a column with no saved number": {Sort: "tempo_varies"},
		"a range on a text column":                {Ranges: []ColumnRange{{Column: "track_names", Min: &one}}},
		"a range on an unknown column":            {Ranges: []ColumnRange{{Column: "bpm", Min: &one}}},
		"a range with neither end":                {Ranges: []ColumnRange{{Column: columnTempo}}},
		"two ranges on one column":                {Ranges: []ColumnRange{{Column: columnTempo, Min: &one}, {Column: columnTempo, Max: &two}}},
		"a lowest above the highest":              {Ranges: []ColumnRange{{Column: columnTempo, Min: &two, Max: &one}}},
		"a negative end":                          {Ranges: []ColumnRange{{Column: columnTempo, Min: &minus}}},
		"an end that is not a number":             {Ranges: []ColumnRange{{Column: columnTempo, Max: &nan}}},
	} {
		if _, err := s.Query(scope, query); !errors.Is(err, ErrConflict) {
			t.Errorf("%s: accepted (%v)", name, err)
		}
	}
	if _, err := s.Query(scope, Search{Ranges: []ColumnRange{
		{Column: columnTempo, Min: &one}, {Column: columnLength, Min: &one}, {Column: columnTracks, Min: &one}, {Column: columnTempo, Max: &two},
	}}); !errors.Is(err, ErrLimit) {
		t.Errorf("four ranges: %v", err)
	}
}

func TestQuery_ColumnSortAndRangesArePartOfThePageCursor(t *testing.T) {
	s, scope := seedFactsLibrary(t)
	low := 0.0
	byTempo := Search{Sort: columnTempo, Direction: "asc", PageSize: 2, Ranges: []ColumnRange{{Column: columnTempo, Min: &low}}}
	page, err := s.Query(scope, byTempo)
	if err != nil || page.NextCursor == "" {
		t.Fatalf("first page: %+v %v", page, err)
	}
	for name, other := range map[string]Search{
		"another order":  {Sort: "name", Direction: "asc", PageSize: 2, Ranges: byTempo.Ranges},
		"another range":  {Sort: columnTempo, Direction: "asc", PageSize: 2},
		"another column": {Sort: columnTracks, Direction: "asc", PageSize: 2, Ranges: byTempo.Ranges},
	} {
		other.Cursor = page.NextCursor
		if _, err := s.Query(scope, other); !errors.Is(err, ErrConflict) {
			t.Errorf("a page cursor taken under %s was not refused as stale: %v", name, err)
		}
	}
	byTempo.Cursor = page.NextCursor
	if _, err := s.Query(scope, byTempo); err != nil {
		t.Fatalf("the same query's next page: %v", err)
	}
}

// With the Home's details switch off the values are absent, as they are on the
// rows: nothing matches a range and a column sort is the stable empty order.
func TestQuery_ColumnsWithTheDetailsSwitchOffHaveNoValues(t *testing.T) {
	s, scope := seedFactsLibrary(t)
	if err := s.workspaces.Update(scope.HomeID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		revoked := time.Now().UTC()
		state.SongDetailsConsent.RevokedAt = &revoked
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	zero := 0.0
	if page, err := s.Query(scope, Search{Ranges: []ColumnRange{{Column: columnTempo, Min: &zero}}}); err != nil || page.Total != 0 {
		t.Fatalf("a range matched with the switch off: %+v %v", page, err)
	}
	ids := pagedIDs(t, s, scope, Search{Sort: columnTempo, Direction: "desc"})
	if !slices.IsSorted(ids) || len(ids) != 7 {
		t.Fatalf("with no values a tempo sort is the stable id order: %v", ids)
	}
}
