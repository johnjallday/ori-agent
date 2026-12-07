package projectlibrary

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"
)

// A library stored before several project files of one app stopped being a
// question is read under the new rule as it is decoded, with no rescan: a row
// with several files reads as available, a row with one file was a folder of
// more than one app and still is. What was read is what the next write stores.
func TestDecodeDocument_ReadsEarlierAmbiguityUnderTheNewRule(t *testing.T) {
	r, scope, file, _, root := connectedMusicRoot(t)
	scanRoot(t, r, scope, root.ID, "earlier-ambiguity")
	home, err := file.Get(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	stored := home.GetAssistantProgramState().ProjectLibrary
	rewrite := func(edit func(folder string, observation map[string]any)) json.RawMessage {
		decoder := json.NewDecoder(bytes.NewReader(stored))
		decoder.UseNumber()
		var raw map[string]any
		if err := decoder.Decode(&raw); err != nil {
			t.Fatal(err)
		}
		for _, entry := range raw["entries"].([]any) {
			for _, observation := range entry.(map[string]any)["observations"].([]any) {
				o := observation.(map[string]any)
				edit(o["relative_folder"].(string), o)
			}
		}
		encoded, err := json.Marshal(raw)
		if err != nil {
			t.Fatal(err)
		}
		return encoded
	}
	read := func(raw json.RawMessage) map[string]Observation {
		t.Helper()
		doc, err := decodeDocument(raw, scope)
		if err != nil {
			t.Fatalf("the document does not decode: %v", err)
		}
		byFolder := map[string]Observation{}
		for _, entry := range doc.Entries {
			for _, observed := range entry.Observations {
				byFolder[observed.RelativeFolder] = observed
			}
		}
		return byFolder
	}
	check := func(byFolder map[string]Observation) {
		t.Helper()
		if several := byFolder["Alternates"]; several.Availability != "available" || several.MixedFormats || len(several.Alternates) != 2 {
			t.Fatalf("an earlier row with two files of one app: %+v", several)
		}
		if one := byFolder["Single"]; one.Availability != "ambiguous" || !one.MixedFormats || len(one.Alternates) != 1 {
			t.Fatalf("an earlier row with one file listed: %+v", one)
		}
		if other := byFolder["Ableton"]; other.Availability != "available" || other.MixedFormats {
			t.Fatalf("a row that was never a question: %+v", other)
		}
	}

	// As scans wrote them before the rule: "ambiguous", and no mixed_formats.
	earlier := rewrite(func(folder string, o map[string]any) {
		if folder == "Alternates" || folder == "Single" {
			o["availability"] = "ambiguous"
			delete(o, "mixed_formats")
		}
	})
	doc, err := decodeDocument(earlier, scope)
	if err != nil {
		t.Fatal(err)
	}
	check(read(earlier))
	written, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	check(read(written))

	// The mark belongs to "ambiguous" only.
	forged := rewrite(func(folder string, o map[string]any) {
		if folder == "Single" {
			o["mixed_formats"] = true
		}
	})
	if _, err := decodeDocument(forged, scope); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("mixed_formats on an available row decoded: %v", err)
	}
}
