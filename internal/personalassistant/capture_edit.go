package personalassistant

import (
	"context"
	"errors"

	"github.com/johnjallday/ori-agent/internal/secondbrain"
)

type CaptureEdit struct {
	SourceRef string `json:"source_ref"`
	Name      string `json:"name"`
	Revision  string `json:"revision"`
	Text      string `json:"text"`
}

func (s *SecondBrainService) UpdateCapture(ctx context.Context, user string, in CaptureEdit) error {
	if _, err := secondbrain.PreviewRel(secondbrain.PreviewInbox, in.Name); err != nil || !secondbrain.ValidItemID(in.SourceRef) || !secondbrain.ValidItemID(in.Revision) {
		return ErrValidation
	}
	// As with DecideInbox, hold the connection lock for the file operation,
	// but don't persist anything about this edit in the sidecar.
	saved := errors.New("capture updated; sidecar unchanged")
	_, err := s.mutate(ctx, user, func(doc *SecondBrainDocument) error {
		if browseReference(*doc) != in.SourceRef {
			return ErrSecondBrainBrowseStale
		}
		w, err := secondbrain.NewWriter(doc.Connected())
		if err != nil {
			return err
		}
		if err := w.UpdateCapture(in.Name, in.Revision, in.Text); err != nil {
			return err
		}
		return saved
	})
	if errors.Is(err, saved) {
		s.dropInboxCache()
		return nil
	}
	return err
}
