package workspace

import (
	"strings"
	"testing"
)

// Chat's section is exactly what it was before a second instruction existed,
// and a turn nobody answers during gets the same heading and list with an
// instruction that never tells the agent to ask.
func TestRulesSection_AskingAndUnattendedShareOneList(t *testing.T) {
	rules := []string{"Leave the folder Live sets out of this Home's songs.", "Call a song by its folder name."}
	list := "- Leave the folder Live sets out of this Home's songs.\n- Call a song by its folder name.\n"
	asking := RenderRulesPromptSection(rules)
	want := "## Workspace Rules\n\nThe owner of this workspace set these rules. Follow every one of them on every run. " +
		"When a request conflicts with a rule, even a request from the owner, name the rule and ask before going against it.\n\n" + list
	if asking != want {
		t.Fatalf("chat's section changed:\n%q\nwant\n%q", asking, want)
	}
	unattended := RenderUnattendedRulesPromptSection(rules)
	if !strings.HasPrefix(unattended, "## Workspace Rules\n\nThe owner of this workspace set these rules. ") ||
		!strings.HasSuffix(unattended, "\n\n"+list) {
		t.Fatalf("unattended section does not share the heading and list: %q", unattended)
	}
	for _, unwanted := range []string{"ask before", "name the rule", "every run"} {
		if strings.Contains(strings.TrimSuffix(unattended, list), unwanted) {
			t.Fatalf("unattended instruction says %q: %q", unwanted, unattended)
		}
	}
	for _, wanted := range []string{"No one can answer", "never go against a rule", "adds no tool and lifts no limit"} {
		if !strings.Contains(unattended, wanted) {
			t.Fatalf("unattended instruction lacks %q: %q", wanted, unattended)
		}
	}
	if RenderUnattendedRulesPromptSection(nil) != "" || RenderRulesPromptSection([]string{}) != "" {
		t.Fatal("no rules must render nothing")
	}
	long := strings.Repeat("x", RuleMaxChars)
	if section := RenderUnattendedRulesPromptSection([]string{long}); !strings.Contains(section, "- "+long+"\n") {
		t.Fatal("a full-length rule was not sent whole")
	}
}
