package session

import (
	"strings"
	"testing"
)

func TestMessageCardAfterARestart(t *testing.T) {
	const call = `"calls":[{"state":"Waiting","message":{"people":[{"key":"k","name":"Dana Kim","app":"WhatsApp"}],"text":"On my way","max_text":2000,"line":"Beeper isn't open. Not sent."}}],"process":"another process"}`
	waiting, err := decodeWriteCard(`{"id":"old","state":"Waiting",` + call)
	if err != nil || waiting.State != "Expired" || waiting.Message().Line != "" || waiting.Message().Text != "On my way" || !strings.Contains(waiting.transcriptLine(), "not sent") {
		t.Fatalf("%+v %v", waiting, err)
	}
	// It stopped while a send was under way: nobody can know.
	running, err := decodeWriteCard(`{"id":"old","state":"Running",` + call)
	if err != nil || running.State != MessageUnknown || running.Notice != "" || running.Message().Line != MessageUnclear || !strings.Contains(running.transcriptLine(), "could not tell") {
		t.Fatalf("%+v %v", running, err)
	}
}

func TestWriteCardHistoryNeverRearmsAPreviousProcess(t *testing.T) {
	card, err := decodeWriteCard(`{"id":"old","state":"Waiting","calls":[{"tool":"record","arguments":"{\"value\":42}","state":"Waiting"}],"process":"another process"}`)
	if err != nil || card.State != "Expired" || card.Calls[0].State != "Not run" || card.Calls[0].Arguments != `{"value":42}` || card.Notice != "This request expired. Ask again." {
		t.Fatalf("card=%+v err=%v", card, err)
	}
}
