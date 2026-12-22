package childenv

import (
	"slices"
	"testing"
)

func TestBuild_PassesTheShortListAndWhatIsNamed(t *testing.T) {
	environ := []string{
		"PATH=/bin", "HOME=/home/a", "LANG=en_US.UTF-8", "LC_ALL=C", "LC_CTYPE=UTF-8", "https_proxy=http://p",
		"XDG_CONFIG_HOME=/home/a/.config", "SSL_CERT_FILE=/ca.pem",
		"ANTHROPIC_API_KEY=k1", "OPENAI_API_KEY=k2", "ORI_VAULT_PASSPHRASE=p", "ORI_DATA_DIR=/d",
		"SHELL_ONLY=s", "DECLARED=d", "XDG_SESSION_ID=3", "SystemRoot=nope",
	}
	got := build("linux", environ, []string{"DECLARED", "NOT_THERE"}, map[string]string{"CONFIGURED": "c", "HOME": "/elsewhere"})
	want := []string{
		"CONFIGURED=c", "DECLARED=d", "HOME=/elsewhere", "LANG=en_US.UTF-8", "LC_ALL=C", "LC_CTYPE=UTF-8",
		"PATH=/bin", "SSL_CERT_FILE=/ca.pem", "XDG_CONFIG_HOME=/home/a/.config", "https_proxy=http://p",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got  %v\nwant %v", got, want)
	}
}

// A key or an ORI_ setting is there only when somebody named it.
func TestBuild_ANamedKeyIsPassed(t *testing.T) {
	environ := []string{"ANTHROPIC_API_KEY=k", "ORI_DATA_DIR=/d"}
	got := build("darwin", environ, []string{"ANTHROPIC_API_KEY"}, map[string]string{"ORI_DATA_DIR": "/mine"})
	if want := []string{"ANTHROPIC_API_KEY=k", "ORI_DATA_DIR=/mine"}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestBuild_WindowsComparesNamesWithoutCase(t *testing.T) {
	environ := []string{`=C:=C:\work`, `Path=C:\bin`, `SYSTEMROOT=C:\Windows`, "Declared=d", "Home=x", "OpenAI_API_Key=k"}
	got := build("windows", environ, []string{"DECLARED"}, map[string]string{"PATH": `C:\mine`, "home": "y"})
	want := []string{"Declared=d", `PATH=C:\mine`, `SYSTEMROOT=C:\Windows`, "home=y"}
	if !slices.Equal(got, want) {
		t.Fatalf("got  %v\nwant %v", got, want)
	}
	if value, ok := lookup("windows", map[string]string{"Token": "t"}, "TOKEN"); !ok || value != "t" {
		t.Fatalf("lookup = %q, %v", value, ok)
	}
	if _, ok := lookup("linux", map[string]string{"Token": "t"}, "TOKEN"); ok {
		t.Fatal("names differ by case outside Windows")
	}
}

// exec.Cmd reads a nil Env as "give the child everything".
func TestBuild_IsNeverNil(t *testing.T) {
	if got := build("linux", []string{"ORI_DATA_DIR=/d"}, nil, nil); got == nil || len(got) != 0 {
		t.Fatalf("got %#v, want an empty, non-nil list", got)
	}
}

// An empty value Ori has, or a configuration sets, stays an empty value: only a
// name nobody has is left out.
func TestBuild_KeepsEmptyValues(t *testing.T) {
	got := build("linux", []string{"NO_PROXY="}, []string{"GONE"}, map[string]string{"FLAG": ""})
	if want := []string{"FLAG=", "NO_PROXY="}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestNames_HoldsNoValue(t *testing.T) {
	if got, want := Names([]string{"B=secret=more", "A="}), []string{"A", "B"}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

// Sign-in is a login the CLI saved, never a key it would also accept.
func TestSignInListsHoldNoKey(t *testing.T) {
	for _, list := range [][]string{CodexSignIn, ClaudeSignIn, GeminiSignIn} {
		for _, name := range list {
			switch name {
			case "CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT_ID":
			default:
				t.Errorf("%s was added to a sign-in list; confirm it can never carry a credential", name)
			}
		}
	}
}
