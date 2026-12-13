package server

import (
	"context"
	"errors"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (b *ServerBuilder) libraryHQ(ctx context.Context, owner string) string {
	if b.personalHQService == nil || b.followUpService == nil {
		return ""
	}
	status, err := b.personalHQService.Status(ctx, owner)
	tickets := b.ticketServiceForBridges()
	if err != nil || status == nil || !status.Valid || tickets == nil || !tickets.AcceptsTicketsFrom(status.WorkspaceID, owner) {
		return ""
	}
	return status.WorkspaceID
}

const libraryDateSource = "document_deadline"

func (b *ServerBuilder) libraryReviewed(ctx context.Context, owner, id string) bool {
	if b.followUpService == nil {
		return false
	}
	item, err := b.followUpService.FindBySource(ctx, owner, libraryDateSource, id)
	return err == nil && item != nil && item.RelatedTask != nil
}

// Only the reviewed title and date cross into Personal HQ. A retry after an
// interrupted link uses the same source and the same ticket creation key.
func (b *ServerBuilder) libraryTicket(ctx context.Context, owner, hq string, d filesearch.LibraryDeadline) (string, error) {
	if hq == "" || hq != b.libraryHQ(ctx, owner) {
		return "", filesearch.ErrMissing
	}
	const source = libraryDateSource
	due, err := time.ParseInLocation("2006-01-02", d.Date, time.Local)
	if err != nil {
		return "", err
	}
	item, err := b.followUpService.FindBySource(ctx, owner, source, d.ID)
	if errors.Is(err, followup.ErrNotFound) {
		item, err = b.followUpService.Capture(ctx, followup.CaptureInput{UserID: owner, WorkspaceID: hq, Category: followup.CategoryNeedsDecision, Title: d.Title, DueAt: &due, Source: followup.SourceRef{Type: source, ID: d.ID}, Provenance: followup.ProvenanceExplicit})
	}
	if err != nil || item == nil || item.WorkspaceID != hq {
		return "", filesearch.ErrUnavailable
	}
	if item.RelatedTask != nil {
		return item.RelatedTask.TaskID, nil
	}
	if !item.IsOpen() {
		return "", filesearch.ErrMissing
	}
	ticket, _, err := b.ticketServiceForBridges().CreateWithKey(workspace.TicketCreateInput{
		WorkspaceID: hq, State: workspace.TicketStateBacklog, Title: item.Title, DueDate: item.DueAt,
		Source: workspace.TicketSourceFollowUp, SourceID: item.ID, Actor: workspace.TicketActorUser, ActorID: owner,
	})
	if err != nil {
		return "", err
	}
	_, err = b.followUpService.LinkTask(ctx, owner, item.ID, followup.TaskRef{WorkspaceID: hq, TaskID: ticket.ID})
	return ticket.ID, err
}
