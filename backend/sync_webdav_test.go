package backend

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/webdav"
)

func newSyncWebDAVServer(t *testing.T, username, password string) (*httptest.Server, string) {
	t.Helper()
	root := t.TempDir()
	handler := &webdav.Handler{
		Prefix:     "/dav",
		FileSystem: webdav.Dir(root),
		LockSystem: webdav.NewMemLS(),
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, p, ok := r.BasicAuth()
		if !ok || u != username || p != password {
			w.Header().Set("WWW-Authenticate", `Basic realm="foxshell-test"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv, root
}

func webdavTestConfig(baseURL string) SyncConfig {
	return SyncConfig{
		Provider:       SyncWebDAV,
		WebDAVURL:      baseURL,
		WebDAVUsername: "alice",
		WebDAVPassword: "webdav-app-password",
		Password:       "sync-encryption-password",
	}
}

func TestSyncSnapshotFilenameUsesUTCTime(t *testing.T) {
	tm := time.Date(2026, 12, 25, 9, 30, 45, 123456789, time.FixedZone("CST", 8*3600))
	const want = "foxshell-sync-20261225-013045.123Z.json"
	if got := syncSnapshotName(tm); got != want {
		t.Fatalf("syncSnapshotName = %q, want %q", got, want)
	}
	parsed, ok := parseSyncSnapshotName(want)
	if !ok || !parsed.Equal(time.Date(2026, 12, 25, 1, 30, 45, 123000000, time.UTC)) {
		t.Fatalf("parseSyncSnapshotName = %v, %v", parsed, ok)
	}
	if _, ok := parseSyncSnapshotName("other.json"); ok {
		t.Fatal("unrelated file accepted as a sync version")
	}
	if _, ok := parseSyncSnapshotName("../foxshell-sync-20261225-013045.123Z.json"); ok {
		t.Fatal("path traversal accepted as a sync version")
	}
}

func TestWebDAVSyncPushListPullRollbackDelete(t *testing.T) {
	srv, root := newSyncWebDAVServer(t, "alice", "webdav-app-password")
	ctx := context.Background()
	cfg := webdavTestConfig(srv.URL + "/dav/")

	if err := syncTestConnection(ctx, cfg); err != nil {
		t.Fatalf("WebDAV connection with valid credentials: %v", err)
	}
	badAuth := cfg
	badAuth.WebDAVPassword = "wrong"
	if err := syncTestConnection(ctx, badAuth); err == nil || !strings.Contains(err.Error(), "认证失败") {
		t.Fatalf("WebDAV wrong credentials error = %v", err)
	}

	versions, err := syncVersions(ctx, cfg)
	if err != nil || len(versions) != 0 {
		t.Fatalf("empty WebDAV versions = %+v, %v", versions, err)
	}
	emptyPull, err := syncPull(ctx, cfg)
	if err != nil || emptyPull.VersionId != "" || emptyPull.SessionsNew != 0 {
		t.Fatalf("pull on empty WebDAV directory = %+v, %v", emptyPull, err)
	}

	const (
		v1SessionID  = "11111111-1111-4111-8111-111111111111"
		v1KeyID      = "22222222-2222-4222-8222-222222222222"
		v1ProviderID = "33333333-3333-4333-8333-333333333333"
		v2SessionID  = "44444444-4444-4444-8444-444444444444"
		v2KeyID      = "55555555-5555-4555-8555-555555555555"
	)

	// First snapshot: session, key and AI provider state.
	if err := saveSessions([]Session{{ID: v1SessionID, Name: "第一版", Host: "10.0.0.1", Port: 22, Protocol: "SSH", Username: "root", Password: "plain-session-secret"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveKeys([]SSHKey{{ID: v1KeyID, Name: "旧密钥", PrivateKey: "KEY-V1"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveAIConfig(AIConfig{Providers: []AIProvider{{ID: v1ProviderID, Name: "Old Provider", BaseURL: "https://old.example/v1", Models: []AIModel{{ID: "m1", Name: "m1"}}}}, ChatProvider: v1ProviderID, ChatModel: "m1", MaxSteps: 20}); err != nil {
		t.Fatal(err)
	}
	first, err := syncPush(ctx, cfg)
	if err != nil {
		t.Fatalf("first WebDAV push: %v", err)
	}
	if first.GistId != "" || !strings.HasPrefix(first.VersionId, syncSnapshotPrefix) || !strings.HasSuffix(first.VersionId, "Z"+syncSnapshotSuffix) {
		t.Fatalf("first push result = %+v", first)
	}
	if _, ok := parseSyncSnapshotName(first.VersionId); !ok {
		t.Fatalf("first version id is not time-named: %q", first.VersionId)
	}
	firstPath := filepath.Join(root, first.VersionId)
	sealed, err := os.ReadFile(firstPath)
	if err != nil {
		t.Fatalf("first snapshot was not stored as its own file: %v", err)
	}
	if strings.Contains(string(sealed), "plain-session-secret") || strings.Contains(string(sealed), cfg.WebDAVPassword) || strings.Contains(string(sealed), cfg.Password) {
		t.Fatal("WebDAV snapshot leaked plaintext secrets")
	}

	// Second snapshot after changing local state: a new time-named file must
	// appear while the first file remains intact for rollback.
	time.Sleep(3 * time.Millisecond)
	if err := saveSessions([]Session{{ID: v2SessionID, Name: "第二版", Host: "10.0.0.2", Port: 22, Protocol: "SSH", Username: "root"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveKeys([]SSHKey{{ID: v2KeyID, Name: "新密钥", PrivateKey: "KEY-V2"}}); err != nil {
		t.Fatal(err)
	}
	second, err := syncPush(ctx, cfg)
	if err != nil {
		t.Fatalf("second WebDAV push: %v", err)
	}
	if second.VersionId == first.VersionId {
		t.Fatalf("second push reused version file %q", second.VersionId)
	}

	versions, err = syncVersions(ctx, cfg)
	if err != nil {
		t.Fatalf("list WebDAV versions: %v", err)
	}
	if len(versions) != 2 {
		t.Fatalf("WebDAV versions = %+v, want 2", versions)
	}
	if versions[0].ID != second.VersionId || versions[1].ID != first.VersionId {
		t.Fatalf("WebDAV versions are not newest-first files: %+v", versions)
	}
	if versions[0].ShortID != syncSnapshotShortID(second.VersionId) || versions[0].CreatedAt == "" || versions[0].Title == "" {
		t.Fatalf("WebDAV version metadata incomplete: %+v", versions[0])
	}
	if _, err := time.Parse(time.RFC3339, versions[0].CreatedAt); err != nil {
		t.Fatalf("WebDAV version time %q is not RFC3339: %v", versions[0].CreatedAt, err)
	}

	// Pull reads the newest time-named file from the directory listing.
	if err := saveSessions([]Session{}); err != nil {
		t.Fatal(err)
	}
	pulled, err := syncPull(ctx, cfg)
	if err != nil {
		t.Fatalf("WebDAV pull: %v", err)
	}
	if pulled.GistId != "" || pulled.VersionId != second.VersionId || pulled.SessionsNew != 1 {
		t.Fatalf("WebDAV pull result = %+v, want newest %q", pulled, second.VersionId)
	}
	sessions, err := loadSessions()
	if err != nil || len(sessions) != 1 || sessions[0].ID != v2SessionID {
		t.Fatalf("sessions after WebDAV pull = %+v, %v", sessions, err)
	}
	wrongSyncPassword := cfg
	wrongSyncPassword.Password = "wrong-sync-password"
	if _, err := syncPull(ctx, wrongSyncPassword); err == nil || !strings.Contains(err.Error(), "同步密码错误") {
		t.Fatalf("WebDAV wrong sync password error = %v", err)
	}

	// Roll back to the first file, then push the restored state as a third
	// timestamp-named snapshot without deleting any existing version.
	restored, err := syncRollbackVersion(ctx, cfg, first.VersionId, nil)
	if err != nil {
		t.Fatalf("WebDAV rollback: %v", err)
	}
	if restored.Version != first.VersionId || restored.ShortID != syncSnapshotShortID(first.VersionId) || restored.Sessions != 1 || restored.Keys != 1 || restored.Providers != 1 {
		t.Fatalf("WebDAV rollback result = %+v", restored)
	}
	sessions, _ = loadSessions()
	if len(sessions) != 1 || sessions[0].ID != v1SessionID {
		t.Fatalf("sessions after WebDAV rollback = %+v, want v1", sessions)
	}
	keys, _ := loadKeys()
	if len(keys) != 1 || keys[0].ID != v1KeyID || keys[0].PrivateKey != "KEY-V1" {
		t.Fatalf("keys after WebDAV rollback = %+v, want v1", keys)
	}
	time.Sleep(3 * time.Millisecond)
	third, err := syncPush(ctx, cfg)
	if err != nil {
		t.Fatalf("WebDAV push after rollback: %v", err)
	}
	versions, err = syncVersions(ctx, cfg)
	if err != nil || len(versions) != 3 || versions[0].ID != third.VersionId {
		t.Fatalf("versions after rollback push = %+v, %v", versions, err)
	}

	// Versions are regular WebDAV files and can be deleted explicitly.
	if err := syncDeleteVersion(ctx, cfg, first.VersionId); err != nil {
		t.Fatalf("delete WebDAV version: %v", err)
	}
	if _, err := os.Stat(firstPath); !os.IsNotExist(err) {
		t.Fatalf("deleted WebDAV file still exists: %v", err)
	}
	versions, err = syncVersions(ctx, cfg)
	if err != nil || len(versions) != 2 {
		t.Fatalf("versions after delete = %+v, %v", versions, err)
	}
	for _, v := range versions {
		if v.ID == first.VersionId {
			t.Fatalf("deleted version still listed: %+v", v)
		}
	}
	if err := syncDeleteVersion(ctx, cfg, first.VersionId); err == nil || !strings.Contains(err.Error(), "找不到要删除的版本") {
		t.Fatalf("deleting missing version error = %v", err)
	}
	if err := syncDeleteVersion(ctx, cfg, "../"+first.VersionId); err == nil || !strings.Contains(err.Error(), "无效") {
		t.Fatalf("invalid WebDAV version delete error = %v", err)
	}
}

func TestWebDAVSyncPushIfChangedSkipsUnchangedSnapshots(t *testing.T) {
	srv, root := newSyncWebDAVServer(t, "alice", "webdav-app-password")
	ctx := context.Background()
	cfg := webdavTestConfig(srv.URL + "/dav/")
	countFiles := func(t *testing.T) int {
		t.Helper()
		entries, err := os.ReadDir(root)
		if err != nil {
			t.Fatalf("read WebDAV root: %v", err)
		}
		return len(entries)
	}
	const (
		sessionID  = "11111111-1111-4111-8111-111111111111"
		keyID      = "33333333-3333-4333-8333-333333333333"
		providerID = "55555555-5555-4555-8555-555555555555"
	)
	if err := saveSessions([]Session{{ID: sessionID, Name: "web", Host: "10.0.0.1", Port: 22, Protocol: "SSH", Username: "root"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveKeys([]SSHKey{{ID: keyID, Name: "main", PrivateKey: "KEY-V1"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveAIConfig(AIConfig{
		Providers:    []AIProvider{{ID: providerID, Name: "Provider", BaseURL: "https://ai.example/v1", APIToken: "token-v1", Models: []AIModel{{ID: "m1", Name: "M1"}}}},
		ChatProvider: providerID,
		ChatModel:    "m1",
	}); err != nil {
		t.Fatal(err)
	}

	first, err := syncPushIfChanged(ctx, cfg)
	if err != nil {
		t.Fatalf("first conditional WebDAV push: %v", err)
	}
	if first.Unchanged || first.GistId != "" || first.VersionId == "" || countFiles(t) != 1 {
		t.Fatalf("first conditional push = %+v, files %d; want one new snapshot", first, countFiles(t))
	}

	second, err := syncPushIfChanged(ctx, cfg)
	if err != nil {
		t.Fatalf("unchanged conditional WebDAV push: %v", err)
	}
	if !second.Unchanged || second.VersionId != first.VersionId || second.GistId != "" || second.UpdatedAt == "" || countFiles(t) != 1 {
		t.Fatalf("unchanged conditional push = %+v, files %d; want existing %q and no new file", second, countFiles(t), first.VersionId)
	}

	// A changed key must produce a new immutable snapshot; repeating it skips.
	if err := saveKeys([]SSHKey{{ID: keyID, Name: "main", PrivateKey: "KEY-V2"}}); err != nil {
		t.Fatal(err)
	}
	changed, err := syncPushIfChanged(ctx, cfg)
	if err != nil {
		t.Fatalf("changed conditional WebDAV push: %v", err)
	}
	if changed.Unchanged || changed.VersionId == "" || changed.VersionId == first.VersionId || countFiles(t) != 2 {
		t.Fatalf("changed conditional push = %+v, files %d; want second snapshot", changed, countFiles(t))
	}
	repeat, err := syncPushIfChanged(ctx, cfg)
	if err != nil || !repeat.Unchanged || repeat.VersionId != changed.VersionId || countFiles(t) != 2 {
		t.Fatalf("repeated conditional push = %+v, %v, files %d; want skipped at %q", repeat, err, countFiles(t), changed.VersionId)
	}

	// The explicit forced push behind 「立即上传」 still creates a new version.
	forced, err := syncPush(ctx, cfg)
	if err != nil || forced.Unchanged || forced.VersionId == "" || forced.VersionId == changed.VersionId || countFiles(t) != 3 {
		t.Fatalf("forced WebDAV push = %+v, %v, files %d; want third snapshot", forced, err, countFiles(t))
	}
}
