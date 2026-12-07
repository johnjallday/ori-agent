package environ

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDotEnvDirIsTheCurrentDirectoryUnlessSet(t *testing.T) {
	t.Setenv(DotEnvDirVar, "")
	if got := DotEnvDir(); got != "." {
		t.Errorf("unset: DotEnvDir() = %q, want %q", got, ".")
	}
	t.Setenv(DotEnvDirVar, "/checkout")
	if got := DotEnvDir(); got != "/checkout" {
		t.Errorf("set: DotEnvDir() = %q, want %q", got, "/checkout")
	}
}

func TestLoadDotEnvFromDotEnvDirKeepsSetVariables(t *testing.T) {
	dir := t.TempDir()
	content := "# comment\n\nORI_TEST_DOTENV_NEW=\"two words\"\nORI_TEST_DOTENV_SET=from-file\nnot a pair\n"
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(DotEnvDirVar, dir)
	t.Setenv("ORI_TEST_DOTENV_SET", "from-shell")
	t.Setenv("ORI_TEST_DOTENV_NEW", "")
	if err := os.Unsetenv("ORI_TEST_DOTENV_NEW"); err != nil {
		t.Fatal(err)
	}

	LoadDotEnv(DotEnvDir())

	if got := os.Getenv("ORI_TEST_DOTENV_NEW"); got != "two words" {
		t.Errorf("key from the file = %q, want %q", got, "two words")
	}
	if got := os.Getenv("ORI_TEST_DOTENV_SET"); got != "from-shell" {
		t.Errorf("a variable already set was overwritten: %q", got)
	}
}
