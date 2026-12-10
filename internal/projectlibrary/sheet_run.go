package projectlibrary

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The fill run: one bounded run of the Home's recorded app assistant, with one
// tool built for that run and offered to no other agent or run. The assistant
// decides order and retries only; every saved value comes from the plugin's
// operation through the host's check. It is never given a name, a path or a
// value.

const (
	// FillToolName is the run's one tool.
	FillToolName = "fill_rows"

	fillMaxModelCalls = 8
	fillMaxWholeCalls = 2
	fillMaxRowRetries = 2
	fillMaxToolCalls  = fillMaxWholeCalls + maxFillFailures*fillMaxRowRetries
	fillMaxTokens     = 256
	fillModelTimeout  = 60 * time.Second
	fillSaveEvery     = 64
	maxFillSkillBytes = 16 << 10
)

// fillBudget bounds one fill's wall time; a test may lower it.
var fillBudget = 10 * time.Minute

// FillTeam is the Home's project team as a fill needs it: the app plugin, its
// blueprint, and the declared role the recorded assistant holds.
type FillTeam struct {
	PluginID, BlueprintID, Label string
	Skills                       []string
}

// FillHost is what a fill needs from the server. None of it is authority: the
// consent, the fed folder and the reviewed list are checked here.
type FillHost struct {
	// Sheet is the sheet the Home's installed package declares, or nil.
	Sheet func(scope Scope) *homesheet.Declaration
	// Team is the Home's project team from the installed app plugin.
	Team func(scope Scope) (FillTeam, bool)
	// Assistant is the Home's recorded shared assistant, or the reason there is
	// none (FillNoAssistant, FillAssistantMissing).
	Assistant func(homeID string, team FillTeam) (name, reason string)
	// Model binds the assistant's own model.
	Model func(ctx context.Context, homeID, agentName string) (ManagerChat, string, error)
	// Skill is an installed plugin's packaged skill text.
	Skill func(pluginName, skill string) (string, bool)
	// Call calls a plugin's filler.
	Call FillCaller
}

// FillAsk is one request as it is made.
type FillAsk struct {
	StartedBy   string
	StarterName string
	RequestKey  string
	// Columns are the columns asked for; none is every fillable column the
	// consent covers. Rows are library entry IDs; none is all that need it.
	Columns  []string
	Rows     []string
	Progress func(FillProgress)
}

// FillProgress is where a running fill has got to in one fed folder. Row is the
// row's folder name, for the owner's own page.
type FillProgress struct {
	RootID              string
	Row                 string
	Done, Total, Filled int
	Filler              string
}

// FillRunner runs fills, at most one at a time for a Home.
type FillRunner struct {
	roots *Roots
	host  FillHost
	boot  string
	// Ended, when set, is told of every request that ran to an end.
	Ended func(scope Scope, request FillRequest)

	// claiming makes recording a request and running it one step for the others,
	// and so is a fill's end: no request is recorded while one ends.
	claiming sync.Mutex
	mu       sync.Mutex
	running  map[string]*fillJob // by Home
	// unwritten is how a Home's newest request ended when its receipt could not be
	// written. It is written before the next request, and shown until then.
	unwritten map[string]FillRequest
	// ends counts the fills that ended, by Home. A request surveyed before one
	// ended is surveyed again: its rows may be filled now.
	ends map[string]int
}

// errFillOff is why Stop cancels a fill.
var errFillOff = errors.New("the Base's details were switched off")

// errFillEnded says a fill ended between a request's survey and its record.
var errFillEnded = errors.New("a fill ended while the request was being made")

func NewFillRunner(roots *Roots, host FillHost) *FillRunner {
	return &FillRunner{roots: roots, host: host, boot: currentFillBoot, running: map[string]*fillJob{}, unwritten: map[string]FillRequest{},
		ends: map[string]int{}}
}

// Stop cancels the fill running for a Home whose consent was switched off.
// Nothing from the call in flight is kept.
func (r *FillRunner) Stop(homeID string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	job := r.running[homeID]
	r.mu.Unlock()
	if job != nil {
		job.cancel(errFillOff)
	}
}

// fillPlan is a request that may be made: what to fill, with what.
type fillPlan struct {
	sheet   *homesheet.Declaration
	fillers map[string]filler
	columns []string
	groups  []string
	rows    []fillRow
	grant   fillGrant
	// reason is set when the Home cannot fill until the owner acts.
	reason string
	team   FillTeam
	name   string
	chat   ManagerChat
	model  string
	skill  string
}

func (r *FillRunner) ready() bool {
	return r != nil && r.roots != nil && r.roots.library != nil && r.roots.library.workspaces != nil
}

// survey is what could be filled now: the sheet, the fillers and the rows that
// need it. reason is why the Home cannot fill at all.
func (r *FillRunner) survey(scope Scope, columns []string) (fillPlan, Document, error) {
	plan := fillPlan{}
	if !r.ready() {
		return plan, Document{}, ErrUnavailable
	}
	doc, state, err := r.roots.library.readSnapshot(scope)
	if err != nil {
		return plan, Document{}, err
	}
	grant, active := fillGrantOf(state)
	if !active {
		return plan, doc, fillRefusal{"this Base's details are off"}
	}
	plan, err = r.surveyUnder(scope, doc, state, grant, columns)
	return plan, doc, err
}

// surveyUnder is survey under a grant. It reads no folder and starts nothing.
func (r *FillRunner) surveyUnder(scope Scope, doc Document, state *workspace.AssistantProgramState, grant fillGrant, columns []string) (fillPlan, error) {
	plan := fillPlan{grant: grant}
	offered := false
	if plan.sheet, plan.fillers, plan.reason, offered = r.standing(scope); !offered {
		return plan, fillRefusal{"nothing here can be filled in"}
	}
	if plan.sheet == nil {
		return plan, nil
	}
	for _, id := range columns {
		column, declared := plan.sheet.Column(id)
		if !declared {
			return plan, fillRefusal{"the sheet has no such column"}
		}
		if !grant.allows(column.ConsentGroup) {
			return plan, fillRefusal{"the owner's consent does not cover that column"}
		}
		if !slices.Contains(plan.groups, column.ConsentGroup) {
			plan.groups = append(plan.groups, column.ConsentGroup)
		}
	}
	if len(columns) == 0 {
		for _, column := range plan.sheet.Columns {
			if grant.allows(column.ConsentGroup) && !slices.Contains(plan.groups, column.ConsentGroup) {
				plan.groups = append(plan.groups, column.ConsentGroup)
			}
		}
	}
	plan.groups = widenGroups(plan.groups)
	if plan.reason != "" {
		return plan, nil
	}
	inactive := make(map[string]bool, len(state.ProjectLibraryInactiveRoots))
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	plan.rows = rowsToFill(doc, inactive, plan.fillers, plan.sheet, plan.groups)
	plan.settleColumns()
	return plan, nil
}

// settleColumns are the columns the plan's fillers will be asked for. A saved
// value is written a whole group at a time, so every fillable column of a
// touched group is filled with it.
func (p *fillPlan) settleColumns() {
	p.columns = nil
	for _, column := range p.sheet.Columns {
		if slices.Contains(p.groups, column.ConsentGroup) && p.fillable(column.ID) {
			p.columns = append(p.columns, column.ID)
		}
	}
}

func (p fillPlan) fillable(id string) bool {
	for _, with := range p.fillers {
		if slices.Contains(with.columns, id) {
			return true
		}
	}
	return false
}

// Request makes one fill request and, when it is new, starts its run in the
// background. The returned request is the new one, the one its key first
// created, or the one working now. A request with no row to fill is completed
// with no receipt.
func (r *FillRunner) Request(ctx context.Context, scope Scope, ask FillAsk) (FillRequest, error) {
	request, job, err := r.begin(ctx, scope, ask)
	if err == nil && job != nil {
		go job.run(context.WithoutCancel(ctx))
	}
	return request, err
}

// RequestAndWait is Request for a caller that shows the fill as it happens: it
// returns when the request has ended, also when another caller's request was
// already working.
func (r *FillRunner) RequestAndWait(ctx context.Context, scope Scope, ask FillAsk) (FillRequest, error) {
	request, job, err := r.begin(ctx, scope, ask)
	switch {
	case err != nil:
		return request, err
	case job != nil:
		return job.run(ctx), nil
	}
	return r.wait(ctx, scope, request), nil
}

// begin decides a request and records it. job is nil when there is nothing to
// run: it already exists, needs the owner, or has no row.
func (r *FillRunner) begin(ctx context.Context, scope Scope, ask FillAsk) (FillRequest, *fillJob, error) {
	if !validFillKey(ask.RequestKey) || (ask.StartedBy != FillByManager && ask.StartedBy != FillByOwner) ||
		len(ask.Columns) > homesheet.MaxColumns || len(ask.Rows) > maxFillRowIDs || !validText(ask.StarterName, 160) {
		return FillRequest{}, nil, fillRefusal{"the request is not valid"}
	}
	// Each turn is another fill's end, so this ends.
	for {
		request, job, err := r.decide(ctx, scope, ask)
		if !errors.Is(err, errFillEnded) {
			return request, job, err
		}
	}
}

// decide is begin from what is to fill now. It is errFillEnded when a fill of
// the Home ended after the survey: what it filled is not asked for again.
func (r *FillRunner) decide(ctx context.Context, scope Scope, ask FillAsk) (FillRequest, *fillJob, error) {
	ended := r.endsOf(scope.HomeID)
	plan, doc, err := r.survey(scope, ask.Columns)
	if err != nil {
		return FillRequest{}, nil, err
	}
	if len(ask.Rows) > 0 {
		wanted := map[string]bool{}
		for _, id := range ask.Rows {
			if sessionEntry(doc, id) == nil {
				return FillRequest{}, nil, fillRefusal{"a row is not in this Base"}
			}
			wanted[id] = true
		}
		plan.rows = slices.DeleteFunc(plan.rows, func(row fillRow) bool { return !wanted[row.EntryID] })
	}
	digest := fillDigest(ask.StartedBy, ask.Columns, ask.Rows)
	if plan.reason == "" && len(plan.rows) == 0 {
		// A key that already made a request still answers with it.
		if existing, found := fillByKey(doc, ask.RequestKey, digest); found {
			return r.presented(scope, existing), nil, nil
		}
		if latest, found := latestFill(doc); found && !r.presented(scope, latest).Ended() {
			return latest, nil, nil
		}
		return FillRequest{SchemaVersion: fillSchemaVersion, State: FillCompleted, StartedBy: ask.StartedBy}, nil, nil
	}
	if plan.reason == "" {
		plan.reason = r.preflight(ctx, scope, &plan)
	}
	at := r.roots.library.now().UTC()
	if at.Before(plan.grant.grantedAt) {
		at = plan.grant.grantedAt
	}
	request := FillRequest{SchemaVersion: fillSchemaVersion, ID: newID(), RequestKey: ask.RequestKey, Boot: r.boot,
		StartedBy: ask.StartedBy, StarterName: ask.StarterName, FillerName: plan.name, Model: plan.model,
		Columns: plan.columns, Rows: len(plan.rows), State: FillSubmitted, CreatedAt: at}
	if plan.reason != "" {
		request.Counts.Left = request.Rows
		request.close(FillNeedsOwner, plan.reason, at)
	}
	r.claiming.Lock()
	defer r.claiming.Unlock()
	if r.endsOf(scope.HomeID) != ended {
		return FillRequest{}, nil, errFillEnded
	}
	if err := r.writeUnwritten(scope); err != nil {
		return FillRequest{}, nil, err
	}
	saved, created, err := r.roots.library.claimFill(scope, request, digest, plan.grant)
	if err != nil || !created || saved.Ended() {
		return saved, nil, err
	}
	job := &fillJob{runner: r, id: saved.ID, scope: scope, plan: plan, request: saved, progress: ask.Progress,
		status: map[string]string{}, retries: map[string]int{}, done: make(chan struct{})}
	job.owner, job.cancel = context.WithCancelCause(context.Background())
	r.mu.Lock()
	r.running[scope.HomeID] = job
	r.mu.Unlock()
	return saved, job, nil
}

// endsOf is how many of a Home's fills have ended.
func (r *FillRunner) endsOf(homeID string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.ends[homeID]
}

// presented is a request as it is now, with the end it had when that could not be
// written.
func (r *FillRunner) presented(scope Scope, request FillRequest) FillRequest {
	r.mu.Lock()
	ended, found := r.unwritten[scope.HomeID]
	r.mu.Unlock()
	if found && ended.ID == request.ID {
		return ended
	}
	return request.presented(r.boot, r.roots.library.now().UTC())
}

// writeUnwritten closes the Home's last request when that failed at its end. The
// caller holds claiming.
func (r *FillRunner) writeUnwritten(scope Scope) error {
	r.mu.Lock()
	ended, found := r.unwritten[scope.HomeID]
	r.mu.Unlock()
	if !found {
		return nil
	}
	if _, err := r.roots.library.finishFill(scope, ended); err != nil {
		return err
	}
	r.mu.Lock()
	delete(r.unwritten, scope.HomeID)
	r.mu.Unlock()
	return nil
}

// fillByKey is the request a key first made, while its receipt is kept.
func fillByKey(doc Document, key, digest string) (FillRequest, bool) {
	for _, op := range doc.Operations {
		if op.Key != fillOperationPrefix+key || op.Digest != digest {
			continue
		}
		for _, request := range doc.FillRequests {
			if request.ID == op.ConsequenceID {
				return request, true
			}
		}
	}
	return FillRequest{}, false
}

// preflight is why the Home cannot run a fill: its assistant, the plugin's fill
// skill on the assistant's role, or the assistant's model. There is no fallback.
func (r *FillRunner) preflight(ctx context.Context, scope Scope, plan *fillPlan) string {
	team, ok := FillTeam{}, false
	if r.host.Team != nil {
		team, ok = r.host.Team(scope)
	}
	if !ok || r.host.Assistant == nil {
		return FillNoAssistant
	}
	plan.team = team
	// The run is the assistant's own plugin's: no other plugin's filler is used.
	for format, with := range plan.fillers {
		if with.plugin.Name != team.PluginID {
			delete(plan.fillers, format)
		}
	}
	plan.rows = slices.DeleteFunc(plan.rows, func(row fillRow) bool { _, covered := plan.fillers[row.Format]; return !covered })
	plan.settleColumns()
	if len(plan.rows) == 0 {
		return FillPluginUpdate
	}
	name, reason := r.host.Assistant(scope.HomeID, team)
	if reason != "" {
		return reason
	}
	plan.name = name
	for _, with := range plan.fillers {
		plan.skill = with.skill
	}
	text, found := "", false
	if r.host.Skill != nil && slices.Contains(team.Skills, plan.skill) {
		text, found = r.host.Skill(team.PluginID, plan.skill)
	}
	if text = strings.TrimSpace(text); !found || text == "" || len(text) > maxFillSkillBytes {
		return FillPluginUpdate
	}
	plan.skill = text
	if r.host.Model == nil || r.host.Call == nil {
		return FillNoModel
	}
	chat, model, err := r.host.Model(ctx, scope.HomeID, name)
	if err != nil || chat == nil || strings.TrimSpace(model) == "" || !validText(model, 160) {
		return FillNoModel
	}
	plan.chat, plan.model = chat, model
	return ""
}

// fillJob is one run. status holds each row's outcome: "" pending, "filled",
// "empty" (read, with nothing in it to keep), or a row reason.
type fillJob struct {
	runner *FillRunner
	id     string
	// owner ends when the Home's consent is switched off. done is closed when
	// the run has ended, after final is set.
	owner    context.Context
	cancel   context.CancelCauseFunc
	done     chan struct{}
	final    FillRequest
	scope    Scope
	plan     fillPlan
	request  FillRequest
	progress func(FillProgress)

	status      map[string]string
	retries     map[string]int
	called      bool
	wholeCalls  int
	toolCalls   int
	chunk       int
	bytes       int64
	callsOK     int
	callsFailed int
	// stop is set when the run must end: a state and its reason.
	stopState, stopReason string
}

const (
	rowFilled = "filled"
	rowEmpty  = "empty"
)

// run carries the request out and returns it as it ended.
func (j *fillJob) run(parent context.Context) FillRequest {
	r := j.runner
	ctx, done := context.WithTimeout(parent, fillBudget)
	defer done()
	defer context.AfterFunc(j.owner, done)()
	defer j.cancel(nil)
	if err := r.roots.library.startFill(j.scope, j.request.ID); err != nil {
		logger.Warn("Could not start a fill", logger.Fields{"home_id": j.scope.HomeID, "error": err.Error()})
	}
	reason := j.converse(ctx)
	state := FillCompleted
	noCallWorked := j.callsOK == 0 && j.callsFailed > 0
	switch {
	case noCallWorked && (j.stopState == "" || j.stopState == FillStopped):
		state, reason = FillStopped, FillPluginFailed
	case j.stopState != "":
		state, reason = j.stopState, j.stopReason
	case reason != "":
		state = FillStopped
	}
	final := j.request
	final.State, final.Reason, final.Counts, final.FailedRows = state, reason, j.counts(), j.failures()
	// The end is one step for a request being made: it is recorded before this
	// fill ended and answered with it, or surveyed again after.
	r.claiming.Lock()
	saved, err := r.roots.library.finishFill(j.scope, final)
	if err != nil {
		logger.Warn("Could not finish a fill receipt", logger.Fields{"home_id": j.scope.HomeID, "error": err.Error()})
	}
	if saved.ID == "" { // Not written: what happened is still reported to the caller.
		saved = final
		saved.close(state, reason, r.roots.library.now().UTC())
	}
	logger.Info("Fill ended", logger.Fields{"home_id": j.scope.HomeID, "fill_id": saved.ID, "state": saved.State, "reason": saved.Reason,
		"rows": saved.Rows, "filled": saved.Counts.Filled, "empty": saved.Counts.Empty, "tokens": saved.Tokens})
	r.mu.Lock()
	if err != nil {
		r.unwritten[j.scope.HomeID] = saved
	}
	if r.running[j.scope.HomeID] == j {
		delete(r.running, j.scope.HomeID)
	}
	r.ends[j.scope.HomeID]++
	r.mu.Unlock()
	r.claiming.Unlock()
	j.final = saved
	close(j.done)
	if r.Ended != nil {
		r.Ended(j.scope, saved)
	}
	return saved
}

// prompt is the run's two messages. It holds the skill, the column IDs and
// types and the row count: no name, no path and no value, and the same size at
// any number of rows.
func (j *fillJob) prompt() (system, user string) {
	label := strings.TrimSpace(j.plan.team.Label)
	if label == "" {
		label = "the project assistant"
	}
	var columns []string
	for _, id := range j.plan.columns {
		column, _ := j.plan.sheet.Column(id)
		columns = append(columns, id+" ("+strings.ReplaceAll(column.Type, "_", " ")+")")
	}
	return "You are " + label + ", this Base's project assistant. The owner approved reading these details and asked for them to be filled in. " +
			"Your one tool is " + FillToolName + ". Call it with no argument first: the host fills every row and gives you counts and the rows that failed. " +
			"Call it with one row's ID to try that row again. You never see a file, a name or a value, and you write none. Stop when nothing is left to retry.\n\nYour skill:\n" + j.plan.skill,
		fmt.Sprintf("Columns: %s. Rows: %d.", strings.Join(columns, ", "), len(j.plan.rows))
}

func fillToolSpec() llm.Tool {
	return llm.Tool{Name: FillToolName,
		Description: "Fill the requested columns. With no argument, every row that is still pending; with a row ID from failed_rows whose reason is failed, that row by itself, at most twice. Returns counts and at most 20 failed rows, never a name, a path or a value.",
		Parameters: map[string]any{"type": "object", "properties": map[string]any{
			"row": map[string]any{"type": "string", "description": "Optional: one row ID from failed_rows."}}, "additionalProperties": false}}
}

// converse is the bounded model loop. It returns why the run could not do its
// work, or "". A clean fill needs one model call at any number of rows: the host
// ends the run when nothing is left to retry.
func (j *fillJob) converse(ctx context.Context) string {
	system, user := j.prompt()
	messages := []llm.Message{{Role: llm.RoleUser, Content: user}}
	nudged := false
	for step := 0; step < fillMaxModelCalls; step++ {
		callCtx, cancel := context.WithTimeout(ctx, fillModelTimeout)
		response, err := j.plan.chat(callCtx, llm.ChatRequest{Model: j.plan.model, SystemPrompt: system, Messages: messages,
			Tools: []llm.Tool{fillToolSpec()}, Temperature: 0, MaxTokens: fillMaxTokens})
		cancel()
		if err != nil || response == nil {
			j.noteContext(ctx)
			if j.called {
				return "" // What was filled stands; only retries are lost.
			}
			return FillModelError
		}
		used := response.Usage.TotalTokens
		if parts := response.Usage.PromptTokens + response.Usage.CompletionTokens; parts > used {
			used = parts
		}
		j.request.Tokens += max(used, 0)
		messages = append(messages, llm.Message{Role: llm.RoleAssistant, Content: response.Content, ToolCalls: response.ToolCalls})
		if len(response.ToolCalls) == 0 {
			if j.called {
				return ""
			}
			if nudged {
				return FillNoCall
			}
			nudged = true
			messages = append(messages, llm.Message{Role: llm.RoleUser, Content: "Call " + FillToolName + " now."})
			continue
		}
		for _, call := range response.ToolCalls {
			result := j.tool(ctx, call)
			messages = append(messages, llm.Message{Role: llm.RoleTool, ToolCallID: call.ID, Name: call.Name, Content: result})
			if j.stopState != "" {
				return ""
			}
		}
		if j.called && !j.canRetry() {
			return ""
		}
	}
	if !j.called {
		return FillNoCall
	}
	return ""
}

// noteContext records why the run's context ended, when it has.
func (j *fillJob) noteContext(ctx context.Context) {
	switch {
	case errors.Is(context.Cause(j.owner), errFillOff):
		j.halt(FillCanceled, FillDetailsOff)
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		j.halt(FillStopped, FillTimeLimit)
	case ctx.Err() != nil: // Ori is closing.
		j.halt(FillStopped, FillRestarted)
	}
}

func (j *fillJob) halt(state, reason string) {
	if j.stopState == "" {
		j.stopState, j.stopReason = state, reason
	}
}

// tool answers one call of the run's tool. A call the run may not make is
// answered with why and does nothing.
func (j *fillJob) tool(ctx context.Context, call llm.ToolCall) string {
	answer := func(value any) string {
		encoded, err := json.Marshal(value)
		if err != nil {
			return `{"error":"the result could not be given"}`
		}
		return string(encoded)
	}
	refuse := func(why string) string { return answer(map[string]string{"error": why}) }
	if call.Name != FillToolName {
		return refuse("this tool is not available in a fill")
	}
	if j.toolCalls >= fillMaxToolCalls {
		return refuse("no more calls in this fill")
	}
	j.toolCalls++
	var input struct {
		Row string `json:"row"`
	}
	if arguments := strings.TrimSpace(call.Arguments); arguments != "" && arguments != "null" {
		decoder := json.NewDecoder(bytes.NewReader([]byte(arguments)))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&input); err != nil {
			return refuse("give no argument, or one row ID")
		}
		if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
			return refuse("give no argument, or one row ID")
		}
	}
	if input.Row == "" {
		if j.wholeCalls >= fillMaxWholeCalls {
			return refuse("every row was already tried; retry a failed row by its ID")
		}
		j.wholeCalls++
		j.called = true
		j.fill(ctx, j.pending())
	} else {
		row, why := j.retryable(input.Row)
		if why != "" {
			return refuse(why)
		}
		j.retries[row.EntryID]++
		j.called = true
		j.fill(ctx, []fillRow{row})
		// Only what happened to that row: the list was given once, and giving it
		// again with each of up to 40 answers is what a run of retries would cost.
		return answer(struct {
			Row    string `json:"row"`
			Result string `json:"result"`
			FillCounts
			Stopped string `json:"stopped,omitempty"`
		}{row.EntryID, j.status[row.EntryID], j.counts(), j.stopReason})
	}
	return answer(struct {
		FillCounts
		FailedRows []FillFailure `json:"failed_rows"`
		Stopped    string        `json:"stopped,omitempty"`
	}{j.counts(), append([]FillFailure{}, j.failures()...), j.stopReason})
}

func (j *fillJob) pending() []fillRow {
	var rows []fillRow
	for _, row := range j.plan.rows {
		if j.status[row.EntryID] == "" {
			rows = append(rows, row)
		}
	}
	return rows
}

// retryable is the row an ID names, when this run issued it and it may be tried
// again by itself.
func (j *fillJob) retryable(id string) (fillRow, string) {
	for _, row := range j.plan.rows {
		if row.EntryID != id {
			continue
		}
		if j.status[id] != RowFailed {
			return fillRow{}, "that row did not fail"
		}
		if j.retries[id] >= fillMaxRowRetries {
			return fillRow{}, "that row was already tried twice more"
		}
		return row, ""
	}
	return fillRow{}, "that is not a row of this fill"
}

func (j *fillJob) canRetry() bool {
	if j.toolCalls >= fillMaxToolCalls {
		return false
	}
	for _, failure := range j.failures() {
		if failure.Reason == RowFailed && j.retries[failure.Row] < fillMaxRowRetries {
			return true
		}
	}
	return len(j.pending()) > 0 && j.wholeCalls < fillMaxWholeCalls
}

func (j *fillJob) counts() FillCounts {
	counts := FillCounts{}
	for _, row := range j.plan.rows {
		switch j.status[row.EntryID] {
		case rowFilled:
			counts.Filled++
		case rowEmpty:
			counts.Filled++
			counts.Empty++
		case RowTooLarge:
			counts.TooLarge++
		case RowUnreadable:
			counts.Unreadable++
		case RowChanged:
			counts.Changed++
		case RowFailed:
			counts.Failed++
		default:
			counts.Left++
		}
	}
	return counts
}

// failures are at most 20 rows that were not filled: those a retry may help
// first, then the others.
func (j *fillJob) failures() []FillFailure {
	var retry, other []FillFailure
	for _, row := range j.plan.rows {
		switch reason := j.status[row.EntryID]; reason {
		case RowFailed:
			retry = append(retry, FillFailure{Row: row.EntryID, Reason: reason})
		case RowTooLarge, RowUnreadable, RowChanged:
			other = append(other, FillFailure{Row: row.EntryID, Reason: reason})
		}
	}
	all := append(retry, other...)
	return all[:min(len(all), maxFillFailures)]
}

// fill resolves, calls, checks and saves rows, in batches of one fed folder and
// one format. A batch whose call fails does not stop the others. Every row's
// dated file is read first; the rows' other project files follow.
func (j *fillJob) fill(ctx context.Context, all []fillRow) {
	var unsaved []rowRead
	// speaks says a read decides its row's outcome: the dated file's own read
	// does, and so does another file's when the row has no dated file to read.
	speaks := func(read rowRead) bool { return !read.Other || !read.Dated }
	save := func() {
		if len(unsaved) == 0 {
			return
		}
		j.chunk++
		key := "fill-rows:" + j.request.ID + ":" + strconv.Itoa(j.chunk)
		moved, err := j.runner.roots.saveRows(j.scope, key, unsaved, j.plan.grant)
		for _, id := range moved {
			j.status[id] = RowChanged
		}
		if err != nil {
			for _, read := range unsaved {
				if speaks(read) {
					j.status[read.EntryID] = RowFailed
				}
			}
			if !j.consented() {
				j.halt(FillCanceled, FillDetailsOff)
				return // unsaved stays, and is dropped below.
			}
			logger.Warn("Could not save filled rows", logger.Fields{"home_id": j.scope.HomeID, "error": err.Error()})
		}
		unsaved = nil
	}
	// The tool's own start checks the consent and the assistant again.
	if !j.consented() {
		j.halt(FillCanceled, FillDetailsOff)
		return
	}
	if _, reason := j.runner.host.Assistant(j.scope.HomeID, j.plan.team); reason != "" {
		j.halt(FillNeedsOwner, reason)
		return
	}
	rows := make([]fillRow, 0, len(all))
	for _, row := range all {
		if row.Dated {
			rows = append(rows, row)
		}
	}
	for len(rows) > 0 && j.stopState == "" {
		if ctx.Err() != nil {
			j.noteContext(ctx)
			break
		}
		outcomes, rest, called, err := j.batch(ctx, rows)
		attempted := rows[:len(rows)-len(rest)]
		rows = rest
		switch {
		case errors.Is(err, errFillBytes):
			j.halt(FillStopped, FillTimeLimit)
		case errors.Is(err, errFillAuthority):
			// Nothing of the batch is kept. An off consent cancels the fill; a
			// fed folder that went away only loses its rows.
			if !j.consented() {
				j.halt(FillCanceled, FillDetailsOff)
				continue
			}
			for _, row := range attempted {
				j.status[row.EntryID] = RowChanged
			}
			continue
		case err != nil && ctx.Err() != nil:
			j.noteContext(ctx)
			continue
		case err != nil && !j.fillerStands(attempted[0].Format):
			// Turned off, updated or removed since the request: nothing more is
			// asked of it, and its rows are left.
			j.halt(FillStopped, FillPluginFailed)
			continue
		case err != nil:
			j.callsFailed++
			for _, row := range attempted {
				j.status[row.EntryID] = RowFailed
			}
			if errors.Is(err, plugin.ErrSheetFillUnavailable) && j.callsOK == 0 {
				j.halt(FillStopped, FillPluginFailed)
			}
		case called:
			j.callsOK++
		}
		for _, outcome := range outcomes {
			j.status[outcome.row.EntryID] = rowFilled
			switch {
			case outcome.reason != "":
				j.status[outcome.row.EntryID] = outcome.reason
			case outcome.read != nil && outcome.read.empty():
				j.status[outcome.row.EntryID] = rowEmpty
			}
			if outcome.read != nil {
				unsaved = append(unsaved, *outcome.read)
			}
		}
		j.report(attempted)
		if len(unsaved) >= fillSaveEvery {
			save()
		}
	}
	if j.stopState == "" {
		j.fillOthers(ctx, all, func(read rowRead) {
			unsaved = append(unsaved, read)
			if len(unsaved) >= fillSaveEvery {
				save()
			}
		})
	}
	if j.stopState != FillCanceled {
		save()
	}
	// A canceled fill keeps nothing it has not saved.
	for _, read := range unsaved {
		if speaks(read) {
			delete(j.status, read.EntryID)
		}
	}
}

// othersDue says a row's other project files are read now: its dated file was
// read, or recorded as not readable, in this fill, or it has none to read.
func (j *fillJob) othersDue(row fillRow) bool {
	if !row.Others {
		return false
	}
	if !row.Dated {
		return true
	}
	switch j.status[row.EntryID] {
	case rowFilled, rowEmpty, RowTooLarge, RowUnreadable:
		return true
	}
	return false
}

// fillOthers reads the rows' other project files, after every row's dated
// file: the newest saved first, the details columns only, numbers with no
// names. keep takes each read to be saved beside its row's own facts.
// It never changes the outcome of a row whose dated file was read in this fill:
// a file of such a row that fails or changes is left for the next fill. A row
// with only other files to read ends as filled, changed or failed by them, or
// is left when the fill's size limit is reached first.
func (j *fillJob) fillOthers(ctx context.Context, rows []fillRow, keep func(rowRead)) {
	run := otherRun{queued: map[string]int{}, worst: map[string]string{}}
	full := false
	for (run.index < len(rows) || len(run.queue) > 0) && j.stopState == "" && !full {
		if ctx.Err() != nil {
			j.noteContext(ctx)
			break
		}
		outcomes, format, called, err := j.batchOthers(ctx, rows, &run)
		switch {
		case errors.Is(err, errFillBytes):
			// Every row's own file was read within the fill's size limit; the
			// other files it has no room for are left for the next fill.
			full = true
		case errors.Is(err, errFillAuthority):
			// An off consent cancels the fill; a fed folder that went away only
			// loses its files, which batchOthers has dropped.
			if !j.consented() {
				j.halt(FillCanceled, FillDetailsOff)
			}
			continue
		case err != nil && ctx.Err() != nil:
			j.noteContext(ctx)
			continue
		case err != nil && !j.fillerStands(format):
			j.halt(FillStopped, FillPluginFailed)
			continue
		case err != nil:
			j.callsFailed++
			if errors.Is(err, plugin.ErrSheetFillUnavailable) && j.callsOK == 0 {
				j.halt(FillStopped, FillPluginFailed)
			}
		case called:
			j.callsOK++
		}
		for _, outcome := range outcomes {
			run.note(outcome.row, outcome.reason)
			if outcome.read != nil {
				keep(*outcome.read)
			}
		}
	}
	// A row with no dated file to read is spoken for by its other files. One a
	// save has already marked keeps that mark.
	for _, row := range rows {
		id := row.EntryID
		if row.Dated || !run.seen(id) || j.status[id] != "" {
			continue
		}
		switch {
		case run.worst[id] != "":
			j.status[id] = run.worst[id]
		case run.queued[id] == 0:
			j.status[id] = rowFilled
		}
	}
	if !full {
		return
	}
	// The size limit was reached. Rows whose dated file this fill read are
	// counted already, so the pass just ends; a row that had only other files to
	// read and still has some is left, and the fill says the limit stopped it.
	for _, row := range rows {
		if !row.Dated && j.status[row.EntryID] == "" {
			j.halt(FillStopped, FillTimeLimit)
			return
		}
	}
}

// otherRun is where one pass over the rows' other files has got to: the next
// row to list, the listed files not called yet (all of one fed folder and
// format), how many of each row's files are still waiting, and, for a row with
// no dated file to read, the worst that happened to its files.
type otherRun struct {
	index  int
	queue  []fillRow
	queued map[string]int
	worst  map[string]string
}

// see marks a row as reached by this pass; seen says it was.
func (r *otherRun) see(id string) {
	if !r.seen(id) {
		r.queued[id] = 0
	}
}

func (r *otherRun) seen(id string) bool { _, seen := r.queued[id]; return seen }

// note records what happened to one file of a row that has no dated file to
// read: a failure outranks a change.
func (r *otherRun) note(row fillRow, reason string) {
	if row.Dated {
		return
	}
	if reason == RowFailed || (reason == RowChanged && r.worst[row.EntryID] != RowFailed) {
		r.worst[row.EntryID] = reason
	}
}

// take removes the first n files from the queue.
func (r *otherRun) take(n int) {
	for _, file := range r.queue[:n] {
		r.queued[file.EntryID]--
	}
	r.queue = r.queue[n:]
}

// batchOthers reads the next other files of one fed folder and one format under
// its gate: it lists the next rows' folders again until a call is full, then
// makes one call. A file too large for a call is recorded without one. format is
// the format it worked on. err with outcomes: those files were decided before
// the call failed.
func (j *fillJob) batchOthers(ctx context.Context, rows []fillRow, run *otherRun) (outcomes []rowOutcome, format string, called bool, err error) {
	for len(run.queue) == 0 && run.index < len(rows) && !j.othersDue(rows[run.index]) {
		run.index++
	}
	var first fillRow
	switch {
	case len(run.queue) > 0:
		first = run.queue[0]
	case run.index < len(rows):
		first = rows[run.index]
	default:
		return nil, "", false, nil
	}
	with := j.plan.fillers[first.Format]
	columns := j.detailColumnsOf(with)
	// dropGroup leaves every remaining file and row of this fed folder (and, with
	// format, of this format only) unread.
	dropGroup := func(reason string, formatOnly bool) {
		same := func(row fillRow) bool {
			return row.RootID == first.RootID && (!formatOnly || row.Format == first.Format)
		}
		for _, file := range run.queue {
			run.note(file, reason)
		}
		run.take(len(run.queue))
		for run.index < len(rows) && same(rows[run.index]) {
			if row := rows[run.index]; j.othersDue(row) {
				run.see(row.EntryID)
				run.note(row, reason)
			}
			run.index++
		}
	}
	if len(columns) == 0 {
		dropGroup("", true) // This filler gives no number for another file.
		return nil, first.Format, false, nil
	}
	gate := rootAccessGate(j.scope)
	gate.RLock()
	defer gate.RUnlock()
	root, _, rootErr := j.runner.roots.verifyConnectedRootStateNoGate(j.scope, first.RootID)
	if rootErr != nil || !j.runner.roots.fillAuthorityNoGate(j.scope, root, j.plan.grant) {
		dropGroup(RowChanged, false)
		return nil, first.Format, false, errFillAuthority
	}
	for len(run.queue) < with.batch && run.index < len(rows) {
		row := rows[run.index]
		if row.RootID != first.RootID || row.Format != first.Format {
			break
		}
		run.index++
		if !j.othersDue(row) {
			continue
		}
		run.see(row.EntryID)
		if !row.Dated {
			delete(j.status, row.EntryID) // Tried again: its files speak for it afresh.
		}
		others, ok := otherFilesNoGate(ctx, root, row)
		if !ok {
			if ctx.Err() != nil {
				return nil, first.Format, false, ctx.Err()
			}
			run.note(row, RowChanged)
			continue
		}
		run.queue = append(run.queue, others...)
		run.queued[row.EntryID] += len(others)
	}
	var ready []fillRow
	var size int64
	taken := 0
	for ; taken < len(run.queue) && len(ready) < with.batch; taken++ {
		file := run.queue[taken]
		if file.File.Size > maxFillFileBytes {
			outcomes = append(outcomes, rowOutcome{row: file, reason: RowTooLarge, read: &rowRead{fillRow: file, NotRead: RowTooLarge}})
			continue
		}
		if len(ready) > 0 && size+file.File.Size > maxFillCallBytes {
			break
		}
		if j.bytes+size+file.File.Size > maxFillBytes {
			if len(ready) == 0 {
				run.take(taken)
				return outcomes, first.Format, false, errFillBytes
			}
			break
		}
		size += file.File.Size
		ready = append(ready, file)
	}
	run.take(taken)
	if len(ready) == 0 {
		return outcomes, first.Format, false, nil
	}
	j.bytes += size
	filled, callErr := fillBatch(ctx, root, ready, with, j.plan.sheet, columns, j.plan.grant, j.runner.host.Call)
	if callErr != nil {
		for _, file := range ready {
			run.note(file, RowFailed)
		}
		return outcomes, first.Format, true, callErr
	}
	if !j.runner.roots.fillAuthorityNoGate(j.scope, root, j.plan.grant) {
		for _, file := range ready {
			run.note(file, RowChanged)
		}
		return nil, first.Format, true, errFillAuthority
	}
	return append(outcomes, filled...), first.Format, true, nil
}

// detailColumnsOf are the requested details columns this filler fills: what is
// asked of a row's other files, whose names are never read.
func (j *fillJob) detailColumnsOf(with filler) []string {
	var columns []string
	for _, id := range j.columnsOf(with) {
		if column, declared := j.plan.sheet.Column(id); declared && column.ConsentGroup == homesheet.GroupDetails {
			columns = append(columns, id)
		}
	}
	return columns
}

func (j *fillJob) report(attempted []fillRow) {
	if j.progress == nil || len(attempted) == 0 {
		return
	}
	last := attempted[len(attempted)-1]
	progress := FillProgress{RootID: last.RootID, Row: fillRowName(last), Filler: j.plan.name}
	for _, row := range j.plan.rows {
		if row.RootID != last.RootID {
			continue
		}
		progress.Total++
		switch j.status[row.EntryID] {
		case "":
		case rowFilled, rowEmpty:
			progress.Filled++
			fallthrough
		default:
			progress.Done++
		}
	}
	j.progress(progress)
}

func (j *fillJob) consented() bool {
	home, err := j.runner.roots.library.workspaces.Get(j.scope.HomeID)
	if err != nil || home == nil {
		return false
	}
	return j.plan.grant.activeIn(home.GetAssistantProgramState())
}

// fillerStands says the plugin that fills a format is still the one this run
// started with. A plugin operation that is under way is waited for, so no gate may
// be held.
func (j *fillJob) fillerStands(format string) bool {
	with := j.plan.fillers[format].plugin
	if j.runner.roots.library.installed == nil {
		return false
	}
	list, err := j.runner.roots.library.installed.List()
	if err != nil {
		return false
	}
	return slices.ContainsFunc(list, func(installed plugin.InstalledPlugin) bool {
		return installed.Name == with.Name && installed.Generation == with.Generation && plugin.DeclaresSheetFill(installed)
	})
}

// batch fills the next rows of one fed folder and one format under its gate,
// with the root and the consent checked before and after. rest are the rows it
// did not take. A row too large for a call is recorded without one. err with
// outcomes: those rows were decided before the call failed.
func (j *fillJob) batch(ctx context.Context, rows []fillRow) (outcomes []rowOutcome, rest []fillRow, called bool, err error) {
	first := rows[0]
	with := j.plan.fillers[first.Format]
	gate := rootAccessGate(j.scope)
	gate.RLock()
	defer gate.RUnlock()
	root, _, rootErr := j.runner.roots.verifyConnectedRootStateNoGate(j.scope, first.RootID)
	if rootErr != nil || !j.runner.roots.fillAuthorityNoGate(j.scope, root, j.plan.grant) {
		taken := 0
		for taken < len(rows) && rows[taken].RootID == first.RootID {
			taken++
		}
		return nil, rows[taken:], false, errFillAuthority
	}
	var ready []fillRow
	var size int64
	index := 0
	for ; index < len(rows) && len(ready) < with.batch; index++ {
		row := rows[index]
		if row.RootID != first.RootID || row.Format != first.Format {
			break
		}
		if !resolveRowNoGate(ctx, root, &row) {
			if ctx.Err() != nil {
				return nil, rows, false, ctx.Err()
			}
			outcomes = append(outcomes, rowOutcome{row: row, reason: RowChanged})
			continue
		}
		if row.File.Size > maxFillFileBytes {
			outcomes = append(outcomes, rowOutcome{row: row, reason: RowTooLarge, read: &rowRead{fillRow: row, NotRead: RowTooLarge}})
			continue
		}
		if len(ready) > 0 && size+row.File.Size > maxFillCallBytes {
			break
		}
		if j.bytes+size+row.File.Size > maxFillBytes {
			if len(ready) == 0 {
				return outcomes, rows[index:], false, errFillBytes
			}
			break
		}
		size += row.File.Size
		ready = append(ready, row)
	}
	rest = rows[index:]
	if len(ready) == 0 {
		return outcomes, rest, false, nil
	}
	j.bytes += size
	filled, callErr := fillBatch(ctx, root, ready, with, j.plan.sheet, j.columnsOf(with), j.plan.grant, j.runner.host.Call)
	if callErr != nil {
		return outcomes, rest, true, callErr
	}
	if !j.runner.roots.fillAuthorityNoGate(j.scope, root, j.plan.grant) {
		return nil, rest, true, errFillAuthority
	}
	return append(outcomes, filled...), rest, true, nil
}

// columnsOf are the requested columns this filler fills.
func (j *fillJob) columnsOf(with filler) []string {
	var columns []string
	for _, id := range j.plan.columns {
		if slices.Contains(with.columns, id) {
			columns = append(columns, id)
		}
	}
	return columns
}

// Sweep durably stops every request a previous process left working, on every
// Home with a library. It runs once at startup and never starts a run.
func (r *FillRunner) Sweep() int {
	if !r.ready() {
		return 0
	}
	ids, err := r.roots.library.workspaces.List()
	if err != nil {
		return 0
	}
	closed := 0
	for _, id := range ids {
		home, getErr := r.roots.library.workspaces.Get(id)
		if getErr != nil || home == nil {
			continue
		}
		scope, ok := HomeScope(home)
		if !ok {
			continue
		}
		n, sweepErr := r.roots.library.sweepFills(scope, r.boot)
		if sweepErr != nil {
			logger.Warn("A fill sweep skipped a Home", logger.Fields{"home_id": id, "error": sweepErr.Error()})
		}
		closed += n
	}
	return closed
}

// HomeScope is the scope of a Home that has a library.
func HomeScope(home *workspace.Workspace) (Scope, bool) {
	state := home.GetAssistantProgramState()
	if state == nil || len(state.ProjectLibrary) == 0 {
		return Scope{}, false
	}
	key := state.Key.Normalize()
	scope := Scope{OwnerUserID: home.OwnerUserID, HomeID: home.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}
	return scope, scope.valid()
}
