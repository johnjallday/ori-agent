package server

import (
	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
	"github.com/johnjallday/ori-agent/internal/briefcontacts"
	"github.com/johnjallday/ori-agent/internal/contactchange"
	"github.com/johnjallday/ori-agent/internal/maccontacts"
)

// wireContacts builds the HQ's Contacts station. beeper.Resolve decides here,
// once, where this server may look for Beeper: Beeper Desktop for a person's
// own Ori, a stand-in or nothing for a test, demo or branch server.
//
// The same answer decides about your Mac's Contacts app. A server on a stand-in
// Beeper has made-up people, so it may never start the real contacts helper: an
// Add there would write them into a real address book.
//
// The connection is kept as a mail login is, in the vault Ori opens by itself
// (wireEmailSetup unlocks it at start). Without a vault store the station still
// says whether Beeper is open, and keeps nothing.
func (b *ServerBuilder) wireContacts() {
	target := beeper.Resolve()
	client := beeper.NewClient(target)
	service := beeper.NewService(client, nil, nil)
	if b.vaultStore != nil && b.vaultKeyring != nil {
		service = beeper.NewService(client, b.vaultStore, b.vaultKeyring)
	}
	b.contactsHandler = beeperhttp.NewHandler(service, b.userProvider)
	changes := contactchange.NewService(service, maccontacts.NewHost(target.Desktop()))
	b.contactsHandler.SetContactChanges(changes)
	b.briefContacts = briefcontacts.NewService(service, changes)
	if b.chatHandler != nil {
		b.chatHandler.SetMessageSender(service)
	}
}
