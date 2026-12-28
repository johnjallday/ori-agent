package filesearch

import "testing"

func TestTagCollectionsUndoPreservesLaterJoinsAndRejoins(t *testing.T) {
	for _, action := range []string{"pin", "exclude"} {
		s := collectionSession{
			tagBook: &tagBook{
				Collections: []tagCollection{{ID: "c", Tags: []string{"Music"}, Joined: map[string]int64{"a": 10, "b": 20}, Exceptions: map[string]string{}}},
				Records:     map[string]*tagRecord{},
			},
			live: map[string]string{"selected": "a"},
		}
		for _, id := range []string{"a", "b", "d"} {
			s.Records[id] = &tagRecord{Tags: map[string]Tag{"music": {Name: "Music", State: "saved"}}}
		}
		if err := s.change(CollectionRequest{Action: action, ID: "c", Version: "selected"}); err != nil {
			t.Fatal(err)
		}
		c := &s.Collections[0]
		c.updateMember("b", nil, 30)
		c.updateMember("b", s.Records["b"], 40)
		c.updateMember("d", s.Records["d"], 50)
		if err := s.change(CollectionRequest{Action: "undo", ID: "c"}); err != nil {
			t.Fatal(err)
		}
		if c.Joined["a"] != 10 || c.Joined["b"] != 40 || c.Joined["d"] != 50 || len(c.Pins)+len(c.Exceptions) != 0 {
			t.Fatalf("undo %s changed dates or choices: %+v", action, c)
		}
	}
}
