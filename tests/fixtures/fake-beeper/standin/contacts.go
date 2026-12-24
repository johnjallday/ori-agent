package standin

import (
	"net/http"
	"slices"
	"strconv"
	"strings"
)

// NumberMark is in every made-up person's number and in their ID. Only a change
// to the address book may show one.
const NumberMark = "5550199"

// numbers are the made-up people's. Somebody without one goes by a user name.
// Priya Nair has one number on both her apps.
func madeUpNumbers() map[string]string {
	return map[string]string{
		"Dana Kim": "+15550199142", "Jun Park": "+15550199143", "Mina Cho": "+15550199144", "Omar Reyes": "+15550199145",
		"Priya Nair": "+15550199146", "Sam Ortega": "+15550199147", "Lena Fischer": "+15550199148", "Dana Okafor": "+15550199149",
		"Parcel Point": "+15550199150",
	}
}

// person is somebody as Beeper's reference describes a user, in a chat and in
// the contact list alike. b.mu is held.
func (b *Beeper) person(name string) map[string]any {
	number := b.Numbers[name]
	if number == "" {
		return map[string]any{"id": "@" + strings.ToLower(strings.ReplaceAll(name, " ", "-")) + ":standin.test", "fullName": name, "isSelf": false}
	}
	return map[string]any{"id": "@" + strings.TrimPrefix(number, "+") + ":standin.test", "fullName": name, "phoneNumber": number, "isSelf": false}
}

// me is the person themselves on one account. b.mu is held.
func (b *Beeper) me(account string) map[string]any {
	me := map[string]any{"id": "@me:standin.test", "fullName": "Robin Vale", "isSelf": true}
	for _, one := range b.accounts {
		if one.ID == account && one.Phone != "" {
			me["phoneNumber"] = one.Phone
		}
	}
	return me
}

// listContacts answers GET /v1/accounts/{account}/contacts/list: everybody the
// account has a chat with, and the person themselves. A cursor here is the
// number of contacts already given.
func (b *Beeper) listContacts(w http.ResponseWriter, r *http.Request) {
	if b.allowed(w, r, "read") == nil {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	account := r.PathValue("account")
	if !slices.ContainsFunc(b.accounts, func(a Account) bool { return a.ID == account && a.Linked }) {
		refuse(w, http.StatusNotFound, "NOT_FOUND", "Account not found")
		return
	}
	if b.NoContacts {
		refuse(w, http.StatusInternalServerError, "INTERNAL", "The bridge does not answer")
		return
	}
	limit, err := strconv.Atoi(r.URL.Query().Get("limit"))
	if err != nil || limit < 1 || limit > 200 {
		refuse(w, http.StatusBadRequest, "BAD_REQUEST", "limit is 1 to 200")
		return
	}
	if b.ContactsPage > 0 {
		limit = min(limit, b.ContactsPage)
	}
	contacts := []map[string]any{b.me(account)}
	var seen []string
	for _, chat := range b.chats {
		for _, name := range chat.With {
			if chat.Account == account && !slices.Contains(seen, name) {
				seen = append(seen, name)
				contacts = append(contacts, b.person(name))
			}
		}
	}
	contacts = append(contacts, b.MoreContacts...)
	start, _ := strconv.Atoi(r.URL.Query().Get("cursor"))
	start = min(max(start, 0), len(contacts))
	end := min(start+limit, len(contacts))
	reply(w, http.StatusOK, map[string]any{"items": contacts[start:end], "hasMore": end < len(contacts), "oldestCursor": strconv.Itoa(end), "newestCursor": strconv.Itoa(start)})
}
