package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/homesheet"
)

// A fill request (docs/architecture/home-sheet.md): the Home's Manager or its
// owner asks for a set of app-filled columns for a set of rows, and one bounded
// run of the app assistant carries it out. The states are named so that an A2A
// adapter can map them one to one. Its receipt holds counts, row IDs and
// reasons, never a name, a path or a value.

// Fill states.
const (
	FillSubmitted  = "submitted"
	FillWorking    = "working"
	FillNeedsOwner = "needs_owner"
	FillCompleted  = "completed"
	FillStopped    = "stopped"
	FillCanceled   = "canceled"
)

// Why a fill needs the owner, stopped or was canceled.
const (
	FillNoModel          = "no_model"
	FillNoAssistant      = "no_assistant"
	FillAssistantMissing = "assistant_missing"
	FillPluginUpdate     = "plugin_update"
	FillPackageUpdate    = "package_update"
	FillPluginFailed     = "plugin_failed"
	FillTimeLimit        = "time_limit"
	FillRestarted        = "restarted"
	FillDetailsOff       = "details_off"
	FillNoCall           = "no_call"
	FillModelError       = "model_error"
)

// Who started a fill.
const (
	FillByManager = "manager"
	FillByOwner   = "owner"
)

// Why one row was not filled.
const (
	RowTooLarge   = NotReadTooLarge
	RowUnreadable = NotReadUnreadable
	RowChanged    = "changed"
	RowFailed     = "failed"
)

const (
	fillSchemaVersion   = 1
	maxFillRequests     = 8
	maxFillFailures     = 20
	maxFillRowIDs       = 100
	maxFillRequestKey   = 120
	fillOperationPrefix = "fill:"
)

var fillReasons = map[string][]string{
	FillSubmitted: {""}, FillWorking: {""}, FillCompleted: {""},
	FillNeedsOwner: {FillNoModel, FillNoAssistant, FillAssistantMissing, FillPluginUpdate, FillPackageUpdate},
	FillStopped:    {FillPluginFailed, FillTimeLimit, FillRestarted, FillNoCall, FillModelError},
	FillCanceled:   {FillDetailsOff},
}

var rowReasons = []string{RowTooLarge, RowUnreadable, RowChanged, RowFailed}

var (
	// ErrFillRefused is a request that may not be made: the consent does not
	// cover it, or it names a column the sheet does not have.
	ErrFillRefused = errors.New("the fill was refused")

	errNoFillChange = errNoRunChange
)

type fillRefusal struct{ why string }

func (e fillRefusal) Error() string        { return ErrFillRefused.Error() + ": " + e.why }
func (e fillRefusal) Is(target error) bool { return target == ErrFillRefused }

// FillCounts is what a fill did, counts only.
type FillCounts struct {
	// Filled is every row whose file was read. Empty is how many of those held
	// nothing for any requested column, so no one is told that they were filled.
	Filled     int `json:"filled"`
	Empty      int `json:"empty,omitempty"`
	TooLarge   int `json:"too_large"`
	Unreadable int `json:"unreadable"`
	Changed    int `json:"changed"`
	Failed     int `json:"failed"`
	Left       int `json:"left"`
}

// FillFailure is one row that was not filled, by its ID, and why.
type FillFailure struct {
	Row    string `json:"row"`
	Reason string `json:"reason"`
}

// FillRequest is one request and its receipt.
type FillRequest struct {
	SchemaVersion int           `json:"schema_version"`
	ID            string        `json:"id"`
	RequestKey    string        `json:"request_key"`
	Boot          string        `json:"boot_id"`
	StartedBy     string        `json:"started_by"`
	StarterName   string        `json:"starter_name,omitempty"`
	FillerName    string        `json:"filler_name,omitempty"`
	Model         string        `json:"model,omitempty"`
	Columns       []string      `json:"columns,omitempty"`
	Rows          int           `json:"rows"`
	State         string        `json:"state"`
	Reason        string        `json:"reason,omitempty"`
	Counts        FillCounts    `json:"counts"`
	FailedRows    []FillFailure `json:"failed_rows,omitempty"`
	Tokens        int           `json:"tokens,omitempty"`
	CreatedAt     time.Time     `json:"created_at"`
	StartedAt     *time.Time    `json:"started_at,omitempty"`
	EndedAt       *time.Time    `json:"ended_at,omitempty"`
}

// Ended reports a request that is over.
func (f FillRequest) Ended() bool { return f.State != FillSubmitted && f.State != FillWorking }

func (f FillRequest) valid() bool {
	if f.SchemaVersion != fillSchemaVersion || f.ID == "" || !validText(f.ID, 80) || f.RequestKey == "" ||
		!validText(f.RequestKey, 160) || f.Boot == "" || !validText(f.Boot, 80) ||
		(f.StartedBy != FillByManager && f.StartedBy != FillByOwner) || !validText(f.StarterName, 160) ||
		!validText(f.FillerName, 160) || !validText(f.Model, 160) || len(f.Columns) > homesheet.MaxColumns ||
		f.Rows < 0 || f.Rows > maxEntries || f.Tokens < 0 || len(f.FailedRows) > maxFillFailures || f.CreatedAt.IsZero() ||
		(f.StartedAt != nil && f.StartedAt.Before(f.CreatedAt)) || (f.EndedAt != nil && f.EndedAt.Before(f.CreatedAt)) ||
		f.Ended() != (f.EndedAt != nil) || !slices.Contains(fillReasons[f.State], f.Reason) {
		return false
	}
	for _, id := range f.Columns {
		if !homesheet.ValidID(id) {
			return false
		}
	}
	c := f.Counts
	for _, count := range []int{c.Filled, c.Empty, c.TooLarge, c.Unreadable, c.Changed, c.Failed, c.Left} {
		if count < 0 || count > maxEntries {
			return false
		}
	}
	if c.Empty > c.Filled {
		return false
	}
	for _, failure := range f.FailedRows {
		if failure.Row == "" || !validText(failure.Row, 160) || !slices.Contains(rowReasons, failure.Reason) {
			return false
		}
	}
	return true
}

func fillRequestsValid(requests []FillRequest) bool {
	if len(requests) > maxFillRequests {
		return false
	}
	seen := map[string]bool{}
	for _, request := range requests {
		if seen[request.ID] || !request.valid() {
			return false
		}
		seen[request.ID] = true
	}
	return true
}

// currentFillBoot identifies this process, so a request from another one that
// is still working is known to have been cut off.
var currentFillBoot = newID()

// presented is a request as it is now: one a previous process left working was
// stopped by a restart. Nothing is written (the startup sweep makes it durable).
func (f FillRequest) presented(boot string, at time.Time) FillRequest {
	if !f.Ended() && f.Boot != boot {
		f.close(FillStopped, FillRestarted, at)
		f.Counts.Left = max(f.Rows-f.Counts.done(), 0)
	}
	return f
}

func (c FillCounts) done() int { return c.Filled + c.TooLarge + c.Unreadable + c.Changed + c.Failed }

func (f *FillRequest) close(state, reason string, at time.Time) {
	if at.Before(f.CreatedAt) {
		at = f.CreatedAt
	}
	f.State, f.Reason, f.EndedAt = state, reason, &at
}

// latestFill is the document's newest request.
func latestFill(doc Document) (FillRequest, bool) {
	if len(doc.FillRequests) == 0 {
		return FillRequest{}, false
	}
	latest := doc.FillRequests[0]
	for _, request := range doc.FillRequests[1:] {
		if !request.CreatedAt.Before(latest.CreatedAt) {
			latest = request
		}
	}
	return latest, true
}

func pruneFills(doc *Document) {
	for len(doc.FillRequests) >= maxFillRequests {
		index := slices.IndexFunc(doc.FillRequests, FillRequest.Ended)
		if index < 0 {
			return
		}
		doc.FillRequests = slices.Delete(doc.FillRequests, index, index+1)
	}
}

func fillDigest(startedBy string, columns, rows []string) string {
	columns, rows = slices.Clone(columns), slices.Clone(rows)
	slices.Sort(columns)
	slices.Sort(rows)
	encoded, _ := json.Marshal([]any{startedBy, columns, rows}) // Plain strings only.
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

// claimFill records a new request, or returns the one that already answers it:
// the request this key first created, or the one that is working now. created is
// true only when this call recorded it. digest is over what was asked, so the
// same key for something else is a conflict.
func (s *Store) claimFill(scope Scope, request FillRequest, digest string, grant fillGrant) (FillRequest, bool, error) {
	key := fillOperationPrefix + request.RequestKey
	for attempt := 0; ; attempt++ {
		doc, err := s.Read(scope)
		if err != nil {
			return FillRequest{}, false, err
		}
		// The request working now answers a key that made none. Nothing is written
		// for that, so it does not lose to the fill's own writes of its rows. A
		// Home that cannot be written is refused below, as it was.
		if working, found := workingFill(doc, key, request.Boot); found && s.writable(scope) {
			return working, false, nil
		}
		var answer FillRequest
		// The owner's grant can change during model preflight. Do not record a
		// receipt from that survey on the far side of the change.
		receipt, replay, err := s.mutateWithPolicy(scope, doc.Revision, operation{key: key, action: "fill_claim", digest: digest}, grant.activeIn,
			func(current *Document) (string, error) {
				at := s.now().UTC()
				for i := range current.FillRequests {
					existing := &current.FillRequests[i]
					if existing.Ended() {
						continue
					}
					if existing.Boot == request.Boot {
						answer = *existing
						return "", errNoFillChange
					}
					*existing = existing.presented(request.Boot, at)
				}
				pruneFills(current)
				current.FillRequests = append(current.FillRequests, request)
				answer = request
				return request.ID, nil
			})
		switch {
		case errors.Is(err, errNoFillChange):
			return answer, false, nil
		case errors.Is(err, ErrConflict) && attempt < 2 && !s.operationRecorded(scope, key):
			continue // Another Home write landed first.
		case err != nil:
			return FillRequest{}, false, err
		case !replay:
			return answer, true, nil
		}
		fresh, err := s.Read(scope)
		if err != nil {
			return FillRequest{}, false, err
		}
		for _, existing := range fresh.FillRequests {
			if existing.ID == receipt.ConsequenceID {
				return existing.presented(request.Boot, s.now().UTC()), false, nil
			}
		}
		return FillRequest{}, false, ErrConflict // Its receipt has aged out; never claim an outcome.
	}
}

// workingFill is this process's request that has not ended, for a key that made
// no request of its own.
func workingFill(doc Document, key, boot string) (FillRequest, bool) {
	if slices.ContainsFunc(doc.Operations, func(prior OperationReceipt) bool { return prior.Key == key }) {
		return FillRequest{}, false
	}
	for _, existing := range doc.FillRequests {
		if !existing.Ended() && existing.Boot == boot {
			return existing, true
		}
	}
	return FillRequest{}, false
}

// writeFill changes one request that has not ended.
func (s *Store) writeFill(scope Scope, key, action, id string, change func(*FillRequest)) error {
	digest := proposalRunOpDigest(scope, key)
	for attempt := 0; ; attempt++ {
		doc, err := s.Read(scope)
		if err != nil {
			return err
		}
		_, _, err = s.mutateWithHomePolicy(scope, doc.Revision, operation{key: key, action: action, digest: digest}, nil,
			func(current *Document) (string, error) {
				index := slices.IndexFunc(current.FillRequests, func(request FillRequest) bool { return request.ID == id })
				if index < 0 {
					return "", ErrConflict
				}
				if current.FillRequests[index].Ended() {
					return "", errNoFillChange
				}
				change(&current.FillRequests[index])
				return id, nil
			})
		if errors.Is(err, ErrConflict) && attempt < 2 {
			continue
		}
		if errors.Is(err, errNoFillChange) {
			return nil
		}
		return err
	}
}

// startFill marks a submitted request working.
func (s *Store) startFill(scope Scope, id string) error {
	return s.writeFill(scope, "fill-start:"+id, "fill_start", id, func(request *FillRequest) {
		at := s.now().UTC()
		if at.Before(request.CreatedAt) {
			at = request.CreatedAt
		}
		request.State, request.StartedAt = FillWorking, &at
	})
}

// finishFill closes a request with its outcome.
func (s *Store) finishFill(scope Scope, final FillRequest) (FillRequest, error) {
	var saved FillRequest
	err := s.writeFill(scope, "fill-finish:"+final.ID, "fill_finish", final.ID, func(request *FillRequest) {
		kept := *request
		*request = final
		request.Boot, request.CreatedAt, request.StartedAt, request.RequestKey = kept.Boot, kept.CreatedAt, kept.StartedAt, kept.RequestKey
		request.close(final.State, final.Reason, s.now().UTC())
		saved = *request
	})
	return saved, err
}

// sweepFills durably stops every request another process left working.
func (s *Store) sweepFills(scope Scope, boot string) (int, error) {
	doc, err := s.Read(scope)
	if err != nil {
		return 0, err
	}
	var stale []string
	for _, request := range doc.FillRequests {
		if !request.Ended() && request.Boot != boot {
			stale = append(stale, request.ID)
		}
	}
	closed := 0
	for _, id := range stale {
		err := s.writeFill(scope, "fill-sweep:"+id+":"+boot, "fill_sweep", id, func(request *FillRequest) {
			*request = request.presented(boot, s.now().UTC())
			closed++
		})
		if err != nil {
			return closed, err
		}
	}
	return closed, nil
}

// validFillKey is a caller's own request key.
func validFillKey(key string) bool {
	return key != "" && strings.TrimSpace(key) == key && validText(key, maxFillRequestKey)
}
