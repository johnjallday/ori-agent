package folderagent

import (
	"context"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A folder fed into a Home that still holds its offer to learn the songs, or
// whose owner answered it, is that Home's one question: the Home's lead does not
// ask as well. Another Home is not this folder's.
func TestHomeSongsAsked_AFedFoldersOfferIsTheHomesOneQuestion(t *testing.T) {
	ctx := context.Background()
	songs := &fakeSongs{state: workspace.SongDetailsNone, facts: sampleFacts()}
	h, id, _ := afterLooking(t, songs, learnedReply())
	if view := viewOf(t, h, id); view.SongsOffer == nil {
		t.Fatalf("setup: no offer waits: %+v", view)
	}
	if !h.svc.HomeSongsAsked(ctx, demoHomeID) {
		t.Fatal("a waiting offer is not the Home's question")
	}
	if h.svc.HomeSongsAsked(ctx, "some-other-home") || h.svc.HomeSongsAsked(ctx, "") {
		t.Fatal("another Home is asked by this folder")
	}
	// Not now on the folder's own offer: answered, so the Home is not asked again.
	if _, err := h.svc.AnswerSongs(ctx, "u1", id, false); err != nil {
		t.Fatal(err)
	}
	if view := viewOf(t, h, id); view.SongsOffer != nil || !h.svc.HomeSongsAsked(ctx, demoHomeID) {
		t.Fatalf("after Not now: offer %+v, asked %v", view.SongsOffer, h.svc.HomeSongsAsked(ctx, demoHomeID))
	}
	var none *Service
	if none.HomeSongsAsked(ctx, demoHomeID) {
		t.Fatal("no service asked")
	}
}
