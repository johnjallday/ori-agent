package savedlinkshttp

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"io"
	"log"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/urlsafety"
)

const (
	story  = "https://www.example.org/story"
	cdnPic = "https://cdn.example.net/SECRET-ADDRESS.png"
	named  = `<title>A story</title><meta property="og:image" content="` + cdnPic + `">`
	asks   = `{"picture":true}`
)

func pngOf(t *testing.T, c color.Color, w, h int) []byte {
	t.Helper()
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(m, m.Bounds(), image.NewUniform(c), image.Point{}, draw.Src)
	var b bytes.Buffer
	if err := png.Encode(&b, m); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// bytesAs answers with bytes under whatever type a site claims for them.
func bytesAs(kind string, data []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", kind)
		_, _ = w.Write(data)
	}
}

type found2 struct {
	details
	Picture *preview `json:"picture"`
}

// ask presses Fill in details in Saved, and checks that nothing was kept or logged.
func (f *fixture) ask(id string) (got found2) {
	f.t.Helper()
	before := f.dump()
	f.site.asked = nil
	var logged bytes.Buffer
	usual := log.Writer()
	log.SetOutput(&logged)
	w := f.send("POST", "/api/saved-links/"+id+"/details", asks, nil)
	log.SetOutput(usual)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
		f.t.Fatalf("ask = %d %s", w.Code, w.Body)
	}
	if strings.Contains(w.Body.String(), "SECRET") || logged.Len() > 0 {
		f.t.Errorf("the picture's address got out: %.300s %s", w.Body, &logged)
	}
	if f.dump() != before || f.pictures() != 0 && !strings.Contains(before, `"picture":"`) {
		f.t.Error("a read kept something")
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		f.t.Fatal(err)
	}
	return got
}

func (f *fixture) pictures() (n int) {
	f.t.Helper()
	if err := f.db.QueryRowContext(f.t.Context(), `SELECT COUNT(*) FROM saved_link_pictures`).Scan(&n); err != nil {
		f.t.Fatal(err)
	}
	return n
}

func keepBody(data []byte, expected string) string {
	return fmt.Sprintf(`{"data":%q,"expected":%q}`, base64.StdEncoding.EncodeToString(data), expected)
}

func TestAPictureIsFoundOnceAndKeptOnlyOnKeep(t *testing.T) {
	f := newFixture(t)
	f.site.pages = map[string]http.HandlerFunc{
		"http://example.org/s": to(story),
		story:                  html(named),
		cdnPic:                 bytesAs("text/plain", pngOf(t, color.RGBA{200, 30, 30, 255}, 1200, 630)),
	}
	item := f.call("POST", "/api/saved-links", `{"url":"http://example.org/s"}`, 201).Item
	path := "/api/saved-links/" + item.ID
	if len(f.site.asked) != 0 {
		t.Fatalf("saving asked for %v", f.site.asked)
	}
	got := f.ask(item.ID)
	if want := []string{"http://example.org/s", story, cdnPic}; !slices.Equal(f.site.asked, want) {
		t.Fatalf("one press asked for %v", f.site.asked)
	}
	if got.Title != "A story" || got.Host != "www.example.org" || got.Picture == nil || got.Picture.Host != "cdn.example.net" || got.Picture.Problem != "" {
		t.Fatalf("found %+v %+v", got, got.Picture)
	}
	if c, err := jpeg.DecodeConfig(bytes.NewReader(got.Picture.Data)); err != nil || c.Width != 480 || c.Height != 252 {
		t.Fatalf("the picture is %+v %v", c, err)
	}
	f.call("GET", path+"/picture", "", 404)

	f.site.asked = nil
	kept := f.call("PUT", path+"/picture", keepBody(got.Picture.Data, ""), 200).Item
	if kept.Picture == "" || kept.Revision != item.Revision || len(f.site.asked) != 0 {
		t.Fatalf("keep = %+v after %v", kept, f.site.asked)
	}
	f.call("PUT", path+"/picture", keepBody(got.Picture.Data, ""), 200)
	w := f.send("GET", path+"/picture", "", nil)
	if w.Code != 200 || w.Header().Get("Content-Type") != "image/jpeg" || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("picture = %d %v", w.Code, w.Header())
	}
	if _, err := jpeg.Decode(w.Body); err != nil {
		t.Fatal(err)
	}
	// The list says that there is one, and carries none of it.
	if dump := f.dump(); !strings.Contains(dump, kept.Picture) || len(dump) > 1000 {
		t.Fatalf("the list is %.1200s", dump)
	}
	if again := f.ask(item.ID); !again.Picture.Same || again.Picture.Data != nil {
		t.Fatalf("the same picture = %+v", again.Picture)
	}
	// Another one is offered, and replaces only the one that was seen.
	f.site.pages[cdnPic] = bytesAs("image/png", pngOf(t, color.RGBA{30, 30, 200, 255}, 400, 400))
	other := f.ask(item.ID)
	if other.Picture.Same || other.Picture.Data == nil {
		t.Fatalf("another picture = %+v", other.Picture)
	}
	if stale := f.call("PUT", path+"/picture", keepBody(other.Picture.Data, ""), 409); stale.Error != "changed" || stale.Item.Picture != kept.Picture {
		t.Fatalf("stale = %+v", stale)
	}
	f.call("PUT", path+"/picture", keepBody(other.Picture.Data, kept.Picture), 200)
	f.call("DELETE", path+"/picture", "", 200)
	if off := f.call("DELETE", path+"/picture", "", 200).Item; off.Picture != "" || off.Revision != item.Revision || f.pictures() != 0 {
		t.Fatalf("take off = %+v", off)
	}
	f.call("PUT", path+"/picture", keepBody(got.Picture.Data, ""), 200)
	f.call("DELETE", path, "", 204)
	if f.call("GET", path+"/picture", "", 404); f.pictures() != 0 {
		t.Fatal("the picture outlived its save")
	}
	f.call("PUT", path+"/picture", keepBody(got.Picture.Data, ""), 404)
}

func TestAPageWithoutAUsablePictureStillGivesItsName(t *testing.T) {
	f := newFixture(t)
	item := f.call("POST", "/api/saved-links", `{"url":"`+story+`"}`, 201).Item
	good := pngOf(t, color.White, 100, 100)
	for name, tc := range map[string]struct {
		head    string
		picture http.HandlerFunc
		fail    error
		problem string
	}{
		"names none":            {`<title>A story</title>`, nil, nil, "none"},
		"an address with a key": {strings.Replace(named, ".png", ".png?key=abc", 1), nil, nil, "blocked"},
		"on this computer":      {strings.Replace(named, cdnPic, "http://127.0.0.1:8765/api/settings", 1), nil, nil, "blocked"},
		"moves to a private":    {named, to("http://192.168.1.1/p.png"), nil, "blocked"},
		"resolves to a private": {named, nil, urlsafety.ErrBlockedAddress, "blocked"},
		"too many bytes":        {named, bytesAs("image/png", append(good, make([]byte, linkcontext.PictureMaxBytes)...)), nil, "too_large"},
		"a page":                {named, bytesAs("image/png", []byte("<!doctype html><title>No</title>")), nil, "unusable"},
		"svg":                   {named, bytesAs("image/png", []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`)), nil, "unusable"},
		"one pixel":             {named, bytesAs("image/png", pngOf(t, color.White, 1, 1)), nil, "unusable"},
		"gone":                  {named, http.NotFound, nil, "refused"},
		"slow":                  {named, nil, slow{}, "timeout"},
		"offline halfway":       {named, nil, io.ErrUnexpectedEOF, "unreachable"},
	} {
		f.site.pages = map[string]http.HandlerFunc{story: html(tc.head), cdnPic: tc.picture}
		f.site.failAt = map[string]error{cdnPic: tc.fail}
		got := f.ask(item.ID)
		if got.Title != "A story" || got.Problem != "" || got.Picture == nil || got.Picture.Problem != tc.problem || got.Picture.Data != nil {
			t.Errorf("%s = %+v %+v", name, got, got.Picture)
		}
		if len(f.site.asked) > 2 {
			t.Errorf("%s was tried again: %v", name, f.site.asked)
		}
		for _, asked := range f.site.asked {
			if strings.Contains(asked, "192.168") || strings.Contains(asked, "127.0.0.1") || strings.Contains(asked, "key=") {
				t.Errorf("%s asked for %s", name, asked)
			}
		}
	}
	// A page with a picture and no name worth offering, such as a Reel.
	f.site.failAt = nil
	f.site.pages = map[string]http.HandlerFunc{story: html(strings.Replace(named, "A story", "Example", 1)), cdnPic: bytesAs("", good)}
	if got := f.ask(item.ID); got.Problem != "no_title" || got.Title != "" || got.Picture.Data == nil {
		t.Errorf("only a picture = %+v %+v", got, got.Picture)
	}
	// What stands before the page asked for says nothing about it.
	f.site.pages[story] = html(strings.Replace(named, "A story", "Log in", 1))
	if got := f.ask(item.ID); got.Problem != "sign_in" || got.Picture != nil || len(f.site.asked) != 1 {
		t.Errorf("a sign-in page = %+v %+v", got, f.site.asked)
	}
	f.site.fail = io.ErrUnexpectedEOF
	if got := f.ask(item.ID); got.Problem != "unreachable" || got.Picture != nil || len(f.site.asked) != 1 {
		t.Errorf("offline = %+v %+v", got, f.site.asked)
	}
}

func TestOnlyThePressInSavedAsksForAPicture(t *testing.T) {
	f := newFixture(t)
	f.site.pages = map[string]http.HandlerFunc{story: html(named)}
	item := f.call("POST", "/api/saved-links", `{"url":"`+story+`"}`, 201).Item
	path := "/api/saved-links/" + item.ID + "/details"
	for _, request := range [][2]string{{path, ""}, {path, `{}`}, {path, `{"picture":false}`}, {details1, `{"url":"` + story + `"}`}} {
		if got := f.read(request[0], request[1], 200); len(got) != 2 || len(f.site.asked) != 1 {
			t.Errorf("%v = %v after %v", request, got, f.site.asked)
		}
	}
	f.read(details1, `{"url":"`+story+`","picture":true}`, 400)
	f.read(path, `{"picture":true,"address":"https://cdn.example.net/"}`, 400)
}

func TestPictureRoutesNeedTheOwnerAndTheFence(t *testing.T) {
	f := newFixture(t)
	good := pngOf(t, color.White, 100, 100)
	item := f.call("POST", "/api/saved-links", `{"url":"`+story+`"}`, 201).Item
	path := "/api/saved-links/" + item.ID + "/picture"
	f.call("PUT", path, keepBody(good, ""), 200)
	for _, body := range []string{``, `{}`, `{"data":"%%%"}`, keepBody([]byte("<svg/>"), ""), `{"data":"` + strings.Repeat("A", maxKeep) + `"}`} {
		if w := f.send("PUT", path, body, nil); w.Code != 400 {
			t.Errorf("keep %.40q = %d", body, w.Code)
		}
	}
	f.user.id = "someone-else"
	f.call("GET", path, "", 404)
	f.call("PUT", path, keepBody(good, ""), 404)
	f.call("DELETE", path, "", 404)
	if w := f.send("POST", "/api/saved-links/"+item.ID+"/details", asks, nil); w.Code != 404 || len(f.site.asked) != 0 {
		t.Errorf("another owner's read = %d after %v", w.Code, f.site.asked)
	}
	f.user.id = ""
	f.call("GET", path, "", 401)
	f.user.id = "local"
	if w := f.send("DELETE", path, "", func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }); w.Code != 403 {
		t.Errorf("another site = %d", w.Code)
	}
	if err := f.gate.TryFence(t.Context()); err != nil {
		t.Fatal(err)
	}
	f.call("PUT", path, keepBody(pngOf(t, color.Black, 90, 90), ""), 503)
	f.call("DELETE", path, "", 503)
	if f.pictures() != 1 {
		t.Error("written after the fence")
	}
}
