package chathttp

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/awayreview"
)

func TestChatScanNotInBackgroundWorkspaceToolRegistry(t *testing.T) {
	f := newReplyOfferFixture(t)
	p := f.ag.WorkspaceTools
	if toolNames(p)[awayreview.ScanToolName] {
		t.Fatal("scan available in the shared tool factory")
	}
	p.scan = &awayreview.ScanTool{}
	if toolNames(p)[awayreview.ScanToolName] {
		t.Fatal("scan without owner chat")
	}
	p.ownerHomeChat = true
	if !toolNames(p)[awayreview.ScanToolName] {
		t.Fatal("missing request tool")
	}
	p.runTaskID = "run"
	if toolNames(p)[awayreview.ScanToolName] {
		t.Fatal("scan during a background run")
	}
	p.runTaskID = ""
	p.taskID = "task"
	if toolNames(p)[awayreview.ScanToolName] {
		t.Fatal("scan while executing a ticket")
	}
}
