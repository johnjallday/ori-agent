package server

import (
	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
)

// wireContacts builds the HQ's Contacts station. beeper.Resolve decides here,
// once, where this server may look for Beeper: Beeper Desktop for a person's
// own Ori, a stand-in or nothing for a test, demo or branch server.
//
// The connection is kept as a mail login is, in the vault Ori opens by itself
// (wireEmailSetup unlocks it at start). Without a vault store the station still
// says whether Beeper is open, and keeps nothing.
func (b *ServerBuilder) wireContacts() {
	client := beeper.NewClient(beeper.Resolve())
	service := beeper.NewService(client, nil, nil)
	if b.vaultStore != nil && b.vaultKeyring != nil {
		service = beeper.NewService(client, b.vaultStore, b.vaultKeyring)
	}
	b.contactsHandler = beeperhttp.NewHandler(service, b.userProvider)
	if b.chatHandler != nil {
		b.chatHandler.SetMessageSender(service)
	}
}
