package standin

import (
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"time"
)

// MessageMark is in the text of every made-up message. Ori counts messages by
// their dates and never takes a word of one, so nothing of its may hold this.
const MessageMark = "MESSAGE-NOBODY-MAY-SEE"

// messagesPage is how many messages one answer holds. Beeper's reference names
// no number.
const messagesPage = 20

// messageGap is the time between two made-up messages of a chat.
const messageGap = 6 * time.Hour

type madeUpMessage struct {
	at     time.Time
	mine   bool
	kind   string
	hidden bool
	text   string
}

// activity is when something last happened in a chat, seen from now. b.mu is
// held.
func (b *Beeper) activity(chat Chat, now time.Time) time.Time {
	at := now.Add(-chat.Ago)
	if b.HoldActivity {
		return at
	}
	for _, sent := range b.sent {
		if sent.Chat == chat.ID && sent.At.After(at) {
			at = sent.At
		}
	}
	return at
}

// history is a chat's messages, the newest first. Beside those written by
// either side it holds a reaction, a notice and a hidden message of Robin's,
// which are nothing Robin wrote. b.mu is held.
func (b *Beeper) history(chat Chat) []madeUpMessage {
	var out []madeUpMessage
	for _, sent := range slices.Backward(b.sent) {
		if sent.Chat == chat.ID {
			out = append(out, madeUpMessage{at: sent.At, mine: true, kind: "TEXT", text: MessageMark + " " + sent.Text})
		}
	}
	at := time.Now().Add(-chat.Ago)
	add := func(mine bool, kind string, hidden bool) {
		out = append(out, madeUpMessage{at: at, mine: mine, kind: kind, hidden: hidden, text: fmt.Sprintf("%s %d in %s", MessageMark, len(out), chat.Title)})
		at = at.Add(-messageGap)
	}
	for mine, theirs := chat.Mine, chat.Theirs; mine > 0 || theirs > 0; {
		if theirs > 0 {
			add(false, "TEXT", false)
			theirs--
		}
		if mine > 0 {
			add(true, "TEXT", false)
			mine--
		}
	}
	add(true, "REACTION", false)
	add(true, "NOTICE", false)
	add(true, "TEXT", true)
	return out
}

// listMessages answers GET /v1/chats/{chat}/messages. A cursor here is the
// number of messages already given.
func (b *Beeper) listMessages(w http.ResponseWriter, r *http.Request) {
	if b.allowed(w, r, "read") == nil {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	chat, ok := b.chat(r.PathValue("chat"))
	if !ok || b.NoMessages {
		refuse(w, http.StatusNotFound, "NOT_FOUND", "Chat not found")
		return
	}
	if slices.Contains(b.Uncountable, chat.Title) {
		refuse(w, http.StatusInternalServerError, "INTERNAL", "The bridge does not answer")
		return
	}
	if direction := r.URL.Query().Get("direction"); direction != "" && direction != "before" {
		refuse(w, http.StatusBadRequest, "BAD_REQUEST", "the stand-in only goes back")
		return
	}
	all := b.history(chat)
	start, _ := strconv.Atoi(r.URL.Query().Get("cursor"))
	start = min(max(start, 0), len(all))
	end := min(start+messagesPage, len(all))
	items := []map[string]any{}
	for i, message := range all[start:end] {
		items = append(items, map[string]any{
			"id": fmt.Sprintf("m-%d-%s", start+i, chat.ID), "chatID": chat.ID, "accountID": chat.Account, "senderID": "@someone:standin.test",
			"sortKey": strconv.Itoa(len(all) - start - i), "timestamp": message.at.UTC().Format(time.RFC3339),
			"isSender": message.mine, "type": message.kind, "isHidden": message.hidden, "text": message.text,
		})
	}
	if b.OldestFirst {
		slices.Reverse(items)
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "hasMore": end < len(all), "oldestCursor": strconv.Itoa(end), "newestCursor": strconv.Itoa(start)})
}

// Crowd adds many more made-up people, one a day back from the newest.
func (b *Beeper) Crowd(count int) {
	first := []string{"Ada", "Ben", "Cleo", "Dario", "Edda", "Finn", "Greta", "Hugo", "Ines", "Jonas", "Kira", "Leo", "Maya", "Nils", "Olga", "Paul", "Runa", "Silas", "Tess", "Vera"}
	last := []string{"Abbott", "Brandt", "Costa", "Duarte", "Engel", "Falk", "Grant", "Holm", "Ibsen", "Jansen", "Keller", "Lund", "Moreau", "Novak", "Olsen", "Petrov", "Quist", "Rossi", "Stein", "Turner"}
	for i := range count {
		name := first[i%len(first)] + " " + last[(i/len(first)+i)%len(last)]
		if i >= len(first)*len(last) {
			name += " " + strconv.Itoa(i)
		}
		b.AddChat(Chat{
			ID: fmt.Sprintf("!%s-crowd-%d:standin.test", ChatMark, i), Account: "local-whatsapp_ba_robin", Title: name, Type: "single",
			With: []string{name}, Ago: time.Duration(i+10) * day, Mine: 1, Theirs: 1,
		})
	}
}
