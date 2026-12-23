package chathttp

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/picture"
)

// maxChatBodyBytes is the largest message POST /api/chat reads: four attachments
// of the composer's 10 MB each, in base64, and the text beside them. The
// composer checks the same number (CHAT_BODY_LIMIT in chat-not-sent.js).
const maxChatBodyBytes = 56 << 20

const (
	messageTooLargeLine = "Not sent. These attachments are too large for one message. Remove one, or send them in separate messages."
	noPicturesLine      = "Not sent. This model cannot take pictures."
)

// writeNotSent refuses a chat message before anything of it is kept or passed
// on. not_sent tells the composer to put back what was typed.
func writeNotSent(w http.ResponseWriter, status int, line string) {
	if err := orihttp.RespondAPIError(w, status, orihttp.NewAPIError(orihttp.ErrCodeValidation, line).
		WithDetails(map[string]any{"not_sent": true})); err != nil {
		logger.Error("Failed to write response", logger.Fields{"error": err})
	}
}

func parseChatRequest(w http.ResponseWriter, r *http.Request, req *chatRequest) bool {
	return orihttp.ParseJSONBodyUpTo(w, r, req, maxChatBodyBytes, func() {
		writeNotSent(w, http.StatusRequestEntityTooLarge, messageTooLargeLine)
	})
}

// fileBytes is an uploaded file's content: base64 for a binary file, the text
// itself for a text one.
func fileBytes(content string) []byte {
	if data, err := base64.StdEncoding.DecodeString(content); err == nil {
		return data
	}
	return []byte(content)
}

// isPictureFile reads the start of the file as well as its name and type,
// because a browser may give a .heic no type at all.
func isPictureFile(f UploadedFile) bool {
	return picture.Looks(f.Name, f.Type, fileBytes(f.Content[:min(len(f.Content), 512)]))
}

func hasPictureFiles(files []UploadedFile) bool {
	for _, f := range files {
		if isPictureFile(f) {
			return true
		}
	}
	return false
}

// pictureRefusalLine is the line for a picture that picture.Prepare refused, or
// "" when the error is no refusal. useJPEG says what to do with the JPEG that a
// HEIC photo must be exported as.
func pictureRefusalLine(name string, err error, useJPEG string) string {
	switch {
	case errors.Is(err, picture.ErrTooLarge):
		return fmt.Sprintf("Not sent. “%s” is too large: a picture can be up to %d MB and %d megapixels.",
			name, picture.MaxFileBytes>>20, picture.MaxPixels/1_000_000)
	case errors.Is(err, picture.ErrHEICUnavailable):
		return fmt.Sprintf("Not sent. “%s” is a HEIC photo, which Ori can only read on a Mac. Export it as JPEG and %s.", name, useJPEG)
	case errors.Is(err, picture.ErrUnreadable):
		return fmt.Sprintf("Not sent. “%s” is not a picture Ori can read.", name)
	case errors.Is(err, picture.ErrUnfinished):
		return fmt.Sprintf("Not sent. Ori could not finish reading “%s”. Try sending it again.", name)
	}
	return ""
}

// preparePictures replaces every attached picture with the copy that may be
// sent, so nothing after it can reach the file itself. It returns the line to
// refuse the message with when one of them cannot be prepared.
func preparePictures(ctx context.Context, files []UploadedFile) ([]UploadedFile, string, error) {
	out := make([]UploadedFile, len(files))
	for i, f := range files {
		out[i] = f
		if !isPictureFile(f) {
			continue
		}
		copied, err := picture.Prepare(ctx, fileBytes(f.Content))
		if err != nil {
			if line := pictureRefusalLine(f.Name, err, "attach that"); line != "" {
				return nil, line, nil
			}
			return nil, "", err
		}
		out[i] = UploadedFile{
			Name:    strings.TrimSuffix(f.Name, filepath.Ext(f.Name)) + ".jpg",
			Type:    picture.MimeType,
			Size:    int64(len(copied)),
			Content: base64.StdEncoding.EncodeToString(copied),
		}
	}
	return out, "", nil
}

// admitPictures decides, before the message leaves any trace, whether its
// pictures can go to the model this turn runs on, and swaps them for their
// copies. It returns false when it has answered the request.
func (h *Handler) admitPictures(w http.ResponseWriter, r *http.Request, req *chatRequest, agentName string, routeCtx normalizedChatRouteContext) bool {
	if !hasPictureFiles(req.Files) {
		return true
	}
	// An agent that cannot be resolved, or has no provider, is refused in its own
	// words further on, also before any model is asked.
	if strings.TrimSpace(agentName) != "" {
		if ag, err := h.resolveEffectiveAgent(agentName, routeCtx); err == nil && !h.modelTakesPictures(r.Context(), agentName, ag) {
			writeNotSent(w, http.StatusUnprocessableEntity, noPicturesLine)
			return false
		}
	}
	files, line, err := preparePictures(r.Context(), req.Files)
	if err != nil { // the person stopped the message
		return false
	}
	if line != "" {
		writeNotSent(w, http.StatusUnprocessableEntity, line)
		return false
	}
	req.Files = files
	return true
}

// agentTakesPictures reports whether a picture can be handed on to an agent.
func (h *Handler) agentTakesPictures(ctx context.Context, agentName string, routeCtx normalizedChatRouteContext) bool {
	ag, err := h.resolveEffectiveAgent(agentName, routeCtx)
	return err == nil && h.modelTakesPictures(ctx, agentName, ag)
}

func (h *Handler) modelTakesPictures(ctx context.Context, agentName string, ag *resolvedChatAgent) bool {
	name, err := resolveChatProviderName(agentName, ag, h.llmFactory)
	if err != nil {
		return true
	}
	var provider llm.Provider
	if h.llmFactory != nil {
		provider, _ = h.llmFactory.GetProvider(name)
	}
	err = llm.CheckModelTakesPictures(ctx, name, provider, ag.Settings.Model)
	if err != nil && !errors.Is(err, llm.ErrPicturesUnsupported) {
		// The provider could not be asked. It asks again before it sends, so a
		// picture is still never dropped.
		logger.Warn("Could not check whether the model takes pictures", logger.Fields{"provider": name, "error": err})
		return true
	}
	return err == nil
}
