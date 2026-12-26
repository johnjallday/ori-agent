package sessionhttp

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	// everydayTicked is how many found places a scan recommends at most.
	everydayTicked = 5
	// everydayFound is how many places that can be added it lists. With the three
	// folders, a request that ticks every row still fits the handler's body
	// limit. Refused and connected places come on top: neither can be ticked.
	everydayFound = 30

	everydayLookAgain = "Look again to check this folder."
)

var everydayFoundKey = regexp.MustCompile(`^found-[0-9a-f]{24}$`)

// everydayPlace is a folder a scan found, as the server holds it. Everything a
// request may confirm comes from here, never from the request.
type everydayPlace struct {
	key, path, identity               string
	songs                             int
	holds, note                       string
	looseFiles, screenshots, projects int
	// likely says the place may be recommended; ticked, that it is.
	refused, likely, ticked bool
	// The assistant's suggestion, in its words. It is never ticked.
	suggested            bool
	label, why, interest string
}

// everydayScan is one scan's result. Token tells this result's ticks from an
// earlier one's: a folder's key and review are the same on every scan.
type everydayScan struct {
	Token string `json:"token"`
	// End is "", "stopped" or "limit".
	End     string                       `json:"end,omitempty"`
	Nothing int                          `json:"nothing"`
	LeftOut []string                     `json:"left_out,omitempty"`
	Apps    []string                     `json:"apps,omitempty"`
	Hints   []folderdigest.WorkspaceHint `json:"hints,omitempty"`
	// More counts found places that did not fit the list.
	More int `json:"more,omitempty"`
	// Suggestions is what came of the assistant's turn, "" when there was none.
	Suggestions string `json:"suggestions,omitempty"`

	music  []everydayPlace
	places []everydayPlace
	// everyday is what the scan saw of the three, by key.
	everyday map[string]everydayPlace
	// quiet are the places that were read and recognized as nothing. One is
	// listed only when Quick setup already made a workspace of it, as it does
	// for a suggestion.
	quiet []everydayPlace
}

type everydayRun struct {
	cancel   context.CancelFunc
	replaced bool
}

// everydayScans holds the running scan and the last result of each HQ. Its lock
// is never held across a scan or a folder check, so Stop, a hire and a setup get
// through while one runs.
type everydayScans struct {
	mu      sync.Mutex
	closed  bool
	running map[string]*everydayRun
	held    map[string]everydayScan
}

func everydayScanKey(owner, hq string) string { return owner + "\x00" + hq }

// begin starts a scan, ends the one it replaces and drops the earlier result, so
// a tick from an old list confirms nothing.
func (s *everydayScans) begin(key string, cancel context.CancelFunc) *everydayRun {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	if s.running == nil {
		s.running, s.held = make(map[string]*everydayRun), make(map[string]everydayScan)
	}
	if old := s.running[key]; old != nil {
		old.replaced = true
		old.cancel()
	}
	run := &everydayRun{cancel: cancel}
	s.running[key] = run
	delete(s.held, key)
	return run
}

// finish ends a run. A replaced one leaves nothing behind.
func (s *everydayScans) finish(key string, run *everydayRun, result *everydayScan) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if run.replaced || s.running[key] != run {
		return false
	}
	delete(s.running, key)
	if result != nil {
		s.held[key] = *result
	}
	return true
}

func (s *everydayScans) stop(key string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if run := s.running[key]; run != nil {
		run.cancel()
	}
}

func (s *everydayScans) result(key, token string) (everydayScan, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	held, ok := s.held[key]
	return held, ok && token != "" && held.Token == token
}

// StopFolderScans ends every Quick setup scan and refuses new ones, so nothing
// walks the home folder while the server stops. The team's line of looks begins
// no other place either.
func (h *Handler) StopFolderScans() {
	if h == nil {
		return
	}
	h.looks.close()
	s := &h.everydayScans
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	for _, run := range s.running {
		run.replaced = true
		run.cancel()
	}
}

type everydayScanLine struct {
	// Started comes first: from here on a stop reaches the scan.
	Started  bool              `json:"started,omitempty"`
	Progress *everydayProgress `json:"progress,omitempty"`
	// Reading is the model that is reading the folder names now.
	Reading string `json:"reading,omitempty"`
	// Ask says the server cannot tell that the assistant's model is the one the
	// question named: it is another, or Ori was restarted since. Nothing was
	// sent, and the question comes back.
	Ask     bool             `json:"ask,omitempty"`
	Failed  bool             `json:"failed,omitempty"`
	Folders []everydayFolder `json:"folders,omitempty"`
	Agents  []everydayAgent  `json:"agents,omitempty"`
	Models  any              `json:"models,omitempty"`
	Scan    *everydayScan    `json:"scan,omitempty"`
}

type everydayProgress struct {
	Folder  string `json:"folder"`
	Done    int    `json:"done"`
	Total   int    `json:"total"`
	Waiting bool   `json:"waiting,omitempty"`
}

// scanEveryday looks across the home folder while the request is open, and
// answers one JSON line at a time: progress, then the list. With the review of
// the model the question named, that model reads the folder names in between.
// The page going away ends it. It takes everydayMu only to read the result's
// owners at the end.
func (h *Handler) scanEveryday(w http.ResponseWriter, r *http.Request, owner, hq, reader string) {
	home, err := h.folderManager.EverydayHome()
	if err != nil {
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, "Couldn’t find your home folder.")
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	key := everydayScanKey(owner, hq)
	run := h.everydayScans.begin(key, cancel)
	if run == nil {
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, "Ori is stopping.")
		return
	}
	defer h.everydayScans.finish(key, run, nil)

	w.Header().Set("Content-Type", "application/x-ndjson")
	lines, flush := json.NewEncoder(w), http.NewResponseController(w).Flush
	send := func(line everydayScanLine) {
		_ = lines.Encode(line)
		_ = flush()
	}
	send(everydayScanLine{Started: true})
	if reader != "" {
		// A stop ends this lookup too. The scan then answers it, with nothing.
		if _, ok := h.reviewedReader(ctx, owner, hq, reader); !ok && ctx.Err() == nil {
			send(everydayScanLine{Ask: true})
			return
		}
	}
	var roots []folderdigest.SurveyRoot
	for _, root := range everydayKeys {
		if path, err := h.folderManager.EverydayRoot(root); err == nil && filepath.IsAbs(path) {
			roots = append(roots, folderdigest.SurveyRoot{Key: root, Path: path})
		}
	}
	var sent time.Time
	var waiting bool
	look := h.surveyHome
	if look == nil {
		look = folderdigest.SurveyHome
	}
	survey, err := look(ctx, home, folderdigest.SurveyOptions{
		Roots: roots,
		Skip:  h.everydayOwnFolders(),
		Progress: func(p folderdigest.SurveyProgress) {
			if p.Waiting == waiting && time.Since(sent) < 150*time.Millisecond {
				return
			}
			sent, waiting = time.Now(), p.Waiting
			send(everydayScanLine{Progress: &everydayProgress{Folder: p.Folder, Done: p.Done, Total: p.Total, Waiting: p.Waiting}})
		},
	})
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		send(everydayScanLine{Failed: true})
		return
	}
	var suggested []everydayPlace
	var suggestions string
	if reader != "" {
		suggested, suggestions = h.askAboutNames(ctx, owner, hq, reader, survey, func(model string) {
			send(everydayScanLine{Reading: model})
		})
		if r.Context().Err() != nil {
			return
		}
		if suggestions == suggestionsAskAgain {
			send(everydayScanLine{Ask: true})
			return
		}
	}
	h.everydayMu.Lock()
	defer h.everydayMu.Unlock()
	if h.folderManager.EverydayHQ(r.Context(), owner) != hq {
		send(everydayScanLine{Failed: true})
		return
	}
	scan := newEverydayScan(survey)
	scan.suggest(suggested, suggestions, h.recommend(&scan, owner, hq))
	rows := h.everydayRows(owner, hq, &scan)
	for i := range rows {
		rows[i].offer(owner, hq)
	}
	if !h.everydayScans.finish(key, run, &scan) {
		send(everydayScanLine{Failed: true})
		return
	}
	agents := h.offerTeam(r.Context(), owner, hq, rows)
	send(everydayScanLine{Folders: rows, Agents: agents, Models: h.folderManager.EverydayModels(r.Context()), Scan: &scan})
}

// everydayOwnFolders is where the host keeps its own data and workspaces: the
// active places and the default ones. The scan passes them over wherever they
// are. When a sandbox keeps the data in the home folder itself, that one folder
// cannot be passed over, and what Ori keeps beside it is counted like any other.
func (h *Handler) everydayOwnFolders() []string {
	guards := h.everydayGuards()
	own := append([]string{guards.DataDir, guards.WorkspaceRoot, config.DefaultWorkspaceRoot(), h.createWorkspaceLocation("")}, guards.ExtraForbidden...)
	return slices.DeleteFunc(own, func(path string) bool { return path == "" })
}

func (h *Handler) everydayGuards() folderpath.RootGuards {
	guards := folderpath.DefaultRootGuards()
	guards.WorkspaceRoot = h.workspaceStore.BasePath()
	if h.workspaceRootResolver != nil {
		guards.ExtraForbidden = []string{h.workspaceRootResolver()}
	}
	return guards
}

func newEverydayScan(survey folderdigest.Survey) everydayScan {
	scan := everydayScan{
		Token: rand.Text(), End: string(survey.End), Nothing: survey.Nothing,
		music: musicPlaces(survey), Hints: survey.WorkspaceHints(), LeftOut: everydayLeftOut(survey), everyday: map[string]everydayPlace{},
	}
	for _, app := range survey.Apps {
		scan.Apps = append(scan.Apps, app.Name)
	}
	// Places in the home folder come before those inside an everyday folder,
	// and Downloads' own last: what lies there arrived, it was not put there.
	var groups [3][]folderdigest.SurveyPlace
	var refused []folderdigest.SurveyPlace
	for _, place := range survey.Places {
		switch {
		case place.Key != "":
			scan.everyday[place.Key] = newEverydayPlace(place)
		case place.State == folderdigest.SurveyRefused:
			refused = append(refused, place)
		case len(place.Holds) == 0:
			if place.State == folderdigest.SurveyRead || place.State == folderdigest.SurveyPartial {
				scan.quiet = append(scan.quiet, newEverydayPlace(place))
			}
		case place.In == "":
			groups[0] = append(groups[0], place)
		case place.In != "downloads":
			groups[1] = append(groups[1], place)
		default:
			groups[2] = append(groups[2], place)
		}
	}
	for i, group := range groups {
		for _, place := range folderdigest.RankPlaces(group) {
			found := newEverydayPlace(place)
			found.likely = i < 2
			scan.places = append(scan.places, found)
		}
	}
	for _, place := range refused {
		scan.places = append(scan.places, newEverydayPlace(place))
	}
	return scan
}

// recommend ticks the first places that can be added, and cuts the list once
// enough of those are on it. A refused or connected place takes neither a tick
// nor a row from them, and is never cut. It returns the room the list has left.
func (h *Handler) recommend(scan *everydayScan, owner, hq string) int {
	connected, guards := h.anchoredFolders(), h.everydayGuards()
	var kept []everydayPlace
	var free, ticked int
	for _, place := range scan.places {
		if _, taken := connected[place.identity]; !place.refused && !taken {
			if free == everydayFound {
				scan.More++
				continue
			}
			if row := h.foundFolder(place, guards, owner, hq, ""); row.Problem == "" && row.WorkspaceID == "" {
				free++
				if place.likely && ticked < everydayTicked {
					place.ticked = true
					ticked++
				}
			}
		}
		kept = append(kept, place)
	}
	for _, place := range scan.quiet {
		if connected[place.identity] && h.foundFolder(place, guards, owner, hq, "").WorkspaceID != "" {
			kept = append(kept, place)
		}
	}
	scan.places, scan.quiet = kept, nil
	return everydayFound - free
}

// anchoredFolders are the work folders of every workspace, by identity, with
// whether Quick setup made it. It only orders the list; foundFolder decides
// whose a folder is.
func (h *Handler) anchoredFolders() map[string]bool {
	found := map[string]bool{}
	ids, _ := h.workspaceStore.List()
	for _, id := range ids {
		ws, err := h.workspaceStore.Get(id)
		if err != nil || ws == nil || !ws.IsAnchored() {
			continue
		}
		if ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID()); err == nil && ref != nil {
			if identity := directoryid.At(ref.Path); identity != "" {
				_, found[identity] = ws.SharedData[everydayRootKey]
			}
		}
	}
	return found
}

func newEverydayPlace(place folderdigest.SurveyPlace) everydayPlace {
	found := everydayPlace{
		path: place.Path, identity: place.Identity,
		holds: folderdigest.SurveyWords(place.Holds), refused: place.State == folderdigest.SurveyRefused,
	}
	if place.Key != "" && place.State == folderdigest.SurveyRead && !place.Unlisted {
		found.looseFiles, found.screenshots, found.projects = place.LooseFiles, place.Screenshots, place.Projects()
	}
	found.key = everydayPlaceKey(found.path, found.identity)
	switch place.State {
	case folderdigest.SurveyPartial:
		if found.holds != "" {
			found.holds += " so far"
		}
		found.note = "Not looked at to the end."
	case folderdigest.SurveyUnanswered:
		found.note = "This folder didn’t open in time. If macOS is asking about it, answer and look again."
	case folderdigest.SurveyInCloud:
		found.note = "Only in the cloud, so Ori didn’t look inside."
	case folderdigest.SurveyRead:
		if place.Empty {
			found.note = "Nothing in it yet."
		}
	}
	return found
}

// everydayLeftOut names what was not looked at, in a person's words and never
// as paths.
func everydayLeftOut(survey folderdigest.Survey) []string {
	var out []string
	left := survey.LeftOut
	for _, part := range []struct {
		left bool
		name string
	}{
		{left.Library, "Library"},
		{left.Hidden, "hidden folders"},
		{left.Cloud, "what is only in the cloud"},
		{left.Links, "links to other places"},
		{left.Drives, "other drives"},
		{left.Deeper, fmt.Sprintf("anything more than %d folders deep", folderdigest.SurveyLevels)},
	} {
		if part.left {
			out = append(out, part.name)
		}
	}
	count := func(n int, rest string) {
		if n == 1 {
			out = append(out, "1 folder "+rest)
		} else if n > 1 {
			out = append(out, fmt.Sprintf("%d folders %s", n, rest))
		}
	}
	system := "this computer"
	if runtime.GOOS == "darwin" {
		system = "macOS"
	}
	count(left.Refused, system+" refused")
	switch survey.End {
	case folderdigest.SurveyStopped:
		count(left.Unfinished, "left when you stopped")
	case folderdigest.SurveyTimedOut:
		count(left.Unfinished, "left when time ran out")
	default:
		count(left.Unfinished, "too large or too slow to finish")
	}
	return out
}

// everydayRows are the three folders, then what a scan found, then the places
// Quick setup added that this scan does not list. The last need no scan: their
// roles and first looks are read from the saved workspaces.
func (h *Handler) everydayRows(owner, hq string, scan *everydayScan) []everydayFolder {
	rows := h.everydayFolders(owner, hq, "")
	guards := h.everydayGuards()
	if scan != nil {
		for i := range rows {
			if seen, ok := scan.everyday[rows[i].Key]; ok && seen.path == rows[i].Path && seen.identity == rows[i].identity {
				rows[i].seen(seen)
			}
		}
		for _, place := range scan.places {
			row := h.foundFolder(place, guards, owner, hq, "")
			row.seen(place)
			rows = append(rows, row)
		}
	}
	for _, place := range h.addedPlaces(owner, hq) {
		if slices.ContainsFunc(rows, func(row everydayFolder) bool { return row.Key == place.key }) {
			continue
		}
		if row := h.foundFolder(place, guards, owner, hq, ""); row.HireReview != "" || row.Manager != "" {
			rows = append(rows, row)
		}
	}
	return rows
}

// seen adds what the scan saw. A folder that could not be listed says so.
func (row *everydayFolder) seen(place everydayPlace) {
	row.Holds, row.Note, row.Ticked = place.holds, place.note, place.ticked
	row.Interest = place.interest
	row.LooseFiles, row.Screenshots, row.Projects = place.looseFiles, place.screenshots, place.projects
	row.Suggested, row.Label, row.Why = place.suggested, place.label, place.why
	if place.refused && row.WorkspaceID == "" {
		row.Problem = folderpath.PermissionGuidance(filepath.Base(place.path))
	}
}

// foundFolder checks a found place now, against what the scan saw: still that
// directory, still allowed, and who has it. The ordinary chooser's rules hold.
func (h *Handler) foundFolder(place everydayPlace, guards folderpath.RootGuards, owner, hq, ignoreID string) everydayFolder {
	row := place.row()
	row.identity = directoryid.At(place.path)
	checked, err := folderpath.Check(place.path, guards)
	switch {
	case row.identity == "" || row.identity != place.identity:
		row.Problem = "This folder moved or changed. " + everydayLookAgain
		return row
	case err != nil || checked.Path != place.path:
		row.Problem = "This location isn’t safe to connect."
		return row
	}
	row.Problem = h.checkEverydayOwner(&row, owner, hq, ignoreID)
	if row.Problem != "" {
		if id := h.connectedFolder(place, owner, ignoreID); id != "" {
			row.Problem, row.WorkspaceID = "", id
		}
	}
	return row
}

// connectedFolder is the person's own live workspace that already has a folder,
// though not as Quick setup would staff it: a Base's song, or one Quick setup
// added that has since moved into a group. It is reported as that workspace, and
// never given a second one. One made for another folder at this path is not it.
func (h *Handler) connectedFolder(place everydayPlace, owner, ignoreID string) string {
	primary, ok := h.anchorStore().(projectconnection.FolderOwnerStore)
	if !ok {
		return ""
	}
	var found string
	for _, store := range []projectconnection.FolderOwnerStore{primary, h.workspaceStore} {
		id, err := projectconnection.UniqueFolderOwner(store, place.path, ignoreID)
		if err != nil || id == "" || (found != "" && id != found) {
			return ""
		}
		ws, err := store.Get(id)
		if err != nil || ws == nil || LinkedLookOwner(ws) != owner || (ws.Status != "" && ws.Status != workspace.StatusActive) {
			return ""
		}
		if proof, quick := ws.SharedData[everydayRootKey]; quick && proof != place.identity {
			return ""
		}
		found = id
	}
	return found
}

// everydayRow resolves one row again, whichever kind it is.
func (h *Handler) everydayRow(row everydayFolder, owner, hq, ignoreID string) (everydayFolder, bool) {
	if row.found {
		place := everydayPlace{key: row.Key, path: row.Path, identity: row.identity}
		return h.foundFolder(place, h.everydayGuards(), owner, hq, ignoreID), true
	}
	for _, fresh := range h.everydayFolders(owner, hq, ignoreID) {
		if fresh.Key == row.Key {
			return fresh, true
		}
	}
	return everydayFolder{}, false
}

// surveyFunc is folderdigest.SurveyHome, or a test's stand-in.
type surveyFunc func(context.Context, string, folderdigest.SurveyOptions) (folderdigest.Survey, error)
