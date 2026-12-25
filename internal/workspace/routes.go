package workspace

import "net/http"

// RegisterRoutes registers workspace-runtime HTTP routes on the mux using Go
// 1.22 method+pattern routing. These patterns are strictly more specific than
// the "/api/workspaces/" subtree the server's handleWorkspaceAPI owns, so
// ServeMux dispatches them here and leaves workspace CRUD (and any not-yet-
// migrated runtime families still handled by routeWorkspaceRuntimeRequest) to
// that handler.
//
// Handlers read {workspaceID} (workspace) and {attachmentId} via r.PathValue.
//
// This function grows one route family per router-refactor slice; today it
// covers attachments and trash (G2a).
func RegisterRoutes(mux *http.ServeMux, h *HTTPHandler) {
	// Attachments + trash (G2a). The literal /attachments/bulk-trash is more
	// specific than /attachments/{attachmentId}, and each sub-action
	// (trash/restore/relink/locate/move) is more specific than the bare
	// /attachments/{attachmentId}, so ServeMux precedence resolves them
	// unambiguously.
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/attachments", h.CreateAttachment)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/attachments/bulk-trash", h.BulkMoveToTrash)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/attachments/{attachmentId}", h.UpdateAttachment)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/attachments/{attachmentId}", h.DeleteAttachment)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/attachments/{attachmentId}/trash", h.MoveToTrash)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/attachments/{attachmentId}/restore", h.RestoreFromTrash)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/attachments/{attachmentId}/relink", h.RelinkAttachmentFile)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/attachments/{attachmentId}/locate", h.LocateAttachmentFile)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/attachments/{attachmentId}/move", h.MoveAttachmentFile)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/trash", h.ListTrash)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/trash/{attachmentId}", h.EmptyTrash)

	// Tasks (G2b). output-spec/draft accepts POST+PATCH and output-spec/discard
	// accepts POST+DELETE, each registered as separate patterns to one handler.
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/tasks", h.CreateTask)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/tasks/{taskId}", h.UpdateTask)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/tasks/{taskId}", h.DeleteTask)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/tasks/{taskId}/results/append-csv", h.AppendResultToCSV)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/tasks/{taskId}/results/export-csv", h.ExportResultCSV)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/tasks/{taskId}/output-spec/draft", h.SaveTaskOutputSpecDraft)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/tasks/{taskId}/output-spec/draft", h.SaveTaskOutputSpecDraft)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/tasks/{taskId}/output-spec/approve", h.ApproveTaskOutputSpecDraft)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/tasks/{taskId}/output-spec/discard", h.DiscardTaskOutputSpecDraft)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/tasks/{taskId}/output-spec/discard", h.DiscardTaskOutputSpecDraft)

	// Files + folders (G2d). ServeFile takes a {relativePath...} wildcard for
	// nested file paths; the more-specific literals (/files/tree, /files/open,
	// /files/reveal) win over it by ServeMux precedence.
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/files/tree", h.GetWorkspaceFilesTree)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/folder-copy/preview", h.previewFolderCopy)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/folder-copy/confirm", h.confirmFolderCopy)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/files-layout", h.GetFilesLayout)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/folders", h.CreateWorkspaceFolder)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/folders/{folderId}", h.UpdateWorkspaceFolder)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/folders/{folderId}", h.UpdateWorkspaceFolder)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/folders/{folderId}", h.DeleteWorkspaceFolder)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/files/open", h.OpenWorkspaceFile)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/files/reveal", h.RevealWorkspaceFile)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/files", h.UploadFile)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/files/{relativePath...}", h.ServeFile)

	// Outputs: what task runs saved under the workspace's outputs/ folder,
	// read-only. The literal /outputs/tree wins over the wildcard, as
	// /files/tree does, so an output named "tree" at the top of the folder is
	// listed but cannot be read by this route.
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/outputs/tree", h.GetWorkspaceOutputsTree)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/outputs/{relativePath...}", h.ServeWorkspaceOutputFile)

	// Agents: list profiles + in-place model edit (G2e). The /agents/{name}/*
	// sub-resources are registered separately in server/routes.go; POST/DELETE
	// /agents fall through to the session handler (add/remove agent).
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agents", h.ListWorkspaceAgentProfiles)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/agents/{name}", h.UpdateWorkspaceAgentModel)

	// Workspace runtime misc (G2e).
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/project/open", h.OpenWorkspaceProject)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/project/show-folder", h.ShowWorkspaceProjectFolder)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/events", h.GetWorkspaceEvents)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/output-dir", h.GetWorkspaceOutputDir)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/output-dir/open", h.OpenWorkspaceOutputDir)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-snapshots", h.ListAgentSnapshots)

	// Directories (G2e). {dirId} is a single segment; ReadDirectoryFile takes a
	// {filePath...} wildcard for nested files under a directory.
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories", h.CreateDirectory)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories", h.ListDirectories)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}", h.GetDirectory)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/directories/{dirId}", h.UpdateDirectory)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/directories/{dirId}", h.UpdateDirectory)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/directories/{dirId}", h.DeleteDirectory)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/open", h.OpenLinkedFile)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/preview", h.PreviewLinkedFile)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/trash-file", h.TrashLinkedFile)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/trash-folder", h.TrashLinkedFolder)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/move-item", h.MoveLinkedItem)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/move-items", h.MoveLinkedItems)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/move-review", h.ReviewLinkedMove)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/suggest-folders", h.SuggestLinkedFolders)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/suggest-places", h.SuggestPlaces)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/apply-folder-proposal", h.ApplyFolderProposal)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/folder-proposals/{proposalID}", h.GetFolderProposal)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/folder-proposals/{proposalID}/choices", h.EditFolderProposal)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/folder-proposals/{proposalID}/new-folder", h.EditFolderProposalNewFolder)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/folder-proposals/{proposalID}/revise", h.ReviseFolderProposal)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/folder-proposals/{proposalID}/cancel", h.CancelFolderProposal)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/folder-proposals/{proposalID}/apply", h.ApplyFolderProposalDraft)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/folder-proposals", h.ListFolderProposals)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/undo-move", h.UndoLinkedMove)
	// A ticket's own move: what it would do now, and a person's press on Move.
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/tickets/{ticketID}/move", h.GetTicketMove)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/tickets/{ticketID}/move", h.RunTicketMove)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/entries", h.ListLinkedFilePage)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/manager-review", h.ManagerReview)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/desktop", h.DesktopWorkbench)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/desktop", h.DesktopAction)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/desktop-destinations", h.DesktopDestinations)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/asking-files", h.ListAskingDownloads)
	// One answer for this person's Downloads, however many workspaces link it.
	mux.HandleFunc("GET /api/downloads/help", h.GetDownloadHelp)
	mux.HandleFunc("POST /api/downloads/help/mode", h.ChooseDownloadHelp)
	mux.HandleFunc("POST /api/downloads/help/leave", h.LeaveDownloads)
	mux.HandleFunc("POST /api/downloads/help/return", h.ReturnToDownloads)
	// Downloads for Ori: the Mailroom's controls, and the extension's one socket,
	// the only path its origin may reach (internal/server/request_guard.go).
	mux.HandleFunc("GET /api/downloads/browser", h.GetDownloadsBrowser)
	mux.HandleFunc("POST /api/downloads/browser/folder", h.PutDownloadsExtension)
	mux.HandleFunc("POST /api/downloads/browser/pair", h.PairDownloadsBrowser)
	mux.HandleFunc("POST /api/downloads/browser/cancel", h.CancelDownloadsBrowser)
	mux.HandleFunc("POST /api/downloads/browser/disconnect", h.DisconnectDownloadsBrowser)
	mux.HandleFunc("GET "+DownloadsChromePath, h.DownloadsChrome)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-batch", h.DownloadBatch)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-chat", h.DownloadChat)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-request", h.DownloadRequest)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-email/sender", h.DownloadEmailSender)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-email/review", h.DownloadEmailReview)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-email/send", h.DownloadEmailSend)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-email/outcome", h.DownloadEmailOutcome)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-suggestions", h.DownloadSuggestions)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-preview", h.PreviewDownload)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-move", h.MoveDownload)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/download-ticket", h.DownloadTicketDestinations)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/directories/{dirId}/download-ticket", h.CreateDownloadTicket)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/files", h.ListDirectoryFiles)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/directories/{dirId}/files/{filePath...}", h.ReadDirectoryFile)
}
