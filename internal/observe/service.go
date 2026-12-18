package observe

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/vault"
)

// Only the routing pointer is outside the Vault. The generation is a random
// revocation handle, not a credential. Restoring an older Vault cannot turn a
// disconnected extension back on.
type destination struct{ HQ, ID, Generation string }

type summary struct {
	Key        string
	Generation string
	Paused     bool
	Web        bool
	Python     bool
	Days       map[string]map[string]bool
}

func (s summary) allows(topic string) bool {
	return !s.Paused && (topics[topic] == "web" && s.Web || topics[topic] == "python" && s.Python)
}

// Use local calendar dates, not blocks of 24 hours across DST. Prune before
// any read or write, including the first access after a long lock.
func (s *summary) prune(now time.Time) bool {
	first := now.AddDate(0, 0, -89).Format(time.DateOnly)
	changed := false
	for day := range s.Days {
		if day < first {
			delete(s.Days, day)
			changed = true
		}
	}
	return changed
}

type snapshot struct {
	destination
	summary
	ctx      context.Context
	epoch    uint64
	revision int64
}

type invitation struct {
	key         string
	view        string
	web, python bool
	until       time.Time
}

type Service struct {
	Memory Memory
	review review
	db     *sql.DB
	vault  *vault.Store
	home   func(context.Context) (string, bool)
	now    func() time.Time

	// Serialize consent changes with the final authority check and write.
	// Never hold this lock while waiting for a socket or a user.
	mu         sync.Mutex
	invite     invitation
	generation context.Context
	cancel     context.CancelFunc
	viewKey    string
	changed    chan struct{}
}

func New(db *sql.DB, store *vault.Store, home func(context.Context) (string, bool)) *Service {
	s := &Service{db: db, vault: store, home: home, now: time.Now, viewKey: randomKey(), changed: make(chan struct{})}
	s.generation, s.cancel = context.WithCancel(context.Background())
	store.AddLockObserver(func(string) {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.invalidate()
	})
	return s
}

func (s *Service) invalidate() {
	s.cancel()
	s.generation, s.cancel = context.WithCancel(context.Background())
	s.invite = invitation{}
	s.review = review{}
	s.viewKey = randomKey()
	s.notify()
}

func (s *Service) notify() {
	close(s.changed)
	s.changed = make(chan struct{})
}

func (s *Service) selected(ctx context.Context) (destination, error) {
	var d destination
	err := s.db.QueryRowContext(ctx, `SELECT hq,vault,generation FROM observe_selection WHERE singleton=1`).Scan(&d.HQ, &d.ID, &d.Generation)
	if errors.Is(err, sql.ErrNoRows) {
		return d, nil
	}
	return d, err
}

func (s *Service) route(ctx context.Context, d destination) error {
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO observe_selection(singleton,hq,vault,generation) VALUES(1,?,?,?)`, d.HQ, d.ID, d.Generation)
	return err
}

func (s *Service) read(ctx context.Context, d destination) (*snapshot, error) {
	hq, ok := s.home(ctx)
	if !ok || hq == "" || d.HQ != hq || d.ID == "" {
		return nil, vault.ErrPermissionDenied
	}
	ctx, epoch := s.vault.WorkspaceView(ctx, d.ID)
	data, rev, err := s.vault.Observe(ctx, d.ID, d.HQ, 0, nil)
	if err != nil {
		return nil, err
	}
	v := &snapshot{destination: d, ctx: ctx, epoch: epoch, revision: rev}
	if data != nil {
		if err := json.Unmarshal(data, &v.summary); err != nil {
			return nil, err
		}
	}
	if v.Days == nil {
		v.Days = make(map[string]map[string]bool)
	}
	if v.summary.Generation != d.Generation || d.Generation == "" {
		v.Key = ""
	}
	if v.prune(s.now()) {
		if err := s.write(v); err != nil {
			return nil, err
		}
	}
	return v, nil
}

func (s *Service) write(v *snapshot) error {
	data, err := json.Marshal(v.summary)
	if err != nil {
		return err
	}
	_, rev, err := s.vault.Observe(v.ctx, v.ID, v.HQ, v.revision, data)
	if err == nil {
		v.revision = rev
	}
	return err
}

func (s *Service) consent(v *snapshot) string {
	return mac(s.viewKey, fmt.Sprintf("controls:%q:%q:%d", v.HQ, v.ID, v.epoch))
}

func (s *Service) version(v *snapshot) string {
	return mac(s.viewKey, fmt.Sprintf("%q:%q:%d:%d:%s", v.HQ, v.ID, v.epoch, v.revision, s.now().Format(time.DateOnly)))
}

func (s *Service) open(ctx context.Context, pair bool) grant {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.selected(ctx)
	if err != nil || d.ID == "" || !pair && d.Generation == "" {
		return grant{}
	}
	v, err := s.read(ctx, d)
	if err != nil {
		return grant{}
	}
	key := v.Key
	if pair {
		if s.invite.view != s.version(v) || !s.now().Before(s.invite.until) {
			return grant{}
		}
		key = s.invite.key
	} else if v.Paused || key == "" {
		return grant{}
	}
	categories := "pair"
	if !pair {
		switch {
		case v.Web && v.Python:
			categories = "both"
		case v.Web:
			categories = "web"
		case v.Python:
			categories = "python"
		default:
			return grant{}
		}
	}
	generation := s.generation
	return grant{key: key, categories: categories, valid: generation, finish: func(value string) bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		if generation.Err() != nil {
			return false
		}
		current, err := s.selected(ctx)
		if err != nil || current != d {
			return false
		}
		fresh, err := s.read(ctx, current)
		if err != nil || fresh.epoch != v.epoch {
			return false
		}
		if pair {
			i := s.invite
			if i.key != key || i.view != s.version(fresh) || !s.now().Before(i.until) {
				return false
			}
			fresh.Key = value
			fresh.Web, fresh.Python = i.web, i.python
			d.Generation = randomKey()
			fresh.summary.Generation = d.Generation
			s.invalidate()
			return s.write(fresh) == nil && s.route(ctx, d) == nil
		}
		if fresh.Key != key || !fresh.allows(value) {
			return false
		}
		day := s.now().Format(time.DateOnly)
		if fresh.Days[day][value] {
			return true
		}
		if fresh.Days[day] == nil {
			fresh.Days[day] = make(map[string]bool)
		}
		fresh.Days[day][value] = true
		if s.write(fresh) != nil {
			return false
		}
		s.notify()
		return true
	}}
}
