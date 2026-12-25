package device

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The file on GitHub is read by every installed Ori with these same rules.
func TestTheCheckedInListIsWellFormed(t *testing.T) {
	file, err := os.ReadFile(filepath.Join("..", "..", filepath.FromSlash(LocalModelsFile)))
	if err != nil {
		t.Fatalf("installed Oris fetch the list from %s: %v", LocalModelsFile, err)
	}
	if string(file) != string(carriedList) {
		t.Fatal("Ori carries another list than the checked-in one")
	}
	models, err := ParseLocalModels(file)
	if err != nil {
		t.Fatalf("%s: %v", LocalModelsFile, err)
	}
	if len(CarriedLocalModels()) != len(models) {
		t.Fatalf("Ori carries %+v", CarriedLocalModels())
	}
}

func TestLocalModelsForIsTheLargestTheMemoryAllows(t *testing.T) {
	models := CarriedLocalModels()
	for _, model := range models {
		if got, ok := models.For(int64(model.MemoryGB) * GB); !ok || got != model {
			t.Errorf("%d GB: got %+v", model.MemoryGB, got)
		}
		// Part of the memory is kept for the hardware on many PCs.
		if got, _ := models.For(int64(model.MemoryGB)*GB - 300*(GB/1024)); got != model {
			t.Errorf("a little under %d GB: got %+v", model.MemoryGB, got)
		}
	}
	for _, memory := range []int64{0, 8 * GB, 12 * GB, 14 * GB} {
		if got, ok := models.For(memory); ok {
			t.Errorf("%d bytes: got %+v, want none", memory, got)
		}
	}
	if got, ok := models.For(512 * GB); !ok || got != models[len(models)-1] {
		t.Errorf("512 GB: got %+v", got)
	}
}

func TestParseLocalModelsRefusesTheWholeList(t *testing.T) {
	const good = `{"name":"small:4b","memory_gb":8,"download_gb":3.4}`
	list := func(rows ...string) string {
		return `{"version":1,"models":[` + strings.Join(rows, ",") + `]}`
	}
	if models, err := ParseLocalModels([]byte(list(good))); err != nil || len(models) != 1 {
		t.Fatalf("a good list: %+v, %v", models, err)
	}
	for name, text := range map[string]string{
		"nothing":            ``,
		"null":               `null`,
		"a page":             `<html>404</html>`,
		"cut off":            list(good)[:40],
		"two documents":      list(good) + list(good),
		"no version":         `{"models":[` + good + `]}`,
		"a newer version":    `{"version":2,"models":[` + good + `]}`,
		"no models":          `{"version":1}`,
		"an empty list":      list(),
		"an extra field":     `{"version":1,"models":[` + good + `],"url":"https://example.com"}`,
		"a command":          list(`{"name":"small:4b","memory_gb":8,"download_gb":3.4,"run":"sh"}`),
		"a repeated field":   list(`{"name":"evil/x:1b","name":"small:4b","memory_gb":8,"download_gb":3.4}`),
		"another spelling":   list(`{"NAME":"small:4b","memory_gb":8,"download_gb":3.4}`),
		"a missing size":     list(`{"name":"small:4b","memory_gb":8}`),
		"no memory":          list(`{"name":"small:4b","memory_gb":0,"download_gb":3.4}`),
		"negative memory":    list(`{"name":"small:4b","memory_gb":-8,"download_gb":-9}`),
		"negative size":      list(`{"name":"small:4b","memory_gb":8,"download_gb":-3.4}`),
		"memory in words":    list(`{"name":"small:4b","memory_gb":"8","download_gb":3.4}`),
		"larger than memory": list(`{"name":"small:4b","memory_gb":8,"download_gb":9}`),
		"the same memory":    list(good, `{"name":"other:4b","memory_gb":8,"download_gb":3}`),
		"a smaller one last": list(good, `{"name":"other:2b","memory_gb":4,"download_gb":2}`),
		"a bad row at last":  list(good, `{"name":"","memory_gb":16,"download_gb":3}`),
	} {
		if models, err := ParseLocalModels([]byte(text)); err == nil || models != nil {
			t.Errorf("%s was taken: %+v", name, models)
		}
	}
}

func TestLibraryName(t *testing.T) {
	for _, name := range []string{
		"qwen3.5:9b", "gemma4:26b", "qwen2.5vl:7b", "llama3.2-vision:11b", "gpt-oss:20b",
		"glm-4.7-flash:q4_K_M", "smollm2:135m", "gemma4:latest", "deepseek-r1:8b-0528-qwen3-q4_K_M",
	} {
		if !libraryName(name) {
			t.Errorf("%s was refused", name)
		}
	}
	for _, name := range []string{
		"", "qwen3.5", "qwen3.5:", ":9b", "qwen3.5:9b ", " qwen3.5:9b", "qwen3.5:9b\n", "Qwen3.5:9b",
		"someone/model:9b", "hf.co/someone/model:9b", "registry.ollama.ai/library/qwen3.5:9b",
		"https://example.com/x:9b", "example.com:9b", "example.com:443", "127.0.0.1:11434", "localhost:11434",
		"../x:9b", "x:../../y", `x\y:9b`, "x:9b@sha256", "x:9b; rm", "$(x):9b", "-x:9b", "x:-9b", "x::9b",
		"gpt-oss:120b-cloud", "qwen3.5:cloud", "qwen3.5:9b-CLOUD", "x:" + strings.Repeat("b", 200),
	} {
		if libraryName(name) {
			t.Errorf("%q was taken", name)
		}
	}
}
