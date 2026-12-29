package backend

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSyncEncryptionRoundTrip(t *testing.T) {
	plain := []byte(`{"app":"foxshell","sessions":[{"id":"a"}]}`)
	enc, err := encryptSyncPayload(plain, "hunter2")
	if err != nil {
		t.Fatalf("encryptSyncPayload: %v", err)
	}
	got, err := decryptSyncPayload(enc, "hunter2")
	if err != nil {
		t.Fatalf("decryptSyncPayload: %v", err)
	}
	if string(got) != string(plain) {
		t.Fatalf("round trip mismatch")
	}
	// Every encryption must use a fresh salt, so identical plaintext never
	// produces identical ciphertext.
	enc2, err := encryptSyncPayload(plain, "hunter2")
	if err != nil {
		t.Fatalf("encryptSyncPayload 2: %v", err)
	}
	if string(enc) == string(enc2) {
		t.Fatal("two encryptions of the same plaintext are identical")
	}
	if _, err := decryptSyncPayload(enc, "wrong"); err == nil || !strings.Contains(err.Error(), "同步密码错误") {
		t.Fatalf("wrong password error = %v", err)
	}
	// Tampering with the ciphertext must fail authentication.
	var env syncEnvelope
	if err := json.Unmarshal(enc, &env); err != nil {
		t.Fatalf("unmarshal envelope: %v", err)
	}
	data := []byte(env.Data)
	env.Data = string(data[:len(data)-4]) + "AAAA"
	tampered, _ := json.Marshal(env)
	if _, err := decryptSyncPayload(tampered, "hunter2"); err == nil {
		t.Fatal("tampered ciphertext accepted")
	}
}

func TestSyncFileRecordsAppVersionAndDeviceMetadata(t *testing.T) {
	device, _ := os.Hostname()
	payload, err := collectSyncPayload()
	if err != nil {
		t.Fatalf("collectSyncPayload: %v", err)
	}
	if payload.AppVersion != AppVersion || payload.DeviceName != device || payload.Platform != runtime.GOOS {
		t.Fatalf("payload metadata = appVersion %q deviceName %q platform %q", payload.AppVersion, payload.DeviceName, payload.Platform)
	}

	enc, err := encryptSyncPayload([]byte(`{"app":"foxshell"}`), "password")
	if err != nil {
		t.Fatalf("encryptSyncPayload: %v", err)
	}
	var env syncEnvelope
	if err := json.Unmarshal(enc, &env); err != nil {
		t.Fatalf("unmarshal envelope: %v", err)
	}
	if env.App != "foxshell" || env.AppVersion != AppVersion || env.DeviceName != device || env.Platform != runtime.GOOS {
		t.Fatalf("foxshell-sync.json metadata = app %q appVersion %q deviceName %q platform %q", env.App, env.AppVersion, env.DeviceName, env.Platform)
	}
}

func syncFingerprintFixture() SyncPayload {
	return SyncPayload{
		App:        "foxshell",
		AppVersion: "0.1.0",
		DeviceName: "laptop-a",
		Platform:   "windows",
		Version:    syncFormat,
		UpdatedAt:  time.Date(2026, 12, 26, 1, 2, 3, 0, time.UTC),
		Sessions: []Session{
			{ID: "11111111-1111-4111-8111-111111111111", Name: "one", Host: "10.0.0.1", Port: 22, Username: "root"},
			{ID: "22222222-2222-4222-8222-222222222222", Name: "two", Host: "10.0.0.2", Port: 2222, Username: "alice", Password: "secret"},
		},
		Keys: []SSHKey{
			{ID: "33333333-3333-4333-8333-333333333333", Name: "main", PrivateKey: "KEY-ONE"},
			{ID: "44444444-4444-4444-8444-444444444444", Name: "backup", PrivateKey: "KEY-TWO", Passphrase: "pw"},
		},
		AI: AIConfig{
			Providers: []AIProvider{
				{ID: "55555555-5555-4555-8555-555555555555", Name: "Provider One", BaseURL: "https://one.example/v1", APIToken: "token-one", Models: []AIModel{{ID: "model-a", Name: "Model A"}, {ID: "model-b", Name: "Model B", Manual: true}}},
				{ID: "66666666-6666-4666-8666-666666666666", Name: "Provider Two", BaseURL: "https://two.example/v1", APIToken: "token-two", Models: []AIModel{{ID: "model-c", Name: "Model C"}}},
			},
			ChatProvider: "55555555-5555-4555-8555-555555555555",
			ChatModel:    "model-a",
			MaxSteps:     20,
			Blacklist:    []string{"rm"},
		},
	}
}

func TestSyncConfigFingerprintOnlySyncedContent(t *testing.T) {
	fingerprint := func(t *testing.T, payload SyncPayload) string {
		t.Helper()
		got, err := syncConfigFingerprint(payload)
		if err != nil {
			t.Fatalf("syncConfigFingerprint: %v", err)
		}
		return got
	}
	base := fingerprint(t, syncFingerprintFixture())

	// Snapshot metadata always changes on collection, and AI safety settings
	// are device-local: neither may force an upload.
	metadataOnly := syncFingerprintFixture()
	metadataOnly.AppVersion = "9.9.9"
	metadataOnly.DeviceName = "another-device"
	metadataOnly.Platform = "linux"
	metadataOnly.UpdatedAt = metadataOnly.UpdatedAt.Add(72 * time.Hour)
	metadataOnly.AI.MaxSteps = 99
	metadataOnly.AI.Blacklist = []string{"shutdown", "reboot"}
	metadataOnly.AI.CommandTimeoutSeconds = 300
	metadataOnly.AI.ExecutionMode = AIExecutionModeFull
	if got := fingerprint(t, metadataOnly); got != base {
		t.Fatalf("metadata or device-local safety settings changed fingerprint:\n got %s\nwant %s", got, base)
	}

	// Merging on another device can keep local ordering for shared entries;
	// the same configuration in a different top-level order is still equal.
	reordered := syncFingerprintFixture()
	reordered.Sessions = []Session{reordered.Sessions[1], reordered.Sessions[0]}
	reordered.Keys = []SSHKey{reordered.Keys[1], reordered.Keys[0]}
	reordered.AI.Providers = []AIProvider{reordered.AI.Providers[1], reordered.AI.Providers[0]}
	if got := fingerprint(t, reordered); got != base {
		t.Fatalf("top-level order changed fingerprint:\n got %s\nwant %s", got, base)
	}

	nilLists := SyncPayload{}
	emptyLists := SyncPayload{Sessions: []Session{}, Keys: []SSHKey{}, AI: AIConfig{Providers: []AIProvider{}}}
	if fingerprint(t, nilLists) != fingerprint(t, emptyLists) {
		t.Fatal("nil and empty config lists produced different fingerprints")
	}

	changed := []struct {
		name   string
		mutate func(*SyncPayload)
	}{
		{"session host", func(p *SyncPayload) { p.Sessions[0].Host = "10.0.0.99" }},
		{"session password", func(p *SyncPayload) { p.Sessions[1].Password = "changed" }},
		{"session removed", func(p *SyncPayload) { p.Sessions = p.Sessions[:1] }},
		{"key private key", func(p *SyncPayload) { p.Keys[0].PrivateKey = "KEY-CHANGED" }},
		{"key passphrase", func(p *SyncPayload) { p.Keys[1].Passphrase = "changed" }},
		{"provider token", func(p *SyncPayload) { p.AI.Providers[0].APIToken = "token-changed" }},
		{"provider models", func(p *SyncPayload) { p.AI.Providers[0].Models[0].Manual = true }},
		{"provider removed", func(p *SyncPayload) { p.AI.Providers = p.AI.Providers[:1] }},
		{"chat provider", func(p *SyncPayload) {
			p.AI.ChatProvider = "66666666-6666-4666-8666-666666666666"
			p.AI.ChatModel = "model-c"
		}},
		{"chat model", func(p *SyncPayload) { p.AI.ChatModel = "model-b" }},
	}
	for _, tc := range changed {
		payload := syncFingerprintFixture()
		tc.mutate(&payload)
		if got := fingerprint(t, payload); got == base {
			t.Errorf("%s did not change fingerprint", tc.name)
		}
	}
}

func (st *syncStubServer) hitCount() int {
	st.mu.Lock()
	defer st.mu.Unlock()
	return st.hits
}

func TestSyncPushIfChangedSkipsUnchangedGitHub(t *testing.T) {
	st := newSyncStubServer(t)
	const (
		sessionOne  = "11111111-1111-4111-8111-111111111111"
		sessionTwo  = "22222222-2222-4222-8222-222222222222"
		keyOne      = "33333333-3333-4333-8333-333333333333"
		providerOne = "55555555-5555-4555-8555-555555555555"
		providerTwo = "66666666-6666-4666-8666-666666666666"
	)
	saveFingerprintStores := func(t *testing.T, nameOne, nameTwo string, reverse bool, maxSteps int) {
		t.Helper()
		sessions := []Session{
			{ID: sessionOne, Name: nameOne, Host: "10.0.0.1", Port: 22, Protocol: "SSH", Username: "root"},
			{ID: sessionTwo, Name: nameTwo, Host: "10.0.0.2", Port: 22, Protocol: "SSH", Username: "alice"},
		}
		keys := []SSHKey{{ID: keyOne, Name: "main", PrivateKey: "KEY-ONE"}, {ID: "44444444-4444-4444-8444-444444444444", Name: "spare", PrivateKey: "KEY-TWO"}}
		providers := []AIProvider{
			{ID: providerOne, Name: "Provider One", BaseURL: "https://one.example/v1", APIToken: "token-one", Models: []AIModel{{ID: "model-a", Name: "Model A"}}},
			{ID: providerTwo, Name: "Provider Two", BaseURL: "https://two.example/v1", APIToken: "token-two", Models: []AIModel{{ID: "model-c", Name: "Model C"}}},
		}
		if reverse {
			sessions = []Session{sessions[1], sessions[0]}
			keys = []SSHKey{keys[1], keys[0]}
			providers = []AIProvider{providers[1], providers[0]}
		}
		if err := saveSessions(sessions); err != nil {
			t.Fatalf("saveSessions: %v", err)
		}
		if err := saveKeys(keys); err != nil {
			t.Fatalf("saveKeys: %v", err)
		}
		if err := saveAIConfig(AIConfig{
			Providers:    providers,
			ChatProvider: providerOne,
			ChatModel:    "model-a",
			MaxSteps:     maxSteps,
			Blacklist:    []string{"rm"},
		}); err != nil {
			t.Fatalf("saveAIConfig: %v", err)
		}
	}
	ctx := t.Context()
	saveFingerprintStores(t, "one", "two", false, 20)
	cfg := githubSyncConfig(st.srv.URL, "tok", "", "pw123")

	first, err := syncPushIfChanged(ctx, cfg)
	if err != nil {
		t.Fatalf("first syncPushIfChanged: %v", err)
	}
	if first.Unchanged || first.GistId != "gist-1" || st.hitCount() != 1 {
		t.Fatalf("first conditional push = %+v, writes %d; want an upload creating gist-1", first, st.hitCount())
	}
	cfg.GistId = first.GistId

	same, err := syncPushIfChanged(ctx, cfg)
	if err != nil {
		t.Fatalf("unchanged syncPushIfChanged: %v", err)
	}
	if !same.Unchanged || same.GistId != "gist-1" || same.VersionId != "" || same.Sessions != 2 || same.Keys != 2 || same.Providers != 2 || same.UpdatedAt == "" {
		t.Fatalf("unchanged conditional push = %+v; want skipped result for gist-1", same)
	}
	if st.hitCount() != 1 {
		t.Fatalf("unchanged conditional push wrote GitHub %d times, want 1", st.hitCount())
	}

	// Only device-local safety settings changed: still nothing to upload.
	saveFingerprintStores(t, "one", "two", false, 77)
	again, err := syncPushIfChanged(ctx, cfg)
	if err != nil || !again.Unchanged || st.hitCount() != 1 {
		t.Fatalf("safety-only change = %+v, %v, writes %d; want unchanged skip", again, err, st.hitCount())
	}

	// Same items in another top-level order: still unchanged.
	saveFingerprintStores(t, "one", "two", true, 77)
	reordered, err := syncPushIfChanged(ctx, cfg)
	if err != nil || !reordered.Unchanged || st.hitCount() != 1 {
		t.Fatalf("order-only change = %+v, %v, writes %d; want unchanged skip", reordered, err, st.hitCount())
	}

	// A real config change uploads once, then repeated syncs skip again.
	saveFingerprintStores(t, "one", "renamed", true, 77)
	changed, err := syncPushIfChanged(ctx, cfg)
	if err != nil {
		t.Fatalf("changed syncPushIfChanged: %v", err)
	}
	if changed.Unchanged || changed.GistId != "gist-1" || st.hitCount() != 2 {
		t.Fatalf("changed conditional push = %+v, writes %d; want a second write", changed, st.hitCount())
	}
	repeat, err := syncPushIfChanged(ctx, cfg)
	if err != nil || !repeat.Unchanged || repeat.GistId != "gist-1" || st.hitCount() != 2 {
		t.Fatalf("repeated conditional push = %+v, %v, writes %d; want unchanged skip", repeat, err, st.hitCount())
	}

	// Explicit syncPush (「立即上传」 / rollback) stays a forced upload.
	forced, err := syncPush(ctx, cfg)
	if err != nil || forced.Unchanged || st.hitCount() != 3 {
		t.Fatalf("forced syncPush = %+v, %v, writes %d; want unconditional third write", forced, err, st.hitCount())
	}

	// An undecryptable cloud copy (for example after choosing a new sync
	// password) must not be treated as unchanged: it uploads, then skips.
	newPassword := cfg
	newPassword.Password = "pw456"
	switched, err := syncPushIfChanged(ctx, newPassword)
	if err != nil || switched.Unchanged || st.hitCount() != 4 {
		t.Fatalf("password-switch conditional push = %+v, %v, writes %d; want upload", switched, err, st.hitCount())
	}
	settled, err := syncPushIfChanged(ctx, newPassword)
	if err != nil || !settled.Unchanged || st.hitCount() != 4 {
		t.Fatalf("post-switch conditional push = %+v, %v, writes %d; want unchanged skip", settled, err, st.hitCount())
	}
}

func TestSyncMergeThenConditionalPushSkipsUpload(t *testing.T) {
	st := newSyncStubServer(t)
	ctx := t.Context()
	const (
		sharedSession = "11111111-1111-4111-8111-111111111111"
		remoteSession = "22222222-2222-4222-8222-222222222222"
		localSession  = "33333333-3333-4333-8333-333333333333"
	)
	if err := saveKeys([]SSHKey{}); err != nil {
		t.Fatal(err)
	}
	if err := saveAIConfig(AIConfig{Providers: []AIProvider{}}); err != nil {
		t.Fatal(err)
	}
	cfg := githubSyncConfig(st.srv.URL, "tok", "", "pw123")

	// Device A uploads the initial shared session.
	if err := saveSessions([]Session{{ID: sharedSession, Name: "shared-v1"}}); err != nil {
		t.Fatal(err)
	}
	first, err := syncPush(ctx, cfg)
	if err != nil {
		t.Fatalf("seed push: %v", err)
	}
	cfg.GistId = first.GistId

	// Another device updates the shared session and adds one of its own.
	if err := saveSessions([]Session{
		{ID: sharedSession, Name: "shared-v2"},
		{ID: remoteSession, Name: "from-remote"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := syncPush(ctx, cfg); err != nil {
		t.Fatalf("remote update push: %v", err)
	}

	// Back on device A, the default quick sync first pulls/merges. Once the
	// remote updates are merged locally, local equals cloud, so nothing is
	// uploaded even though device A's store was stale before the pull.
	if err := saveSessions([]Session{{ID: sharedSession, Name: "shared-v1"}}); err != nil {
		t.Fatal(err)
	}
	pulled, err := syncPull(ctx, cfg)
	if err != nil {
		t.Fatalf("merge pull: %v", err)
	}
	if pulled.SessionsNew != 1 || pulled.SessionsUpdated != 1 {
		t.Fatalf("merge pull result = %+v, want one new and one updated session", pulled)
	}
	merged, err := syncPushIfChanged(ctx, cfg)
	if err != nil {
		t.Fatalf("conditional push after merge: %v", err)
	}
	if !merged.Unchanged || merged.GistId != "gist-1" || st.hitCount() != 2 {
		t.Fatalf("conditional push after merge = %+v, writes %d; want skip after pull", merged, st.hitCount())
	}

	// A local-only addition survives the merge and is uploaded once.
	if err := saveSessions([]Session{
		{ID: sharedSession, Name: "shared-v2"},
		{ID: remoteSession, Name: "from-remote"},
		{ID: localSession, Name: "local-only"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := syncPull(ctx, cfg); err != nil {
		t.Fatalf("merge pull with local-only session: %v", err)
	}
	uploaded, err := syncPushIfChanged(ctx, cfg)
	if err != nil {
		t.Fatalf("conditional push of local-only session: %v", err)
	}
	if uploaded.Unchanged || st.hitCount() != 3 {
		t.Fatalf("conditional push of local-only session = %+v, writes %d; want upload", uploaded, st.hitCount())
	}
	repeat, err := syncPushIfChanged(ctx, cfg)
	if err != nil || !repeat.Unchanged || st.hitCount() != 3 {
		t.Fatalf("repeat conditional push = %+v, %v, writes %d; want skip", repeat, err, st.hitCount())
	}
}

func TestSyncMerge(t *testing.T) {
	local := []Session{
		{ID: "a", Name: "local-a"},
		{ID: "b", Name: "local-b"},
	}
	remote := []Session{
		{ID: "a", Name: "remote-a"},
		{ID: "c", Name: "remote-c"},
		{ID: "", Name: "skipped"},
	}
	merged, added, updated := mergeSyncSessions(local, remote)
	if added != 1 || updated != 1 || len(merged) != 3 {
		t.Fatalf("merge = added %d updated %d len %d", added, updated, len(merged))
	}
	byID := map[string]Session{}
	for _, s := range merged {
		byID[s.ID] = s
	}
	if byID["a"].Name != "remote-a" || byID["b"].Name != "local-b" || byID["c"].Name != "remote-c" {
		t.Fatalf("merge result = %+v", merged)
	}

	keysLocal := []SSHKey{{ID: "k1", PrivateKey: "old"}}
	keysRemote := []SSHKey{{ID: "k1", PrivateKey: "new"}, {ID: "k2", PrivateKey: "two"}}
	mk, kAdd, kUpd := mergeSyncKeys(keysLocal, keysRemote)
	if kAdd != 1 || kUpd != 1 || len(mk) != 2 {
		t.Fatalf("key merge = added %d updated %d len %d", kAdd, kUpd, len(mk))
	}

	localAI := AIConfig{Providers: []AIProvider{{ID: "p1", Name: "old", Models: []AIModel{{ID: "m1", Name: "m1"}}}}, ChatProvider: "p1", ChatModel: "m1", MaxSteps: 42, CommandTimeoutSeconds: 300, ExecutionMode: AIExecutionModeAsk}
	remoteAI := AIConfig{Providers: []AIProvider{{ID: "p1", Name: "new"}, {ID: "p2", Name: "p2", Models: []AIModel{{ID: "m2", Name: "m2"}}}}, ChatProvider: "p2", ChatModel: "m2"}
	mAI, pAdd, pUpd := mergeSyncAIConfig(localAI, remoteAI)
	if pAdd != 1 || pUpd != 1 || len(mAI.Providers) != 2 {
		t.Fatalf("ai merge = added %d updated %d len %d", pAdd, pUpd, len(mAI.Providers))
	}
	if mAI.ChatProvider != "p2" {
		t.Fatalf("chat provider = %q", mAI.ChatProvider)
	}
	// A dangling remote chat selection falls back to a valid provider.
	badAI, _, _ := mergeSyncAIConfig(localAI, AIConfig{ChatProvider: "nope"})
	if badAI.ChatProvider == "" || badAI.ChatProvider == "nope" {
		t.Fatalf("dangling chat provider = %q", badAI.ChatProvider)
	}
	// Device-local safety settings must survive a merge untouched.
	if mAI.MaxSteps != localAI.MaxSteps || mAI.CommandTimeoutSeconds != localAI.CommandTimeoutSeconds || mAI.ExecutionMode != localAI.ExecutionMode {
		t.Fatalf("safety settings changed: %+v", mAI)
	}
}

// syncStubServer is a minimal GitHub Gist API double keeping the last uploaded
// sync content in memory.
type syncStubServer struct {
	mu   sync.Mutex
	srv  *httptest.Server
	gist string
	hits int
}

func newSyncStubServer(t *testing.T) *syncStubServer {
	t.Helper()
	st := &syncStubServer{}
	mux := http.NewServeMux()
	mux.HandleFunc("/user", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		fmt.Fprint(w, `{"login":"tester"}`)
	})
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
		st.mu.Lock()
		st.gist = req.Files[syncFileName].Content
		st.hits++
		st.mu.Unlock()
		w.WriteHeader(http.StatusCreated)
		fmt.Fprint(w, `{"id":"gist-1"}`)
	})
	mux.HandleFunc("/gists/gist-1", func(w http.ResponseWriter, r *http.Request) {
		st.mu.Lock()
		defer st.mu.Unlock()
		switch r.Method {
		case http.MethodPatch:
			var req gistRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			st.gist = req.Files[syncFileName].Content
			st.hits++
			fmt.Fprint(w, `{"id":"gist-1"}`)
		case http.MethodGet:
			if st.gist == "" {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			body, _ := json.Marshal(gistResponse{ID: "gist-1", Files: map[string]struct {
				Content   string `json:"content"`
				Truncated bool   `json:"truncated"`
			}{syncFileName: {Content: st.gist}}})
			w.Write(body)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	})
	st.srv = httptest.NewServer(mux)
	t.Cleanup(st.srv.Close)
	return st
}

func githubSyncConfig(baseURL, token, gistID, password string) SyncConfig {
	return SyncConfig{Provider: SyncGitHub, BaseURL: baseURL, Token: token, GistId: gistID, Password: password}
}

func TestSyncPushPullGitHubRoundTrip(t *testing.T) {
	st := newSyncStubServer(t)

	// Seed one local session and one key through the real store functions.
	if err := saveSessions([]Session{{ID: "11111111-1111-4111-8111-111111111111", Name: "web", Host: "h1"}}); err != nil {
		t.Fatalf("saveSessions: %v", err)
	}
	if err := saveKeys([]SSHKey{{ID: "22222222-2222-4222-8222-222222222222", Name: "main", PrivateKey: "-----BEGIN-----\n"}}); err != nil {
		t.Fatalf("saveKeys: %v", err)
	}

	cfg := githubSyncConfig(st.srv.URL, "tok", "", "pw123")
	pushed, err := syncPush(t.Context(), cfg)
	if err != nil {
		t.Fatalf("syncPush: %v", err)
	}
	if pushed.GistId != "gist-1" || pushed.Sessions != 1 || pushed.Keys != 1 {
		t.Fatalf("push result = %+v", pushed)
	}

	cfg.GistId = pushed.GistId
	pulled, err := syncPull(t.Context(), cfg)
	if err != nil {
		t.Fatalf("syncPull: %v", err)
	}
	if pulled.SessionsUpdated != 1 || pulled.KeysUpdated != 1 {
		t.Fatalf("pull result = %+v", pulled)
	}

	// A wrong password must be rejected with the clear message.
	wrongPassword := cfg
	wrongPassword.Password = "nope"
	if _, err := syncPull(t.Context(), wrongPassword); err == nil || !strings.Contains(err.Error(), "同步密码错误") {
		t.Fatalf("wrong password pull error = %v", err)
	}
	// A bad token surfaces the token-specific message.
	badToken := cfg
	badToken.Token = ""
	if _, err := syncPush(t.Context(), badToken); err == nil {
		t.Fatal("empty token accepted")
	}
}

func TestSyncTestConnection(t *testing.T) {
	st := newSyncStubServer(t)
	if err := syncTestConnection(t.Context(), githubSyncConfig(st.srv.URL, "tok", "", "")); err != nil {
		t.Fatalf("syncTestConnection github: %v", err)
	}
	if err := syncTestConnection(t.Context(), githubSyncConfig("", "", "", "")); err == nil || !strings.Contains(err.Error(), "令牌") {
		t.Fatalf("empty token error = %v", err)
	}
}

func TestSyncConfigRoundTrip(t *testing.T) {
	cfg := SyncConfig{Provider: SyncWebDAV, BaseURL: "https://github-api.example.com", WebDAVURL: "https://dav.example.com/foxshell/", WebDAVUsername: "alice", WebDAVPassword: "webdav-app-password", Password: "remembered-sync-password", SkipMerge: true}
	if err := saveSyncConfig(cfg); err != nil {
		t.Fatalf("saveSyncConfig: %v", err)
	}
	got, err := loadSyncConfig()
	if err != nil {
		t.Fatalf("loadSyncConfig: %v", err)
	}
	if got != cfg {
		t.Fatalf("round trip = %+v, want %+v", got, cfg)
	}
}

func TestSyncConfigIgnoresRetiredGitLabConfig(t *testing.T) {
	// Existing GitLab sync configs must not be reinterpreted as GitHub
	// credentials after GitLab support is removed.
	file, err := syncFile()
	if err != nil {
		t.Fatal(err)
	}
	legacy, err := json.Marshal(map[string]any{
		"provider": "gitlab",
		"token":    "glpat-legacy",
		"gistId":   "6",
		"baseUrl":  "https://git.palidin.io",
		"password": "old-password",
	})
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := sealLocalData(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, sealed, 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := loadSyncConfig()
	if err != nil {
		t.Fatalf("loadSyncConfig: %v", err)
	}
	if got != defaultSyncConfig() {
		t.Fatalf("retired GitLab config = %+v, want default GitHub config", got)
	}
	// Leave the shared test config unconfigured for the other sync tests.
	if err := saveSyncConfig(SyncConfig{}); err != nil {
		t.Fatal(err)
	}
}
