package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type syncRevision struct {
	version string
	at      time.Time
	content string
}

// syncRevisionStub is a GitHub Gist API double that keeps every uploaded
// revision so revision listing and GET-by-revision can be exercised.
type syncRevisionStub struct {
	mu        sync.Mutex
	srv       *httptest.Server
	revisions []syncRevision
}

func (st *syncRevisionStub) add(content string) syncRevision {
	st.mu.Lock()
	defer st.mu.Unlock()
	version := fmt.Sprintf("%040x", len(st.revisions)+1)
	rev := syncRevision{version: version, at: time.Date(2026, 12, 25, 8, 0, len(st.revisions), 0, time.UTC), content: content}
	st.revisions = append(st.revisions, rev)
	return rev
}

func (st *syncRevisionStub) latest() (syncRevision, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if len(st.revisions) == 0 {
		return syncRevision{}, false
	}
	return st.revisions[len(st.revisions)-1], true
}

func newSyncRevisionStub(t *testing.T) *syncRevisionStub {
	t.Helper()
	st := &syncRevisionStub{}
	mux := http.NewServeMux()
	writeGist := func(w http.ResponseWriter, content string) {
		body, _ := json.Marshal(gistResponse{ID: "gist-rev", Files: map[string]struct {
			Content   string `json:"content"`
			Truncated bool   `json:"truncated"`
		}{syncFileName: {Content: content}}})
		_, _ = w.Write(body)
	}
	mux.HandleFunc("/gists", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		var req gistRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		st.add(req.Files[syncFileName].Content)
		w.WriteHeader(http.StatusCreated)
		fmt.Fprint(w, `{"id":"gist-rev"}`)
	})
	mux.HandleFunc("/gists/gist-rev", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPatch:
			var req gistRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			st.add(req.Files[syncFileName].Content)
			fmt.Fprint(w, `{"id":"gist-rev"}`)
		case http.MethodGet:
			rev, ok := st.latest()
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			writeGist(w, rev.content)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	})
	mux.HandleFunc("/gists/gist-rev/commits", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		perPage := 30
		if raw := r.URL.Query().Get("per_page"); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n > 0 {
				perPage = n
			}
		}
		page := 1
		if raw := r.URL.Query().Get("page"); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n > 0 {
				page = n
			}
		}
		st.mu.Lock()
		out := make([]map[string]any, 0, len(st.revisions))
		for i := len(st.revisions) - 1; i >= 0; i-- {
			rev := st.revisions[i]
			out = append(out, map[string]any{"version": rev.version, "committed_at": rev.at.Format(time.RFC3339)})
		}
		st.mu.Unlock()
		start := (page - 1) * perPage
		if start > len(out) {
			start = len(out)
		}
		end := start + perPage
		if end > len(out) {
			end = len(out)
		}
		_ = json.NewEncoder(w).Encode(out[start:end])
	})
	mux.HandleFunc("/gists/gist-rev/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		version := strings.TrimPrefix(r.URL.Path, "/gists/gist-rev/")
		st.mu.Lock()
		defer st.mu.Unlock()
		for _, rev := range st.revisions {
			if rev.version == version {
				writeGist(w, rev.content)
				return
			}
		}
		w.WriteHeader(http.StatusNotFound)
	})
	st.srv = httptest.NewServer(mux)
	t.Cleanup(st.srv.Close)
	return st
}

func TestSyncVersionsListAndRollbackGitHub(t *testing.T) {
	st := newSyncRevisionStub(t)
	ctx := context.Background()
	password := "sync-version-password"
	const (
		v1SessionID  = "11111111-1111-4111-8111-111111111111"
		v1KeyID      = "22222222-2222-4222-8222-222222222222"
		v1ProviderID = "33333333-3333-4333-8333-333333333333"
		v2SessionID  = "44444444-4444-4444-8444-444444444444"
		v2KeyID      = "55555555-5555-4555-8555-555555555555"
	)

	// Version 1: one session and one key.
	if err := saveSessions([]Session{{ID: v1SessionID, Name: "第一版", Host: "10.0.0.1", Port: 22, Protocol: "SSH", Username: "root", Password: "old-secret"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveKeys([]SSHKey{{ID: v1KeyID, Name: "旧密钥", PrivateKey: "KEY-V1"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveAIConfig(AIConfig{Providers: []AIProvider{{ID: v1ProviderID, Name: "Old Provider", BaseURL: "https://old.example/v1", Models: []AIModel{{ID: "m1", Name: "m1"}}}}, ChatProvider: v1ProviderID, ChatModel: "m1", MaxSteps: 20}); err != nil {
		t.Fatal(err)
	}
	cfg := githubSyncConfig(st.srv.URL, "tok", "", password)
	pushed, err := syncPush(ctx, cfg)
	if err != nil {
		t.Fatalf("syncPush v1: %v", err)
	}
	if pushed.GistId != "gist-rev" {
		t.Fatalf("created gist = %q", pushed.GistId)
	}
	cfg.GistId = pushed.GistId

	// Version 2: different local data, pushed over the same gist.
	if err := saveSessions([]Session{{ID: v2SessionID, Name: "第二版", Host: "10.0.0.2", Port: 22, Protocol: "SSH", Username: "root"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveKeys([]SSHKey{{ID: v2KeyID, Name: "新密钥", PrivateKey: "KEY-V2"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := syncPush(ctx, cfg); err != nil {
		t.Fatalf("syncPush v2: %v", err)
	}

	versions, err := syncVersions(ctx, cfg)
	if err != nil {
		t.Fatalf("syncVersions: %v", err)
	}
	if len(versions) != 2 {
		t.Fatalf("versions = %+v, want 2", versions)
	}
	if versions[0].ID <= versions[1].ID && versions[0].CreatedAt < versions[1].CreatedAt {
		t.Fatalf("versions are not newest first: %+v", versions)
	}
	if len(versions[0].ShortID) != 7 || versions[0].CreatedAt == "" {
		t.Fatalf("version metadata incomplete: %+v", versions[0])
	}
	oldest := versions[1]

	// A wrong password cannot restore anything.
	before, _ := loadSessions()
	wrongPassword := cfg
	wrongPassword.Password = "wrong-password"
	if _, err := syncRollbackVersion(ctx, wrongPassword, oldest.ID, nil); err == nil {
		t.Fatal("rollback accepted a wrong password")
	}
	after, _ := loadSessions()
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("failed rollback changed local sessions: %+v -> %+v", before, after)
	}

	// Roll back to version 1: local stores are replaced, not merged.
	restored, err := syncRollbackVersion(ctx, cfg, oldest.ID, nil)
	if err != nil {
		t.Fatalf("syncRollbackVersion: %v", err)
	}
	if restored.ShortID != oldest.ShortID || restored.Sessions != 1 || restored.Keys != 1 || restored.Providers != 1 {
		t.Fatalf("rollback result = %+v", restored)
	}
	sessions, err := loadSessions()
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions) != 1 || sessions[0].ID != v1SessionID || sessions[0].Password != "old-secret" {
		t.Fatalf("restored sessions = %+v, want v1 only", sessions)
	}
	keys, err := loadKeys()
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) != 1 || keys[0].ID != v1KeyID || keys[0].PrivateKey != "KEY-V1" {
		t.Fatalf("restored keys = %+v, want v1 only", keys)
	}
	ai, err := loadAIConfig()
	if err != nil {
		t.Fatal(err)
	}
	if len(ai.Providers) != 1 || ai.Providers[0].Name != "Old Provider" || ai.ChatProvider != v1ProviderID || ai.ChatModel != "m1" {
		t.Fatalf("restored AI config = %+v", ai)
	}

	// Pushing the restored local state creates a third revision while the old
	// revision history remains available.
	if _, err := syncPush(ctx, cfg); err != nil {
		t.Fatalf("push restored version: %v", err)
	}
	versions, err = syncVersions(ctx, cfg)
	if err != nil {
		t.Fatalf("syncVersions after rollback push: %v", err)
	}
	if len(versions) != 3 {
		t.Fatalf("versions after rollback push = %d, want 3", len(versions))
	}
	latestContent, err := syncVersionContent(ctx, cfg, versions[0].ID)
	if err != nil {
		t.Fatalf("read newest revision: %v", err)
	}
	plain, err := decryptSyncPayload(latestContent, password)
	if err != nil {
		t.Fatalf("decrypt newest revision: %v", err)
	}
	var latest SyncPayload
	if err := json.Unmarshal(plain, &latest); err != nil {
		t.Fatal(err)
	}
	if len(latest.Sessions) != 1 || latest.Sessions[0].ID != v1SessionID {
		t.Fatalf("newest pushed payload = %+v, want restored v1", latest.Sessions)
	}

	badGist := cfg
	badGist.GistId = "../bad"
	if _, err := syncVersions(ctx, badGist); err == nil {
		t.Fatal("invalid gist id was accepted")
	}
	if _, err := syncRollbackVersion(ctx, cfg, "../bad", nil); err == nil {
		t.Fatal("invalid version id was accepted")
	}
	// Gist revisions are not deletable; only WebDAV snapshot files can be removed.
	if err := syncDeleteVersion(ctx, cfg, versions[0].ID); err == nil || !strings.Contains(err.Error(), "只有 WebDAV") {
		t.Fatalf("delete gist revision error = %v", err)
	}
}

func TestSyncVersionsPageGitHub(t *testing.T) {
	st := newSyncRevisionStub(t)
	for i := 0; i < 5; i++ {
		st.add(fmt.Sprintf("payload-%d", i))
	}
	cfg := githubSyncConfig(st.srv.URL, "tok", "gist-rev", "pw")
	ctx := context.Background()

	first, err := syncVersionsPage(ctx, cfg, "", 2)
	if err != nil {
		t.Fatalf("page 1: %v", err)
	}
	if len(first.Versions) != 2 || first.NextCursor != "2" {
		t.Fatalf("page 1 = %d items cursor %q, want 2 items cursor 2", len(first.Versions), first.NextCursor)
	}
	second, err := syncVersionsPage(ctx, cfg, first.NextCursor, 2)
	if err != nil {
		t.Fatalf("page 2: %v", err)
	}
	if len(second.Versions) != 2 || second.NextCursor != "3" {
		t.Fatalf("page 2 = %d items cursor %q, want 2 items cursor 3", len(second.Versions), second.NextCursor)
	}
	last, err := syncVersionsPage(ctx, cfg, second.NextCursor, 2)
	if err != nil {
		t.Fatalf("page 3: %v", err)
	}
	if len(last.Versions) != 1 || last.NextCursor != "" {
		t.Fatalf("page 3 = %d items cursor %q, want 1 item and no cursor", len(last.Versions), last.NextCursor)
	}
	// A trailing empty page is also allowed when the count was an exact
	// multiple of the page size.
	extra, err := syncVersionsPage(ctx, cfg, "4", 2)
	if err != nil {
		t.Fatalf("trailing page: %v", err)
	}
	if len(extra.Versions) != 0 || extra.NextCursor != "" {
		t.Fatalf("trailing page = %d items cursor %q, want empty page", len(extra.Versions), extra.NextCursor)
	}
	// The complete listing is covered exactly once, newest first.
	seen := map[string]bool{}
	for _, v := range append(append(first.Versions, second.Versions...), last.Versions...) {
		if seen[v.ID] {
			t.Fatalf("duplicate version %q across pages", v.ID)
		}
		seen[v.ID] = true
	}
	if len(seen) != 5 {
		t.Fatalf("paged listing covered %d versions, want 5", len(seen))
	}
	if _, err := syncVersionsPage(ctx, cfg, "not-a-page", 2); err == nil {
		t.Fatal("invalid gist page cursor was accepted")
	}
}
