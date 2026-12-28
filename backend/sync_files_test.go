package backend

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
)

func TestLocalSyncFileExportImport(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("FOXSHELL_SESSIONS_FILE", filepath.Join(dir, "sessions.json"))
	t.Setenv("FOXSHELL_KEYS_FILE", filepath.Join(dir, "keys.json"))
	t.Setenv("FOXSHELL_AI_CONFIG_FILE", filepath.Join(dir, "ai.json"))
	if err := saveSessions([]Session{{ID: uuid.NewString(), Name: "file-export", Host: "10.0.0.9"}}); err != nil {
		t.Fatal(err)
	}
	raw, err := localImportSyncFile("not-json", "secret", nil)
	if err == nil || raw.Sessions != 0 {
		t.Fatalf("invalid file should be rejected: %+v, %v", raw, err)
	}

	out := filepath.Join(dir, "foxshell-sync.json")
	oldSave := saveSyncFilePath
	saveSyncFilePath = func(defaultName string) (string, error) { return out, nil }
	defer func() { saveSyncFilePath = oldSave }()

	path, err := localExportSyncFile(t.Context(), "foxshell-sync.json", "secret")
	if err != nil || path != out {
		t.Fatalf("export = %q, %v", path, err)
	}
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := localImportSyncFile(string(data), "wrong-password", nil); err == nil {
		t.Fatal("wrong password must be rejected")
	}
	if err := saveSessions([]Session{}); err != nil {
		t.Fatal(err)
	}
	res, err := localImportSyncFile(string(data), "secret", nil)
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	if res.Sessions != 1 {
		t.Fatalf("import sessions = %d, want 1", res.Sessions)
	}
	sessions, err := loadSessions()
	if err != nil || len(sessions) != 1 || sessions[0].Name != "file-export" {
		t.Fatalf("restored sessions = %+v, %v", sessions, err)
	}
}

func TestLocalReadSyncFileLimits(t *testing.T) {
	if _, err := localReadSyncFile(""); err == nil {
		t.Fatal("empty path should fail")
	}
	dir := t.TempDir()
	if _, err := localReadSyncFile(dir); err == nil {
		t.Fatal("directory should fail")
	}
	big := filepath.Join(dir, "big.json")
	if err := os.WriteFile(big, make([]byte, maxSyncFileSize+1), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := localReadSyncFile(big); err == nil {
		t.Fatal("oversized file should fail")
	}
}
