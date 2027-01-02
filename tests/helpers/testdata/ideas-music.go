// Emit a matching provider pin and Home for the isolated Ideas browser test.
// Reuse Ori's native Home artwork fixture. No external plugin or installation.
package main

import (
	"encoding/json"
	"log"
	"os"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func main() {
	var record plugin.InstalledPlugin
	if err := json.NewDecoder(os.Stdin).Decode(&record); err != nil {
		log.Fatal(err)
	}
	fixture, err := plugin.Load("internal/plugin/testdata/writing-base", "", plugin.FormatClaude)
	if err != nil {
		log.Fatal(err)
	}
	record.InstallDir = fixture.InstallDir
	c := record.WorkspaceSurfaces
	c.SchemaVersion, c.Name, c.Version = plugin.SurfaceSchemaVersion, record.Name, record.Version
	c.RequiresHostFeatures = fixture.WorkspaceSurfaces.RequiresHostFeatures
	home := &c.AssistantProgramHomes[0]
	home.Experience = fixture.WorkspaceSurfaces.AssistantProgramHomes[0].Experience
	state := workspace.AssistantProgramState{
		SchemaVersion: 1, StateRevision: 1, PluginAvailable: true,
		Key:         workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: record.Name, ProgramID: home.ID},
		Declaration: home.AssistantProgram(),
		HomeProvider: &workspace.AssistantProgramHomeOwner{
			PluginID: record.Name, PluginVersion: record.Version, ProgramID: home.ID,
			HomeSchemaVersion: home.SchemaVersion, HomeVersion: home.Version,
			DeclarationDigest: projecttemplates.AssistantProgramHomeDigest(*home),
			PluginGeneration:  record.Generation, ComponentFingerprint: record.ComponentFingerprint,
		},
	}
	if err := json.NewEncoder(os.Stdout).Encode(map[string]any{"record": record, "state": state}); err != nil {
		log.Fatal(err)
	}
}
