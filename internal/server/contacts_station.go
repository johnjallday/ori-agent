package server

import (
	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
)

// wireContacts builds the HQ's Contacts station. beeper.Resolve decides here,
// once, where this server may look for Beeper: Beeper Desktop for a person's
// own Ori, a stand-in or nothing for a test, demo or branch server.
func (b *ServerBuilder) wireContacts() {
	b.contactsHandler = beeperhttp.NewHandler(beeper.NewClient(beeper.Resolve()))
}
