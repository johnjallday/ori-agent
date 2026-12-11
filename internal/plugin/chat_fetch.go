package plugin

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
)

const (
	chatFetchLimit = 48 << 20
	chatTreeLimit  = 64 << 20
	chatFileLimit  = 8192
)

// A short-lived loopback bridge keeps Git's smart-HTTP implementation and
// lets Ori bound the transfer before checkout. Only two Git requests can be
// made, both to the exact HTTPS endpoint from the person's message. No proxy,
// redirects, user headers, credential helpers, remote helpers, or dumb HTTP.
func withChatGitRemote(ctx context.Context, address string, use func(context.Context, string) error) error {
	if CanonicalChatLink(address) == "" {
		return errors.New("paste a plain HTTPS repository address")
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer func() { _ = ln.Close() }()
	token := "/" + uuid.NewString()
	remote := strings.TrimSuffix(address, "/")
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DisableCompression = true
	defer transport.CloseIdleConnections()
	// Honor Git's CA bundle for self-hosted HTTPS servers (and disposable
	// fixture CAs) without honoring any setting that disables verification.
	if ca := os.Getenv("GIT_SSL_CAINFO"); ca != "" {
		pem, err := os.ReadFile(ca) // #nosec G304 G703 -- operator-provided Git CA bundle, not a repository-supplied path
		if err != nil {
			return errors.New("could not read Git HTTPS CA bundle")
		}
		roots, err := x509.SystemCertPool()
		if err != nil {
			return err
		}
		if !roots.AppendCertsFromPEM(pem) {
			return errors.New("invalid Git HTTPS CA bundle")
		}
		transport.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	}
	client := http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var budget atomic.Int64
	budget.Store(chatFetchLimit)
	srv := http.Server{ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 25 * time.Second, WriteTimeout: 25 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var endpoint, wantContent string
		switch {
		case r.Method == "GET" && r.URL.RequestURI() == token+"/info/refs?service=git-upload-pack":
			endpoint = "/info/refs?service=git-upload-pack"
			wantContent = "application/x-git-upload-pack-advertisement"
		case r.Method == "POST" && r.URL.RequestURI() == token+"/git-upload-pack":
			endpoint = "/git-upload-pack"
			wantContent = "application/x-git-upload-pack-result"
		default:
			http.NotFound(w, r)
			return
		}
		var body io.Reader
		if r.Method == "POST" {
			data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
			if err != nil {
				w.WriteHeader(http.StatusRequestEntityTooLarge)
				return
			}
			body = bytes.NewReader(data)
		}
		req, err := http.NewRequestWithContext(ctx, r.Method, remote+endpoint, body)
		if err != nil {
			w.WriteHeader(400)
			return
		}
		req.Header.Set("Accept", wantContent)
		if r.Method == "POST" {
			req.Header.Set("Content-Type", "application/x-git-upload-pack-request")
		}
		resp, err := client.Do(req) // #nosec G704 -- exact HTTPS origin pasted by the person; only smart-Git endpoints, no proxy, redirects or credentials
		if err != nil {
			w.WriteHeader(502)
			return
		}
		defer func() { _ = resp.Body.Close() }()
		if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != wantContent || resp.ContentLength > budget.Load() {
			w.WriteHeader(502)
			return
		}
		w.Header().Set("Content-Type", wantContent)
		buf := make([]byte, 32<<10)
		for {
			n, e := resp.Body.Read(buf)
			if n > 0 {
				if budget.Add(-int64(n)) < 0 {
					cancel()
					return
				}
				if _, err = w.Write(buf[:n]); err != nil {
					return
				}
			}
			if e != nil {
				return
			}
		}
	})}
	go func() { _ = srv.Serve(ln) }()
	defer func() { _ = srv.Close() }()
	return use(ctx, "http://"+ln.Addr().String()+token)
}

func fetchChatRepo(ctx context.Context, address, dest string) error {
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	err := withChatGitRemote(ctx, address, func(ctx context.Context, url string) error {
		_, err := chatGit(ctx, filepath.Dir(dest), "clone", "--template=", "--no-checkout", "--depth=1", "--single-branch", "--no-tags", "--", url, dest)
		return err
	})
	if err != nil {
		return errors.New("could not download this repository within the time and size limits; check the link or use the Plugins page")
	}
	out, err := chatGit(ctx, dest, "ls-tree", "-rlz", "HEAD")
	if err != nil {
		return err
	}
	var total int64
	entries := bytes.Split(bytes.TrimRight(out, "\x00"), []byte{0})
	if len(entries) > chatFileLimit {
		return errors.New("repository has too many files")
	}
	for _, e := range entries {
		meta, path, ok := strings.Cut(string(e), "\t")
		f := strings.Fields(meta)
		if !ok || len(f) != 4 || (f[0] != "100644" && f[0] != "100755") || f[1] != "blob" || !filepath.IsLocal(path) {
			return errors.New("chat preview needs a regular file tree without links or submodules")
		}
		n, err := strconv.ParseInt(f[3], 10, 64)
		if err != nil || n < 0 || n > chatTreeLimit-total {
			return errors.New("repository exceeds the checkout size limit")
		}
		total += n
	}
	if _, err := chatGit(ctx, dest, "checkout", "--force", "HEAD", "--", "."); err != nil {
		return err
	}
	_, err = chatGit(ctx, dest, "remote", "set-url", "origin", address)
	return err
}

// Start Git with no user/system config, inherited GIT_* overrides, templates,
// askpass, or filter programs. Output is capped independently of the pack.
func chatGit(ctx context.Context, dir string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", "core.hooksPath=" + os.DevNull, "-c", "protocol.version=0", "-c", "protocol.allow=never", "-c", "protocol.http.allow=always", "-c", "http.followRedirects=false"}, args...)...) // #nosec G204 -- host-authored git verbs/flags; validated address is not interpreted by a shell
	cmd.Dir = dir
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_ATTR_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0", "GIT_LFS_SKIP_SMUDGE=1", "LC_ALL=C"}
	cmd.WaitDelay = time.Second
	out := &chatGitOutput{}
	cmd.Stdout = out
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("git %s did not finish: %w", args[0], err)
	}
	return out.buf.Bytes(), nil
}

type chatGitOutput struct{ buf bytes.Buffer }

func (b *chatGitOutput) Write(p []byte) (int, error) {
	if b.buf.Len()+len(p) > 2<<20 {
		return 0, errors.New("git output exceeds limit")
	}
	return b.buf.Write(p)
}
