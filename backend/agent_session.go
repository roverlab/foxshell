package backend

import (
	"net/http"
	"strings"

	"github.com/google/uuid"
)

// OpenCodeSessionHeader identifies one Agent conversation to OpenCode-compatible
// gateways. Every request of that conversation carries the same UUID.
const OpenCodeSessionHeader = "x-opencode-session"

// AgentSession is one Agent conversation. Its ID is created once with the
// conversation and reused by every HTTP request the conversation makes.
type AgentSession struct {
	ID string
}

// NewAgentSession starts a new Agent conversation with a fresh random UUID.
func NewAgentSession() *AgentSession {
	return &AgentSession{ID: uuid.NewString()}
}

// SetRequestHeader writes this conversation's session UUID to req.
func (s *AgentSession) SetRequestHeader(req *http.Request) {
	if s == nil || req == nil {
		return
	}
	if id := strings.TrimSpace(s.ID); id != "" {
		req.Header.Set(OpenCodeSessionHeader, id)
	}
}
