package device

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// LocalModel is one model Ori suggests for running AI on this computer.
type LocalModel struct {
	// Name is its name in Ollama's library.
	Name string `json:"name"`
	// MemoryGB is the memory a computer needs for it.
	MemoryGB int `json:"memory_gb"`
	// DownloadGB is its rough download size, in the units Ollama's library uses.
	DownloadGB float64 `json:"download_gb"`
}

// LocalModels is a list of suggestions, the largest last.
type LocalModels []LocalModel

const (
	// LocalModelsFile is where the list is in Ori's repository. Installed Oris
	// fetch it from there, so it must not move or be renamed.
	LocalModelsFile = "internal/device/local_models.json"
	// localModelsVersion is the one format this Ori understands. An Ori that
	// meets another one uses the list it carries.
	localModelsVersion = 1
	maxModelName       = 100
)

// carriedList is that very file, as it was when this Ori was built.
//
// Each model on it was tried on what an assistant does first: a daily brief and
// a question in chat. The memory is what it held after a chat, and 6 GB for
// everything else that runs, up to the next size computers are sold with. Below
// 16 GB Ori suggests none: the smaller model tried, qwen3.5:4b, answered one
// chat question in six.
//
//go:embed local_models.json
var carriedList []byte

// CarriedLocalModels is the list inside this Ori.
func CarriedLocalModels() LocalModels {
	models, err := ParseLocalModels(carriedList)
	if err != nil {
		return nil // TestTheCheckedInListIsWellFormed keeps this from shipping
	}
	return models
}

// ParseLocalModels reads a list, one Ori carries or one it fetched. One thing
// wrong refuses all of it, since a name on it is what Ollama is told to download.
func ParseLocalModels(data []byte) (LocalModels, error) {
	var file struct {
		Version int         `json:"version"`
		Models  LocalModels `json:"models"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		return nil, err
	}
	if file.Version != localModelsVersion {
		return nil, fmt.Errorf("format version %d is not %d", file.Version, localModelsVersion)
	}
	if len(file.Models) == 0 {
		return nil, errors.New("no models")
	}
	for i, model := range file.Models {
		switch {
		case !libraryName(model.Name):
			return nil, fmt.Errorf("model %d: %q is not a local model in Ollama's library", i+1, model.Name)
		case model.DownloadGB <= 0 || float64(model.MemoryGB) <= model.DownloadGB:
			return nil, fmt.Errorf("%s: the sizes must be positive, and the memory more than the download", model.Name)
		case i > 0 && model.MemoryGB <= file.Models[i-1].MemoryGB:
			return nil, fmt.Errorf("%s: must need more memory than the model before it", model.Name)
		}
	}
	// Go's decoder lets extra fields, repeated ones and other spellings pass.
	// Written again, a list that had any of them comes out different.
	var got bytes.Buffer
	want, err := json.Marshal(file)
	if err != nil {
		return nil, err
	}
	if err := json.Compact(&got, data); err != nil {
		return nil, err
	}
	if !bytes.Equal(got.Bytes(), want) {
		return nil, fmt.Errorf("must hold these fields only, in this order and spelling: %s", want)
	}
	return file.Models, nil
}

// libraryNamePattern is <name>:<tag> as Ollama's own library has them. There is
// no room in it for a registry, a user's folder or an address: a dot is only
// ever followed by a version's digit.
var libraryNamePattern = regexp.MustCompile(`^[a-z][a-z0-9]*(?:[-_][a-z0-9]+|\.[0-9][a-z0-9]*)*:([A-Za-z0-9][A-Za-z0-9._-]*)$`)

// libraryName tells whether name is a model Ollama downloads from its library
// and runs on this computer. The tag is needed: Ollama lists models with it.
func libraryName(name string) bool {
	match := libraryNamePattern.FindStringSubmatch(name)
	if match == nil || len(name) > maxModelName {
		return false
	}
	// Digits alone would be a port. A cloud model runs on somebody's servers.
	return strings.Trim(match[1], "0123456789.") != "" && !strings.Contains(strings.ToLower(name), "cloud")
}

// For answers with the largest model on the list that a computer with that much
// memory can run, or false when there is none.
func (models LocalModels) For(totalRAM int64) (LocalModel, bool) {
	memoryGB := soldGB(totalRAM)
	for _, model := range slices.Backward(models) {
		if memoryGB >= model.MemoryGB {
			return model, true
		}
	}
	return LocalModel{}, false
}
