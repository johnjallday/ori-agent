package projectlibrary

import (
	"slices"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// BenchmarkQuery_PersistedThousandRecords is the explicit measurement that
// TestQuery_BoundedRevisionCursorAtThousandRecords used to run inline as 100
// requests with a logged p95. It reads the same persisted library of 1,000
// entries (40 of them edited) through the real Store:
//
//	go test ./internal/projectlibrary -run '^$' -bench BenchmarkQuery_PersistedThousandRecords -benchtime=100x -count=3
//
// -benchtime=100x reproduces the former sample size. Every sub-benchmark also
// reports the p50 and p95 of its own requests (p50-ns, p95-ns), the figure the
// old log line gave. Seeding, the restart and the cursor walk are outside the
// measured region.
//
// Cold and warm differ on purpose. cold_first_page opens a store over the files
// afresh for every request, so each one pays the document decode and projection
// a restarted process pays. The warm_* requests share one restarted store that
// has already served pages (first, the middle cursor, the last cursor, and a
// search that matches nothing). These are normal-build timings on the machine
// running them: never compare them with race-instrumented CI numbers.
func BenchmarkQuery_PersistedThousandRecords(b *testing.B) {
	// Every restart rebuilds the workspace index and logs it; a hundred of those
	// lines would bury the results.
	logger.SetLevel(logger.ErrorLevel)
	b.Cleanup(func() { logger.SetLevel(logger.InfoLevel) })
	fixture := newThousandRecordFixture(b)
	warm, closeWarm := fixture.open(b)
	b.Cleanup(closeWarm)
	middle, last := pageCursors(b, warm, fixture.scope)
	// A Home's Songs list sorts and ranges by a number column (home-songs-list
	// B18: 95% within 250 ms at 1,000 songs, 25 a page, 50 at most).
	low, high := 100.0, 130.0
	tempo := []ColumnRange{{Column: columnTempo, Min: &low, Max: &high}}
	// The Songs dialog's headings (home-songs-group): the owner's read with
	// its folder sections, grouped by year, first heading and a later page of
	// it, and a first page run on to a song near the end of its heading.
	byYear := Search{PageSize: 25, Sort: "last_saved", Direction: "desc", Group: GroupYear, TimeZone: "America/New_York"}
	yearFirst, err := warm.QueryFolderSections(fixture.scope, byYear)
	if err != nil || yearFirst.NextCursor == "" {
		b.Fatalf("grouped first page: %+v %v", yearFirst.Groups, err)
	}
	yearMore := byYear
	yearMore.Heading, yearMore.Cursor = yearFirst.Heading, yearFirst.NextCursor
	yearSong := byYear
	yearSong.Song = "entry-0400"
	byFolder := Search{PageSize: 25, Sort: "name", Direction: "asc", Group: GroupFolder}
	shapes := []struct {
		name     string
		cold     bool
		sections bool
		search   Search
	}{
		{"cold_first_page", true, false, Search{PageSize: 50}},
		{"warm_first_page", false, false, Search{PageSize: 50}},
		{"warm_middle_page", false, false, Search{PageSize: 50, Cursor: middle}},
		{"warm_last_page", false, false, Search{PageSize: 50, Cursor: last}},
		{"warm_no_match", false, false, Search{Text: "no such project"}},
		{"cold_column_sort_and_range", true, false, Search{PageSize: 50, Sort: columnTempo, Direction: "desc", Ranges: tempo}},
		{"warm_column_sort", false, false, Search{PageSize: 50, Sort: columnLength, Direction: "asc"}},
		{"warm_column_range", false, false, Search{PageSize: 50, Ranges: tempo}},
		{"cold_year_headings", true, true, byYear},
		{"warm_year_headings", false, true, byYear},
		{"warm_year_more_in_heading", false, true, yearMore},
		{"warm_year_through_song", false, true, yearSong},
		{"cold_folder_headings", true, true, byFolder},
		{"warm_folder_headings", false, true, byFolder},
	}
	for _, shape := range shapes {
		b.Run(shape.name, func(b *testing.B) {
			b.ReportAllocs()
			durations := make([]time.Duration, 0, b.N)
			b.ResetTimer()
			for range b.N {
				started := time.Now()
				store, release := warm, func() {}
				if shape.cold {
					store, release = fixture.open(b)
				}
				read := store.Query
				if shape.sections {
					read = store.QueryFolderSections
				}
				_, err := read(fixture.scope, shape.search)
				durations = append(durations, time.Since(started))
				if shape.cold {
					// Releasing the store is not part of the request.
					b.StopTimer()
					release()
					b.StartTimer()
				}
				if err != nil {
					b.Fatalf("%s: %v", shape.name, err)
				}
			}
			b.StopTimer()
			slices.Sort(durations)
			percentile := func(p float64) float64 {
				return float64(durations[min(len(durations)-1, int(float64(len(durations))*p))].Nanoseconds())
			}
			b.ReportMetric(percentile(0.50), "p50-ns")
			b.ReportMetric(percentile(0.95), "p95-ns")
		})
	}
}
