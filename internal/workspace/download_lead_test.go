package workspace

import "testing"

func TestTheNoticeFollowsItsWorkspacesLead(t *testing.T) {
	f := newHelpFixture(t)
	gone := map[string]bool{}
	f.h.SetDownloadLead(func(workspaceID, name string) *DownloadLead {
		if workspaceID != f.id || gone[name] {
			return nil
		}
		return &DownloadLead{Lead: name, WorkspaceCopy: true}
	})
	f.add(t, "Invoice.pdf")
	f.notice(t, 1)
	lead := func(name string) {
		t.Helper()
		f.update(t, f.id, func(ws *Workspace) error {
			if !ws.HasAgent(name) {
				if err := ws.AddAgent(name); err != nil {
					return err
				}
			}
			return ws.SetEntryAgentName(name)
		})
	}
	expect := func(want string) {
		t.Helper()
		status := f.status(t)
		got := ""
		if status.Links[0].Lead != nil {
			got = status.Links[0].Lead.Lead
		}
		if got != want || status.Notice == nil || status.Notice.Count != 1 {
			t.Fatalf("lead %q, want %q, with the notice still open: %+v", got, want, status.Notice)
		}
	}
	lead("Avery")
	expect("Avery")
	lead("Blake")
	expect("Blake")
	gone["Blake"] = true
	expect("")
}
