package mcp

import (
	"context"
	"fmt"
	"reflect"
	"sync"

	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/toolapi"
)

// Registry manages multiple MCP servers and their tools
type Registry struct {
	admissionGate *resetstate.WorkGate
	servers       map[string]*Server // server name -> server instance
	mu            sync.RWMutex

	// builtinMu guards builtinCommands, which resolve an "ori:" command (a
	// program Ori ships, named rather than located) to the path to start.
	builtinMu       sync.RWMutex
	builtinCommands map[string]func() (string, error)
}

// NewRegistry creates a new MCP server registry
func NewRegistry() *Registry {
	return &Registry{
		servers:         make(map[string]*Server),
		builtinCommands: make(map[string]func() (string, error)),
	}
}

// SetBuiltinCommand registers how to find a program Ori ships, for servers
// whose stored command is that name (BuiltinCommandPrefix plus a word) rather
// than a path. resolve runs each time such a server starts, so the path is
// found when it is needed and is never stored where a moved or updated app
// would leave it stale. It applies to servers added before and after it.
func (r *Registry) SetBuiltinCommand(command string, resolve func() (string, error)) {
	r.builtinMu.Lock()
	defer r.builtinMu.Unlock()
	if resolve == nil {
		delete(r.builtinCommands, command)
		return
	}
	r.builtinCommands[command] = resolve
}

// resolveBuiltinCommand finds the path for a built-in command name.
func (r *Registry) resolveBuiltinCommand(command string) (string, error) {
	r.builtinMu.RLock()
	resolve, ok := r.builtinCommands[command]
	r.builtinMu.RUnlock()
	if !ok {
		return "", fmt.Errorf("this build does not provide %q", command)
	}
	return resolve()
}

// SetAdmissionGate configures one host gate for existing and future servers.
func (r *Registry) SetAdmissionGate(gate *resetstate.WorkGate) {
	r.mu.Lock()
	r.admissionGate = gate
	for _, server := range r.servers {
		server.SetAdmissionGate(gate)
	}
	r.mu.Unlock()
}

// AddServer adds a new MCP server to the registry
func (r *Registry) AddServer(config ServerConfig) error {
	release, err := r.admissionGate.Enter()
	if err != nil {
		return err
	}
	defer release()
	if err := ValidateServerConfig(config); err != nil {
		return err
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	if _, exists := r.servers[config.Name]; exists {
		return fmt.Errorf("server %s already exists", config.Name)
	}

	server := NewServer(config)
	server.SetAdmissionGate(r.admissionGate)
	server.resolveBuiltin = r.resolveBuiltinCommand
	r.servers[config.Name] = server

	return nil
}

// UpsertServer adds a new server or replaces an existing server when its config changes.
func (r *Registry) UpsertServer(config ServerConfig) error {
	existing, err := r.GetServer(config.Name)
	if err == nil && existing != nil {
		if reflect.DeepEqual(existing.GetConfig(), config) {
			return nil
		}
		if err := r.RemoveServer(config.Name); err != nil {
			return err
		}
	} else if err != nil && config.Name == "" {
		return fmt.Errorf("server name is required")
	}

	return r.AddServer(config)
}

// RemoveServer removes an MCP server from the registry
func (r *Registry) RemoveServer(name string) error {
	release, err := r.admissionGate.Enter()
	if err != nil {
		return err
	}
	defer release()
	r.mu.Lock()
	defer r.mu.Unlock()

	server, exists := r.servers[name]
	if !exists {
		return fmt.Errorf("server %s not found", name)
	}

	// Stop the server if it's running
	if err := server.Stop(); err != nil {
		return fmt.Errorf("failed to stop server: %w", err)
	}

	delete(r.servers, name)
	return nil
}

// GetServer retrieves an MCP server by name
func (r *Registry) GetServer(name string) (*Server, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	server, exists := r.servers[name]
	if !exists {
		return nil, fmt.Errorf("server %s not found", name)
	}

	return server, nil
}

// ListServers returns all registered servers
func (r *Registry) ListServers() []ServerConfig {
	r.mu.RLock()
	defer r.mu.RUnlock()

	configs := make([]ServerConfig, 0, len(r.servers))
	for _, server := range r.servers {
		configs = append(configs, server.GetConfig())
	}

	return configs
}

// StartServer starts an MCP server by name
func (r *Registry) StartServer(name string) error {
	release, err := r.admissionGate.Enter()
	if err != nil {
		return err
	}
	defer release()
	server, err := r.GetServer(name)
	if err != nil {
		return err
	}

	return server.Start()
}

// StopServer stops an MCP server by name
func (r *Registry) StopServer(name string) error {
	server, err := r.GetServer(name)
	if err != nil {
		return err
	}

	return server.Stop()
}

// RestartServer restarts an MCP server by name
func (r *Registry) RestartServer(name string) error {
	server, err := r.GetServer(name)
	if err != nil {
		return err
	}

	return server.Restart()
}

// GetServerStatus returns the status of an MCP server
func (r *Registry) GetServerStatus(name string) (ServerStatus, error) {
	server, err := r.GetServer(name)
	if err != nil {
		return StatusStopped, err
	}

	return server.GetStatus(), nil
}

// GetAllTools returns all tools from all running servers as adapters
func (r *Registry) GetAllTools() []toolapi.Tool {
	r.mu.RLock()
	defer r.mu.RUnlock()

	var tools []toolapi.Tool

	for _, server := range r.servers {
		if server.GetStatus() != StatusRunning {
			continue
		}

		mcpTools := server.GetTools()
		for _, tool := range mcpTools {
			if !toolAllowed(server.config.URL, tool.Name) {
				continue
			}
			adapter := NewMCPAdapter(server, tool)
			tools = append(tools, adapter)
		}
	}

	return tools
}

// GetToolsForServer returns all tools from a specific server as adapters
func (r *Registry) GetToolsForServer(serverName string) ([]toolapi.Tool, error) {
	server, err := r.GetServer(serverName)
	if err != nil {
		return nil, err
	}

	if server.GetStatus() != StatusRunning {
		return nil, fmt.Errorf("server %s is not running", serverName)
	}

	mcpTools := server.GetTools()
	tools := make([]toolapi.Tool, 0, len(mcpTools))

	for _, tool := range mcpTools {
		if !toolAllowed(server.config.URL, tool.Name) {
			continue
		}
		adapter := NewMCPAdapter(server, tool)
		tools = append(tools, adapter)
	}

	return tools, nil
}

// CallTool calls a tool on a specific server
func (r *Registry) CallTool(ctx context.Context, serverName, toolName string, arguments map[string]any) (*ToolCallResult, error) {
	release, err := r.admissionGate.Enter()
	if err != nil {
		return nil, err
	}
	defer release()
	server, err := r.GetServer(serverName)
	if err != nil {
		return nil, err
	}

	if server.GetStatus() != StatusRunning {
		return nil, fmt.Errorf("server %s is not running", serverName)
	}

	return server.CallTool(ctx, toolName, arguments)
}

// StartAll starts all enabled servers
func (r *Registry) StartAll() error {
	release, err := r.admissionGate.Enter()
	if err != nil {
		return err
	}
	defer release()
	r.mu.RLock()
	defer r.mu.RUnlock()

	var errs []error
	for name, server := range r.servers {
		if !server.GetConfig().Enabled {
			continue
		}

		if err := server.Start(); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", name, err))
		}
	}

	if len(errs) > 0 {
		return fmt.Errorf("failed to start some servers: %v", errs)
	}

	return nil
}

// StopAll stops all running servers
func (r *Registry) StopAll() error {
	r.mu.RLock()
	defer r.mu.RUnlock()

	var errs []error
	for name, server := range r.servers {
		if server.GetStatus() == StatusStopped {
			continue
		}

		if err := server.Stop(); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", name, err))
		}
	}

	if len(errs) > 0 {
		return fmt.Errorf("failed to stop some servers: %v", errs)
	}

	return nil
}

// GetServerStats returns statistics about all servers
func (r *Registry) GetServerStats() map[string]ServerStats {
	r.mu.RLock()
	defer r.mu.RUnlock()

	stats := make(map[string]ServerStats)
	for name, server := range r.servers {
		stats[name] = ServerStats{
			Name:      name,
			Status:    server.GetStatus(),
			ToolCount: len(server.GetTools()),
			Enabled:   server.GetConfig().Enabled,
		}
	}

	return stats
}

// ServerStats contains statistics for a server
type ServerStats struct {
	Name      string       `json:"name"`
	Status    ServerStatus `json:"status"`
	ToolCount int          `json:"tool_count"`
	Enabled   bool         `json:"enabled"`
}
