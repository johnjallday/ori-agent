package localai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// DownloadState is where a download stands.
type DownloadState string

const (
	// Idle: none was asked for since Ori started.
	Idle DownloadState = "idle"
	// Downloading: Ollama is fetching the model.
	Downloading DownloadState = "downloading"
	// Stopped: the person stopped it. Ollama keeps the parts that finished.
	Stopped DownloadState = "stopped"
	// Failed: it ended by itself; Reason says why.
	Failed DownloadState = "failed"
	// Done: the model is in Ollama.
	Done DownloadState = "done"
)

// Why a download failed, for the page to put into words.
const (
	ReasonClosed  = "ollama_closed" // Ollama does not answer, or quit half way
	ReasonNetwork = "network"       // Ollama could not reach its library
	ReasonSpace   = "no_space"      // the disk is full
	ReasonOld     = "ollama_old"    // the model needs a newer Ollama
	ReasonOther   = "other"
)

// Progress is a download as every page sees it.
type Progress struct {
	State DownloadState `json:"state"`
	Model string        `json:"model,omitempty"`
	// Completed and Total are bytes, as Ollama counts them. After a stop the
	// count can start lower: Ollama fetches parts it had not finished again.
	Completed int64  `json:"completed"`
	Total     int64  `json:"total"`
	Reason    string `json:"reason,omitempty"`
}

// Downloader has Ollama download one model at a time. The download belongs to
// Ori's server: a page that closes or reloads changes nothing about it.
type Downloader struct {
	finder *Finder
	client *http.Client

	mu     sync.Mutex
	now    Progress
	run    int // which run may still write into now
	cancel context.CancelFunc
}

// NewDownloader returns a Downloader into the Ollama finder looks at.
func NewDownloader(finder *Finder) *Downloader {
	// No time limit: a model is many gigabytes, and Stop is the way out.
	return &Downloader{finder: finder, client: &http.Client{}, now: Progress{State: Idle}}
}

// Progress says where the download stands.
func (d *Downloader) Progress() Progress {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.now
}

// Start has Ollama download the suggested model, or go on with the one that was
// stopped or failed. While one runs it only answers with that one.
//
// shown is what the page named when the person pressed. It chooses nothing: it
// only has to match, and when it does not, false says that nothing was started.
// suggested must come from Ori's own list, and is empty when there is none.
func (d *Downloader) Start(shown, suggested string) (Progress, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	kept := d.now.State == Stopped || d.now.State == Failed
	switch {
	case shown == "":
		return d.now, false
	case d.now.State == Downloading:
		return d.now, shown == d.now.Model
	case kept && shown == d.now.Model:
		return d.start(d.now.Model), true
	case shown == suggested:
		return d.start(suggested), true
	}
	return d.now, false
}

func (d *Downloader) start(model string) Progress {
	server := d.finder.server(Ollama)
	if server == nil {
		d.now = Progress{State: Failed, Model: model, Reason: ReasonClosed}
		return d.now
	}
	ctx, cancel := context.WithCancel(context.Background())
	d.run++
	run := d.run
	d.cancel = cancel
	next := Progress{State: Downloading, Model: model}
	if d.now.Model == model && d.now.State != Done {
		// What the page showed last, until Ollama counts again.
		next.Completed, next.Total = d.now.Completed, d.now.Total
	}
	d.now = next
	go func() {
		defer cancel()
		d.finish(run, d.pull(ctx, run, server.ServerURL(), model))
	}()
	return d.now
}

// Stop stops the download that runs. Ollama keeps the parts that finished.
func (d *Downloader) Stop() Progress {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.now.State == Downloading {
		d.run++ // what the stopped run still says is not heard
		d.cancel()
		d.now.State = Stopped
	}
	return d.now
}

// errPull is an error Ollama itself reports.
type errPull string

func (e errPull) Error() string { return string(e) }

var errClosed = errors.New("ollama does not answer")

// pull has Ollama fetch the model and reads its progress until it ends.
func (d *Downloader) pull(ctx context.Context, run int, address, model string) error {
	body, err := json.Marshal(map[string]any{"model": model, "stream": true})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, address+"/api/pull", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := d.client.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %w", errClosed, err)
	}
	defer func() { _ = resp.Body.Close() }()

	// A model comes in one part or several, each with its own count.
	type part struct{ completed, total int64 }
	parts := map[string]part{}
	lines := bufio.NewScanner(resp.Body)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		var line struct {
			Status    string `json:"status"`
			Digest    string `json:"digest"`
			Total     int64  `json:"total"`
			Completed int64  `json:"completed"`
			Error     string `json:"error"`
		}
		if json.Unmarshal(lines.Bytes(), &line) != nil {
			continue
		}
		if line.Error != "" {
			return errPull(line.Error)
		}
		if line.Status == "success" {
			return nil
		}
		if line.Digest == "" || line.Total <= 0 {
			continue
		}
		parts[line.Digest] = part{line.Completed, line.Total}
		var sum part
		for _, p := range parts {
			sum.completed += p.completed
			sum.total += p.total
		}
		d.count(run, sum.completed, sum.total)
	}
	if resp.StatusCode != http.StatusOK {
		return errPull(fmt.Sprintf("status %d", resp.StatusCode))
	}
	// It ended without saying so: Ollama quit.
	return fmt.Errorf("%w: %w", errClosed, errors.Join(lines.Err(), errors.New("the answer ended early")))
}

func (d *Downloader) count(run int, completed, total int64) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if run == d.run {
		d.now.Completed, d.now.Total = completed, total
	}
}

// finish records how a run ended, unless it was stopped.
func (d *Downloader) finish(run int, err error) {
	d.mu.Lock()
	model, current := d.now.Model, run == d.run
	d.mu.Unlock()
	if !current {
		return
	}
	if err == nil {
		// Asked before it is called done, so that the list of AIs has the model
		// the moment a page reads it.
		if !slices.Contains(d.finder.LookAt(context.Background(), Ollama).Models, model) {
			err = errors.New("ollama reported success and does not list the model")
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if run != d.run {
		return
	}
	if err != nil {
		d.now.State, d.now.Reason = Failed, reason(err)
		logger.Warn("Model download failed", logger.Fields{"model": model, "reason": d.now.Reason, "error": err.Error()})
		return
	}
	d.now.State, d.now.Completed = Done, d.now.Total
	logger.Info("Model downloaded into Ollama", logger.Fields{"model": model})
}

func reason(err error) string {
	if errors.Is(err, errClosed) {
		return ReasonClosed
	}
	var said errPull
	if !errors.As(err, &said) {
		return ReasonOther
	}
	text := strings.ToLower(string(said))
	has := func(words ...string) bool {
		return slices.ContainsFunc(words, func(word string) bool { return strings.Contains(text, word) })
	}
	switch {
	case has("no space left", "not enough space", "disk full", "insufficient disk"):
		return ReasonSpace
	case has("newer version of ollama"):
		return ReasonOld
	case has("no such host", "dial tcp", "connection re", "network is unreachable", "timeout", "timed out",
		"max retries", "tls handshake", "unexpected eof", "proxyconnect", "no route to host"):
		return ReasonNetwork
	}
	return ReasonOther
}
