package mcp

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/childenv"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/modelcontextprotocol/go-sdk/auth"
	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"
)

// Transport identifies how Ori talks to an MCP server process/endpoint.
const (
	TransportStdio          = "stdio"
	TransportStreamableHTTP = "streamable_http"
)

// AuthMode identifies how a *remote* server's credential is presented to the
// endpoint. It is meaningless for stdio servers, which authenticate (if at
// all) through Env.
//
// Why this is an explicit config field rather than something startRemote()
// infers from the shape of the stored credential: startRemote() is shared
// plumbing that every remote MCP server flows through, so the branch between
// "run the OAuth authorization-code dance" and "attach a static bearer token"
// must be an unambiguous, declared property of the server. Inferring it from
// the credential (e.g. "ClientID set => OAuth, AccessToken set => bearer")
// would make the auth path depend on mutable vault state: a credential that
// momentarily fails to load, or an OAuth credential mid-flow that has an
// AccessToken but no ClientID yet, would silently take the wrong path and
// either skip authorization or send a token to a server expecting a client
// handshake. Declaring the mode keeps the decision static and reviewable.
const (
	// AuthModeOAuth runs the vault-backed OAuth authorization-code flow via
	// buildOAuthHandler. It is the zero value, so every remote server
	// config written before this field existed keeps its current behavior.
	AuthModeOAuth = "oauth"
	// AuthModeStaticBearer attaches a long-lived token from the credential
	// store as an `Authorization: Bearer` header. Used by endpoints that
	// accept a personal access token directly (e.g. GitHub's hosted MCP
	// server) and have no OAuth client registration to perform.
	AuthModeStaticBearer = "static_bearer"
)

// NormalizedAuthMode returns cfg.AuthMode lower-cased and trimmed, defaulting
// an empty value to AuthModeOAuth so pre-existing configs keep the only auth
// path that existed when they were written.
func NormalizedAuthMode(cfg ServerConfig) string {
	mode := strings.ToLower(strings.TrimSpace(cfg.AuthMode))
	if mode == "" {
		return AuthModeOAuth
	}
	return mode
}

// ServerConfig contains configuration for an MCP server
type ServerConfig struct {
	DeletePolicySource DeletePolicySource `json:"-"` // runtime only; never supplied by a server template
	Name               string             `json:"name"`
	Command            string             `json:"command,omitempty"`
	Args               []string           `json:"args,omitempty"`
	Env                map[string]string  `json:"env,omitempty"`
	EnvRequired        map[string]string  `json:"env_required,omitempty"`
	Transport          string             `json:"transport"`           // "stdio" (default) or "streamable_http"
	URL                string             `json:"url,omitempty"`       // HTTPS endpoint; required for streamable_http
	AuthRef            string             `json:"auth_ref,omitempty"`  // opaque vault credential reference; never a raw secret
	AuthMode           string             `json:"auth_mode,omitempty"` // remote only: "oauth" (default) or "static_bearer"
	Enabled            bool               `json:"enabled"`
}

// NormalizedTransport returns cfg.Transport lower-cased and trimmed, defaulting
// an empty value to TransportStdio so callers never have to special-case the
// historical "omitted means stdio" configs.
func NormalizedTransport(cfg ServerConfig) string {
	transport := strings.ToLower(strings.TrimSpace(cfg.Transport))
	if transport == "" {
		return TransportStdio
	}
	return transport
}

// IsRemoteTransport reports whether cfg describes a remote Streamable HTTP
// server rather than a local stdio subprocess.
func IsRemoteTransport(cfg ServerConfig) bool {
	return NormalizedTransport(cfg) == TransportStreamableHTTP
}

// ValidateServerConfig enforces the invariants that keep stdio and remote
// server definitions from bleeding into each other: a remote definition must
// carry an HTTPS URL and no local command, while a stdio definition must
// carry a command and no remote-only fields.
func ValidateServerConfig(cfg ServerConfig) error {
	if strings.TrimSpace(cfg.Name) == "" {
		return fmt.Errorf("server name is required")
	}

	switch NormalizedTransport(cfg) {
	case TransportStdio:
		// Command is intentionally not required here: it's validated at
		// Start() time (exec.LookPath), and some callers build partial
		// stdio configs before the command is known.
		if strings.TrimSpace(cfg.URL) != "" {
			return fmt.Errorf("stdio server %q must not specify a url", cfg.Name)
		}
		if strings.TrimSpace(cfg.AuthMode) != "" {
			return fmt.Errorf("stdio server %q must not specify an auth mode", cfg.Name)
		}
	case TransportStreamableHTTP:
		if strings.TrimSpace(cfg.Command) != "" {
			return fmt.Errorf("remote server %q must not specify a command", cfg.Name)
		}
		if len(cfg.Args) > 0 {
			return fmt.Errorf("remote server %q must not specify args", cfg.Name)
		}
		if len(cfg.Env) > 0 || len(cfg.EnvRequired) > 0 {
			return fmt.Errorf("remote server %q must not specify env", cfg.Name)
		}
		if _, err := ValidateRemoteEndpoint(cfg.URL); err != nil {
			return fmt.Errorf("remote server %q: %w", cfg.Name, err)
		}
		switch NormalizedAuthMode(cfg) {
		case AuthModeOAuth, AuthModeStaticBearer:
		default:
			return fmt.Errorf("remote server %q: unsupported auth mode %q", cfg.Name, cfg.AuthMode)
		}
	default:
		return fmt.Errorf("server %q: unsupported transport %q", cfg.Name, cfg.Transport)
	}

	return nil
}

// NormalizedAuthRef returns cfg.AuthRef if set, otherwise a stable reference
// derived from the server name. Remote servers always have a non-empty
// reference so vault lookups never depend on a value generated after the
// fact; the field stays structurally independent from the name so a future
// credential-sharing or rename scenario doesn't require a schema change.
func NormalizedAuthRef(cfg ServerConfig) string {
	if ref := strings.TrimSpace(cfg.AuthRef); ref != "" {
		return ref
	}
	return "mcp:" + strings.TrimSpace(cfg.Name)
}

// Server manages an MCP server process and client
type Server struct {
	admissionGate  *resetstate.WorkGate
	lifecycleMu    sync.Mutex
	runtimeRelease func()
	healthWorkers  sync.WaitGroup
	startRuntime   func() error // deterministic lifecycle seams for package tests
	stopRuntime    func() error
	config         ServerConfig
	client         *sdkmcp.Client
	cmd            *exec.Cmd
	conn           *sdkmcp.ClientSession
	tools          []Tool
	instructions   string                 // server-provided usage hint from the initialize handshake
	serverInfo     *sdkmcp.Implementation // server name/version reported during initialization
	ctx            context.Context
	cancel         context.CancelFunc
	mu             sync.RWMutex
	status         ServerStatus
	authorizeURL   string // set while status == StatusAuthRequired; browser URL to open
	// resolveBuiltin finds the program for a built-in command (see
	// IsBuiltinCommand). The registry sets it; a server made outside a
	// registry cannot start one.
	resolveBuiltin func(command string) (path string, envNames []string, err error)
	// inheritEnvironment: see InheritEnvironment.
	inheritEnvironment bool
}

// BuiltinCommandPrefix marks a stored stdio command that names a program Ori
// ships instead of giving its path, such as "ori:mac-calendars". The registry
// resolves it each time the server starts (Registry.SetBuiltinCommand).
const BuiltinCommandPrefix = "ori:"

// IsBuiltinCommand reports whether command names a program Ori ships.
func IsBuiltinCommand(command string) bool {
	return strings.HasPrefix(strings.TrimSpace(command), BuiltinCommandPrefix)
}

// ServerStatus represents the current status of a server
type ServerStatus string

const (
	StatusStopped      ServerStatus = "stopped"
	StatusStarting     ServerStatus = "starting"
	StatusRunning      ServerStatus = "running"
	StatusError        ServerStatus = "error"
	StatusRestarting   ServerStatus = "restarting"
	StatusAuthRequired ServerStatus = "auth_required" // remote server awaiting/needing browser authorization
)

const (
	defaultMCPHealthCheckInterval = 300 * time.Second
	mcpHealthCheckIntervalEnvVar  = "ORI_MCP_HEALTHCHECK_INTERVAL"
	defaultMCPInitTimeout         = 45 * time.Second
	mcpInitTimeoutEnvVar          = "ORI_MCP_INIT_TIMEOUT"
	defaultMCPOAuthTimeout        = 5 * time.Minute
	mcpOAuthTimeoutEnvVar         = "ORI_MCP_OAUTH_TIMEOUT"
)

// NewServer creates a new MCP server instance
func NewServer(config ServerConfig) *Server {
	ctx, cancel := context.WithCancel(context.Background())
	return &Server{
		config: config,
		ctx:    ctx,
		cancel: cancel,
		status: StatusStopped,
	}
}

// InheritEnvironment makes this server start with Ori's whole environment
// instead of the short list. Call it before Start. Only the services behind
// plugin dashboards use it. It is a call and not a ServerConfig field, so no
// saved or imported configuration can ask for it.
func (s *Server) InheritEnvironment() { s.inheritEnvironment = true }

// SetAdmissionGate configures reset admission before Start or tool calls.
func (s *Server) SetAdmissionGate(gate *resetstate.WorkGate) { s.admissionGate = gate }

// Start starts the MCP server process/connection and initializes the client.
// It dispatches to the stdio subprocess path or the remote Streamable HTTP
// path based on the configured transport; both converge on finishConnect for
// tool discovery, status, and the health-check loop.
func (s *Server) Start() error { return s.start(context.Background(), true) }

// StartForChat bounds the handshake and discovery, not the lifetime of a
// successfully connected server. A setup card never authorizes a new sign-in.
func (s *Server) StartForChat(ctx context.Context) error { return s.start(ctx, false) }

func (s *Server) start(ctx context.Context, interactive bool) error {
	s.lifecycleMu.Lock()
	defer s.lifecycleMu.Unlock()
	release, err := s.admissionGate.EnterLifetime()
	if err != nil {
		return err
	}
	transferred := false
	defer func() {
		if !transferred {
			release()
		}
	}()
	s.mu.Lock()
	if s.status == StatusRunning || s.status == StatusStarting || s.runtimeRelease != nil {
		s.mu.Unlock()
		return fmt.Errorf("server already running or requires a successful stop")
	}
	s.status = StatusStarting
	s.authorizeURL = ""

	// Create fresh context if the previous one was cancelled
	if s.ctx.Err() != nil {
		s.ctx, s.cancel = context.WithCancel(context.Background())
	}
	s.mu.Unlock()

	if s.startRuntime != nil {
		err = s.startRuntime()
	} else {
		switch NormalizedTransport(s.config) {
		case TransportStreamableHTTP:
			err = s.startRemote(ctx, interactive)
		default:
			err = s.startStdio(ctx)
		}
	}
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.runtimeRelease = release
	s.mu.Unlock()
	transferred = true
	return nil
}

// stdioEnvironment is what the server's process is given: the short list every
// program Ori starts gets, what the configuration sets, and what it declares as
// required. A required name the configuration leaves blank counts as not set, as
// it does in the missing-variable check, so its value comes from Ori too.
func (s *Server) stdioEnvironment(programNames []string) []string {
	if s.inheritEnvironment {
		env := os.Environ()
		for name, value := range s.config.Env {
			env = append(env, name+"="+value)
		}
		return env
	}
	names := append([]string(nil), programNames...)
	for name := range s.config.EnvRequired {
		names = append(names, name)
	}
	set := make(map[string]string, len(s.config.Env))
	for name, value := range s.config.Env {
		if _, required := childenv.Lookup(s.config.EnvRequired, name); required && strings.TrimSpace(value) == "" {
			continue
		}
		set[name] = value
	}
	return childenv.Build(names, set)
}

// startStdio launches the configured command and connects over stdio.
func (s *Server) startStdio(ctx context.Context) error {
	// Validate required environment variables
	if len(s.config.EnvRequired) > 0 {
		var missing []string
		for k, desc := range s.config.EnvRequired {
			val, ok := childenv.Lookup(s.config.Env, k)
			// Check if provided in config OR already in OS env
			if (!ok || strings.TrimSpace(val) == "") && os.Getenv(k) == "" {
				missing = append(missing, fmt.Sprintf("%s (%s)", k, desc))
			}
		}
		if len(missing) > 0 {
			s.setStatus(StatusError)
			return fmt.Errorf("missing required environment variables: %s", strings.Join(missing, ", "))
		}
	}

	command := s.config.Command
	var programNames []string
	if IsBuiltinCommand(command) {
		if s.resolveBuiltin == nil {
			s.setStatus(StatusError)
			return fmt.Errorf("built-in command %q can only be started through the MCP registry", command)
		}
		resolved, envNames, err := s.resolveBuiltin(strings.TrimSpace(command))
		if err != nil {
			s.setStatus(StatusError)
			return fmt.Errorf("built-in command %q is not available here: %w", command, err)
		}
		command, programNames = resolved, envNames
	}

	// Check if command exists in PATH
	if _, err := exec.LookPath(command); err != nil {
		s.setStatus(StatusError)
		return fmt.Errorf("command %q not found in PATH: %w. Please ensure the required runtime (e.g., Node.js/npm for npx commands) is installed and available in your PATH", command, err)
	}

	// #nosec G204 -- command is the MCP server the user (or a plugin they
	// installed) configured, or the path the registry resolved for a program
	// Ori ships; launching it is this function's whole purpose.
	cmd := exec.CommandContext(s.ctx, command, s.config.Args...)
	cmd.Env = s.stdioEnvironment(programNames)
	cmd.Stderr = os.Stderr
	logger.Info("Starting MCP server", logger.Fields{
		"server": s.config.Name, "env_names": strings.Join(childenv.Names(cmd.Env), " "),
	})

	client := sdkmcp.NewClient(&sdkmcp.Implementation{
		Name:    "ori-agent",
		Version: "0.1.0",
	}, nil)

	initCtx, cancel := context.WithTimeout(ctx, resolveMCPInitTimeout())
	defer cancel()

	session, err := client.Connect(initCtx, &sdkmcp.CommandTransport{Command: cmd}, nil)
	if err != nil {
		s.setStatus(StatusError)
		return fmt.Errorf("failed to initialize: %w", err)
	}

	s.mu.Lock()
	s.cmd = cmd
	s.mu.Unlock()

	return s.finishConnect(ctx, client, session)
}

// startRemote connects to a remote Streamable HTTP MCP server, wiring in the
// hardened SSRF-safe transport and (when the server requires it) a
// vault-backed OAuth handler. See remote_transport.go and oauth.go.
func (s *Server) startRemote(ctx context.Context, interactive bool) error {
	endpoint, err := ValidateRemoteEndpoint(s.config.URL)
	if err != nil {
		s.setStatus(StatusError)
		return fmt.Errorf("invalid remote MCP endpoint: %w", err)
	}
	if strings.TrimSpace(s.config.Command) != "" {
		s.setStatus(StatusError)
		return fmt.Errorf("remote MCP servers must not specify a command")
	}

	httpClient := newRemoteHTTPClient()

	// Two mutually exclusive auth paths, selected by the server's declared
	// AuthMode (see the AuthMode constants). The static-bearer path never
	// builds an OAuth handler, and the OAuth path is byte-for-byte what it
	// was before static-bearer existed.
	var oauthHandler auth.OAuthHandler
	if NormalizedAuthMode(s.config) == AuthModeStaticBearer {
		bearerClient, err := s.buildBearerClient(s.ctx, httpClient, endpoint)
		if err != nil {
			if isOAuthReconnectError(err) {
				s.setStatus(StatusAuthRequired)
			} else {
				s.setStatus(StatusError)
			}
			return fmt.Errorf("failed to configure bearer auth: %w", err)
		}
		httpClient = bearerClient
	} else {
		handler, err := s.buildOAuthHandler(s.ctx, httpClient)
		if err != nil {
			if isOAuthReconnectError(err) {
				s.setStatus(StatusAuthRequired)
			} else {
				s.setStatus(StatusError)
			}
			return fmt.Errorf("failed to configure oauth: %w", err)
		}
		oauthHandler = handler
		if !interactive {
			oauthHandler = existingAuthorizationOnly{handler}
		}
	}

	transport := &sdkmcp.StreamableClientTransport{
		Endpoint:     endpoint.String(),
		HTTPClient:   httpClient,
		OAuthHandler: oauthHandler,
	}

	client := sdkmcp.NewClient(&sdkmcp.Implementation{
		Name:    "ori-agent",
		Version: "0.1.0",
	}, nil)

	// Remote connects may require a human to complete a browser consent
	// screen, so they get a much longer budget than the local-subprocess
	// init timeout.
	initCtx, cancel := context.WithTimeout(ctx, resolveMCPOAuthTimeout())
	defer cancel()

	session, err := client.Connect(initCtx, transport, nil)
	if err != nil {
		if isOAuthReconnectError(err) {
			s.setStatus(StatusAuthRequired)
		} else {
			s.setStatus(StatusError)
		}
		return fmt.Errorf("failed to initialize: %w", err)
	}

	return s.finishConnect(ctx, client, session)
}

// finishConnect completes the shared tail of Start(): capture identity,
// discover tools, flip to running, and start the health-check loop.
func (s *Server) finishConnect(ctx context.Context, client *sdkmcp.Client, session *sdkmcp.ClientSession) error {
	s.mu.Lock()
	s.client = client
	s.conn = session
	s.authorizeURL = ""
	// Capture the server's self-reported usage instructions and identity from
	// the initialize handshake so callers can surface them in the UI.
	if initRes := session.InitializeResult(); initRes != nil {
		s.instructions = initRes.Instructions
		s.serverInfo = initRes.ServerInfo
	}
	s.mu.Unlock()

	// Discover tools
	if err := s.discoverTools(ctx); err != nil {
		_ = session.Close()
		s.mu.Lock()
		s.client = nil
		s.conn = nil
		s.cmd = nil
		s.mu.Unlock()
		s.setStatus(StatusError)
		return fmt.Errorf("failed to discover tools: %w", err)
	}

	s.setStatus(StatusRunning)

	// Bind this loop to the exact connection generation. Start may replace
	// s.ctx after a stopped/crashed process; a loop that re-reads s.ctx can then
	// accidentally follow the new generation and race its context swap.
	s.mu.Lock()
	healthCtx := s.ctx
	s.healthWorkers.Add(1)
	s.mu.Unlock()
	go func() {
		defer s.healthWorkers.Done()
		s.healthCheckLoop(healthCtx)
	}()

	return nil
}

// GetAuthorizeURL returns the pending browser authorization URL while status
// is StatusAuthRequired. Empty otherwise.
func (s *Server) GetAuthorizeURL() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.authorizeURL
}

func (s *Server) setAuthorizeURL(url string) {
	s.mu.Lock()
	s.authorizeURL = url
	s.mu.Unlock()
}

// Stop stops the MCP server process
func (s *Server) Stop() error {
	s.lifecycleMu.Lock()
	defer s.lifecycleMu.Unlock()
	s.mu.Lock()
	if s.status == StatusStopped && s.conn == nil && s.runtimeRelease == nil {
		s.mu.Unlock()
		return nil
	}
	s.status = StatusStopped
	conn := s.conn
	cancel := s.cancel
	s.mu.Unlock()

	var closeErr error
	if s.stopRuntime != nil {
		closeErr = s.stopRuntime()
	} else if conn != nil {
		closeErr = conn.Close()
	}
	cancel()
	s.healthWorkers.Wait()
	var exited *exec.ExitError
	terminated := closeErr != nil && errors.As(closeErr, &exited)
	if closeErr != nil && !terminated {
		s.setStatus(StatusError)
		// An ambiguous close does not prove the local child or remote session
		// stopped. Retain pointers and the lifetime permit for a retry. A concrete
		// ExitError is different: it is positive process-termination evidence.
		return fmt.Errorf("failed to close client session: %w", closeErr)
	}

	s.mu.Lock()
	s.conn = nil
	s.client = nil
	s.cmd = nil
	release := s.runtimeRelease
	s.runtimeRelease = nil
	s.mu.Unlock()
	if release != nil {
		release()
	}
	if closeErr != nil {
		return fmt.Errorf("failed to close client session: %w", closeErr)
	}
	return nil
}

// Restart stops and starts the server
func (s *Server) Restart() error {
	s.mu.Lock()
	s.status = StatusRestarting
	s.mu.Unlock()

	if err := s.Stop(); err != nil {
		return fmt.Errorf("failed to stop: %w", err)
	}

	// Create new context; s.ctx/s.cancel are read by Start and the health
	// check loop, so the swap must happen under the lock.
	ctx, cancel := context.WithCancel(context.Background())
	s.mu.Lock()
	s.ctx = ctx
	s.cancel = cancel
	s.mu.Unlock()

	return s.Start()
}

// GetTools returns the list of available tools
func (s *Server) GetTools() []Tool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.tools
}

// GetInstructions returns the server-provided usage instructions captured from
// the MCP initialize handshake. May be empty if the server provided none or is
// not running.
func (s *Server) GetInstructions() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.instructions
}

// GetServerInfo returns the server's reported implementation info (name/title/
// version) from initialization. Returns nil if the server is not running.
func (s *Server) GetServerInfo() *sdkmcp.Implementation {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.serverInfo
}

// CallTool calls a tool on the MCP server
func (s *Server) CallTool(ctx context.Context, name string, arguments map[string]any) (*ToolCallResult, error) {
	release, err := s.admissionGate.Enter()
	if err != nil {
		return nil, err
	}
	defer release()
	// Fail-closed exposure policy (e.g. Google Drive read-only): a denied tool is
	// rejected here even if a caller names it directly, not merely hidden from the
	// listing (FR 66, 67). This is the single execution chokepoint both
	// Registry.CallTool and Adapter.Execute funnel through.
	if !toolAllowed(s.config.URL, name) {
		return nil, fmt.Errorf("tool %q is not permitted on server %q", name, s.config.Name)
	}

	s.mu.RLock()
	conn := s.conn
	s.mu.RUnlock()

	if conn == nil {
		return nil, fmt.Errorf("server not running")
	}

	if err := s.checkDeleteCall(ctx, name); err != nil {
		return nil, err
	}

	params := &sdkmcp.CallToolParams{
		Name:      name,
		Arguments: arguments,
	}
	if params.Arguments == nil {
		params.Arguments = map[string]any{}
	}

	result, err := conn.CallTool(ctx, params)
	if err != nil {
		return result, err
	}
	// Fence + bound untrusted result content (e.g. Google Drive) before it
	// reaches callers and the LLM (FR 71, 73). No-op for non-policied servers.
	sanitizeResultText(s.config.URL, result)
	return result, nil
}

// GetStatus returns the current server status
func (s *Server) GetStatus() ServerStatus {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.status
}

// GetConfig returns the server configuration
func (s *Server) GetConfig() ServerConfig {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.config
}

// setStatus sets the server status (must be called with lock held or internally)
func (s *Server) setStatus(status ServerStatus) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.status = status
}

// discoverTools discovers available tools from the server
func (s *Server) discoverTools(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, resolveMCPInitTimeout())
	defer cancel()

	s.mu.RLock()
	conn := s.conn
	s.mu.RUnlock()
	if conn == nil {
		return fmt.Errorf("connection not established")
	}

	toolsResult, err := conn.ListTools(ctx, &sdkmcp.ListToolsParams{})
	if err != nil {
		return fmt.Errorf("failed to list tools: %w", err)
	}

	tools := make([]Tool, 0, len(toolsResult.Tools))
	for _, tool := range toolsResult.Tools {
		if tool == nil {
			continue
		}
		tools = append(tools, *tool)
	}

	s.mu.Lock()
	s.tools = tools
	s.mu.Unlock()

	return nil
}

// healthCheckLoop periodically checks if the server is still alive.
func (s *Server) healthCheckLoop(ctx context.Context) {
	interval := resolveMCPHealthCheckInterval()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.mu.RLock()
			conn := s.conn
			cmd := s.cmd
			status := s.status
			remote := IsRemoteTransport(s.config)
			s.mu.RUnlock()

			if status != StatusRunning {
				continue
			}

			if conn == nil {
				s.setStatus(StatusError)
				continue
			}
			// CommandTransport owns Cmd.Wait and writes exec.Cmd.ProcessState.
			// Reading ProcessState concurrently is racy, so stdio liveness is
			// determined by the session ping; cmd==nil still catches a torn-down
			// local connection before attempting it.
			if !remote && cmd == nil {
				s.setStatus(StatusError)
			} else {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				err := conn.Ping(ctx, nil)
				cancel()

				if err != nil {
					s.setStatus(StatusError)
				}
			}
		}
	}
}

func resolveMCPHealthCheckInterval() time.Duration {
	raw := strings.TrimSpace(os.Getenv(mcpHealthCheckIntervalEnvVar))
	if raw == "" {
		return defaultMCPHealthCheckInterval
	}

	// Prefer duration syntax: "300s", "5m", etc.
	if parsed, err := time.ParseDuration(raw); err == nil {
		if parsed > 0 {
			return parsed
		}
		return defaultMCPHealthCheckInterval
	}

	// Backward-compatible plain seconds, e.g. "300".
	if seconds, err := strconv.Atoi(raw); err == nil {
		if seconds > 0 {
			return time.Duration(seconds) * time.Second
		}
		return defaultMCPHealthCheckInterval
	}

	return defaultMCPHealthCheckInterval
}

func resolveMCPInitTimeout() time.Duration {
	raw := strings.TrimSpace(os.Getenv(mcpInitTimeoutEnvVar))
	if raw == "" {
		return defaultMCPInitTimeout
	}

	// Prefer duration syntax: "45s", "2m", etc.
	if parsed, err := time.ParseDuration(raw); err == nil {
		if parsed > 0 {
			return parsed
		}
		return defaultMCPInitTimeout
	}

	// Backward-compatible plain seconds, e.g. "45".
	if seconds, err := strconv.Atoi(raw); err == nil {
		if seconds > 0 {
			return time.Duration(seconds) * time.Second
		}
		return defaultMCPInitTimeout
	}

	return defaultMCPInitTimeout
}

// resolveMCPOAuthTimeout bounds a remote connect that may require a human to
// complete a browser consent screen, so it defaults much higher than
// resolveMCPInitTimeout (which only bounds a local subprocess handshake).
func resolveMCPOAuthTimeout() time.Duration {
	raw := strings.TrimSpace(os.Getenv(mcpOAuthTimeoutEnvVar))
	if raw == "" {
		return defaultMCPOAuthTimeout
	}

	if parsed, err := time.ParseDuration(raw); err == nil && parsed > 0 {
		return parsed
	}

	if seconds, err := strconv.Atoi(raw); err == nil && seconds > 0 {
		return time.Duration(seconds) * time.Second
	}

	return defaultMCPOAuthTimeout
}
