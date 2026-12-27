package backend

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func TestNewAgentSessionUUID(t *testing.T) {
	first := NewAgentSession()
	second := NewAgentSession()
	if first == nil || first.ID == "" {
		t.Fatal("NewAgentSession returned no ID")
	}
	parsed, err := uuid.Parse(first.ID)
	if err != nil {
		t.Fatalf("NewAgentSession ID %q is not a UUID: %v", first.ID, err)
	}
	if parsed.Version() != 4 || len(first.ID) != 36 {
		t.Fatalf("NewAgentSession ID %q is not a canonical UUIDv4", first.ID)
	}
	if second == nil || second.ID == "" || second.ID == first.ID {
		t.Fatalf("NewAgentSession must create a fresh UUID for every conversation: %q / %q", first.ID, second.ID)
	}
}

func TestAIChatStreamOpenCodeSessionHeader(t *testing.T) {
	var mu sync.Mutex
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "method", http.StatusMethodNotAllowed)
			return
		}
		mu.Lock()
		got = append(got, r.Header.Get(OpenCodeSessionHeader))
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()

	sessionA := NewAgentSession()
	sessionB := NewAgentSession()
	cfg := AIProvider{BaseURL: srv.URL + "/v1"}
	// Session A makes two requests (as two turns would); session B is a new
	// conversation and must get its own UUID, not A's and not a third one.
	for i, session := range []*AgentSession{sessionA, sessionA, sessionB} {
		comp, err := aiChatStream(
			context.Background(),
			fmt.Sprintf("stream-header-%d", i),
			session.ID,
			cfg,
			"mock-model",
			[]AIChatMessage{{Role: "user", Content: "hi"}},
			AIShellEnv{},
			nil,
		)
		if err != nil {
			t.Fatalf("aiChatStream request %d: %v", i, err)
		}
		if comp.Content != "ok" {
			t.Fatalf("request %d content = %q, want ok", i, comp.Content)
		}
	}

	mu.Lock()
	headers := append([]string(nil), got...)
	mu.Unlock()
	want := []string{sessionA.ID, sessionA.ID, sessionB.ID}
	if !reflect.DeepEqual(headers, want) {
		t.Fatalf("%s headers = %v, want %v", OpenCodeSessionHeader, headers, want)
	}
	if headers[0] == headers[2] {
		t.Fatalf("new conversation reused session UUID %q", headers[0])
	}
}

func TestAIChatStreamRequiresAgentSession(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	_, err := aiChatStream(
		context.Background(),
		"stream-no-session",
		"   ",
		AIProvider{BaseURL: srv.URL + "/v1"},
		"mock-model",
		[]AIChatMessage{{Role: "user", Content: "hi"}},
		AIShellEnv{},
		nil,
	)
	if err == nil || !strings.Contains(err.Error(), "Agent 会话 ID") {
		t.Fatalf("missing Agent session error = %v", err)
	}
	if n := hits.Load(); n != 0 {
		t.Fatalf("provider received %d requests without an Agent session ID", n)
	}
}
