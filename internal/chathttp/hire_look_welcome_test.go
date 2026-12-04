package chathttp

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspaceupdates"
)

// fakeHireLooks answers for one owner, workspace and lead only.
type fakeHireLooks struct {
	owner, workspace, agent string
	folders                 []string
	looking                 bool
}

func (f fakeHireLooks) HireLooks(owner, workspaceID, agent string) ([]string, bool) {
	if owner != f.owner || workspaceID != f.workspace || agent != f.agent {
		return nil, false
	}
	return f.folders, f.looking
}

// hire-starts-look PRD 28, 29: the welcome says, right after the
// introduction, that the lead is looking around the folder or looked; the
// rest of the welcome is unchanged.
func TestComposeLeadWelcome_SaysTheHiresLook(t *testing.T) {
	h, _, ws, _ := folderWelcomeFixture(t)
	for name, tc := range map[string]struct {
		folders []string
		looking bool
		want    string
	}{
		"one, looking":      {[]string{"Ori Music Demo"}, true, "I’m looking around Ori Music Demo. The report will be on the Map when it’s ready."},
		"one, finished":     {[]string{"Ori Music Demo"}, false, "I looked around Ori Music Demo. The report is waiting on the Map."},
		"several, looking":  {[]string{"A", "B"}, true, "I’m looking around 2 linked folders, one at a time. The reports will be on the Map when they’re ready."},
		"several, finished": {[]string{"A", "B", "C"}, false, "I looked around 3 linked folders. The reports are waiting on the Map."},
	} {
		t.Run(name, func(t *testing.T) {
			h.SetHireLookReader(fakeHireLooks{owner: "local", workspace: ws.ID, agent: "cli-agent", folders: tc.folders, looking: tc.looking})
			intro, state := composeIntro(t, h, ws)
			if state != workspaceupdates.StateReady {
				t.Fatalf("state = %q", state)
			}
			first, rest, _ := strings.Cut(intro, "\n\n")
			if !strings.HasPrefix(first, "Hi, I’m cli-agent") {
				t.Fatalf("introduction first: %q", intro)
			}
			if !strings.HasPrefix(rest, tc.want+"\n\n") {
				t.Fatalf("look line missing after the introduction: %q", intro)
			}
			for _, kept := range []string{noAssessmentLn, goalQuestion} {
				if !strings.Contains(rest, kept) {
					t.Fatalf("%q dropped: %q", kept, intro)
				}
			}
		})
	}
}

// PRD 30: with no look started (no reader, another lead's looks, none at
// all) the welcome is today's, word for word.
func TestComposeLeadWelcome_NoHireLookIsTodaysWelcome(t *testing.T) {
	h, _, ws, _ := folderWelcomeFixture(t)
	today, _ := composeIntro(t, h, ws)
	for name, reader := range map[string]hireLookReader{
		"none":         fakeHireLooks{owner: "local", workspace: ws.ID, agent: "cli-agent"},
		"another lead": fakeHireLooks{owner: "local", workspace: ws.ID, agent: "Old Manager", folders: []string{"A"}, looking: true},
	} {
		h.SetHireLookReader(reader)
		if got, _ := composeIntro(t, h, ws); got != today {
			t.Fatalf("%s: welcome changed:\n%q\n%q", name, got, today)
		}
	}
}
