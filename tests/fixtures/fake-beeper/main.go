// Command fake-beeper is a stand-in for Beeper Desktop with made-up accounts,
// so the Contacts station can be driven in a demo without the real Beeper.
// scripts/demo-beeper.sh builds it and says how to point a demo server at it.
//
// It listens on this computer only and never on the real Beeper's port. Its
// own page, http://127.0.0.1:<port>/standin, shows the tokens it gave and
// which were revoked, and changes how it answers.
package main

import (
	"flag"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

func main() {
	port := flag.String("port", "18373", "port on 127.0.0.1")
	life := flag.Duration("life", 30*24*time.Hour, "how long a token lasts")
	flag.Parse()

	listener, err := standin.Listen(*port)
	if err != nil {
		log.Fatal(err)
	}
	beeper := standin.New()
	beeper.Life = *life
	fmt.Printf("Stand-in Beeper: http://%s/standin\n", listener.Addr())
	server := &http.Server{Handler: beeper.Handler(), ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(server.Serve(listener))
}
