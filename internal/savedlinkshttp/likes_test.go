package savedlinkshttp

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

const likesPath = "/api/saved-likes"

func likesBody(from, to int) string {
	var likes []string
	for i := from; i <= to; i++ {
		likes = append(likes, fmt.Sprintf(`{"url":"https://www.instagram.com/p/Sample-%04d/","title":"예시 베이커리","liked_at":"2026-12-01T10:00:00.000Z"}`, i))
	}
	return `{"likes":[` + strings.Join(likes, ",") + `]}`
}

func TestLikesAreKeptOnceForTheirOwnerAndNothingIsAskedOfASite(t *testing.T) {
	f := newFixture(t)
	f.call("POST", "/api/saved-links", `{"url":"https://www.instagram.com/p/Sample-0002/","title":"By hand"}`, 201)
	for _, made := range []int{2, 0} {
		w := f.send("POST", likesPath, likesBody(1, 3), nil)
		var got struct {
			Items []savedlinks.Item `json:"items"`
			Pages []savedlinks.Page `json:"pages"`
			Made  int               `json:"made"`
		}
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &got) != nil {
			t.Fatalf("keep = %d %s", w.Code, w.Body)
		}
		if got.Made != made || len(got.Items) != 3 || got.Pages == nil || len(got.Pages) != 0 {
			t.Fatalf("keep = %+v", got)
		}
		if first := got.Items[0]; first.Mark != savedlinks.MarkLiked || first.Title != "예시 베이커리" || first.LikedAt == nil || first.LikedAt.Day() != 1 {
			t.Errorf("a like = %+v", first)
		}
		if old := got.Items[2]; old.Mark != savedlinks.MarkSaved || old.Title != "By hand" || old.LikedAt != nil {
			t.Errorf("the save from before = %+v", old)
		}
	}
	f.user.id = "someone-else"
	if got := f.call("GET", "/api/saved-links", "", 200); len(got.Items) != 0 {
		t.Errorf("another owner sees %+v", got.Items)
	}
	if len(f.site.asked) != 0 {
		t.Errorf("a site was asked: %v", f.site.asked)
	}
}

func TestAKeepOfLikesThatIsRefusedKeepsNothing(t *testing.T) {
	f := newFixture(t)
	f.call("POST", likesPath, `{"likes":[]}`, 400)
	f.call("POST", likesPath, `{}`, 400)
	for body, code := range map[string]string{
		`{"likes":[{"url":"https://www.instagram.com/p/Sample-0001/"},{"url":"https://hunter:hunter2@example.com/"}]}`: "unsafe_address",
		`{"likes":[{"url":"https://www.instagram.com/p/Sample-0001/","caption":"hunter"}]}`:                            "invalid",
		`{"likes":[{"url":"https://www.instagram.com/p/Sample-0001/","liked_at":"hunter"}]}`:                           "invalid",
		`{"likes":[],"x":"` + strings.Repeat("hunter", maxKeepLikes/6+1) + `"}`:                                        "invalid",
	} {
		w := f.send("POST", likesPath, body, nil)
		if !strings.Contains(w.Body.String(), code) || w.Code < 400 || strings.Contains(w.Body.String(), "hunter") {
			t.Errorf("%.90s = %d %s", body, w.Code, w.Body)
		}
	}
	good := likesBody(1, 1)
	if w := f.send("POST", likesPath, good, func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }); w.Code != 403 {
		t.Errorf("from another site = %d", w.Code)
	}
	if w := f.send("POST", likesPath, good, func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }); w.Code != 415 {
		t.Errorf("as text = %d", w.Code)
	}
	f.user.id = ""
	if w := f.send("POST", likesPath, good, nil); w.Code != 401 {
		t.Errorf("no owner = %d", w.Code)
	}
	f.user.id = "local"
	if n := f.count(); n != 0 {
		t.Fatalf("%d saves after refusals", n)
	}
	// One file's most, in one body, and then one like more than Saved holds.
	if w := f.send("POST", likesPath, likesBody(1, savedlinks.MaxLikes), nil); w.Code != 200 || f.count() != savedlinks.MaxLinks {
		t.Fatalf("a full file = %d, %d saves", w.Code, f.count())
	}
	if w := f.send("POST", likesPath, likesBody(5001, 5001), nil); w.Code != 409 || strings.TrimSpace(w.Body.String()) != `{"error":"limit","room":0}` {
		t.Errorf("one too many = %d %s", w.Code, w.Body)
	}
	if err := f.gate.TryFence(t.Context()); err != nil {
		t.Fatal(err)
	}
	if w := f.send("POST", likesPath, good, nil); w.Code != 503 {
		t.Errorf("after the reset fence = %d", w.Code)
	}
	if n := f.count(); n != savedlinks.MaxLinks {
		t.Errorf("%d saves at the end", n)
	}
}
