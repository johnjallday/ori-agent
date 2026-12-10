package session

import "testing"

func TestWriteCardHistoryNeverRearmsAPreviousProcess(t *testing.T) {
	card, err := decodeWriteCard(`{"id":"old","state":"Waiting","calls":[{"tool":"record","arguments":"{\"value\":42}","state":"Waiting"}],"process":"another process"}`)
	if err != nil || card.State != "Expired" || card.Calls[0].State != "Not run" || card.Calls[0].Arguments != `{"value":42}` || card.Notice != "This request expired. Ask again." {
		t.Fatalf("card=%+v err=%v", card, err)
	}
}
