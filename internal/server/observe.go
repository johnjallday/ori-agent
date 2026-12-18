package server

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

type observeMemory struct{ b *ServerBuilder }

func (m observeMemory) Version(ctx context.Context, hq string) (int64, error) {
	service := m.b.personalAssistantLearning
	id, err := service.GlobalMemoryWorkspace(ctx, userprofile.LocalUserID)
	if err != nil || id != hq {
		return 0, personalassistant.ErrGlobalMemoryUnavailable
	}
	return service.CurrentStateVersion(ctx, userprofile.LocalUserID)
}

func (m observeMemory) Save(ctx context.Context, version int64, requestID, text string) error {
	_, err := m.b.personalAssistantLearning.SaveExplicit(ctx, userprofile.LocalUserID, version, requestID, "how_you_work", text)
	return err
}
