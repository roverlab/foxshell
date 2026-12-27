package backend

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestSessionsFileRoundTrip(t *testing.T) {
	file := filepath.Join(t.TempDir(), "nested", "sessions.json")

	// A missing file is an empty list, not an error.
	list, err := loadSessionsFrom(file)
	if err != nil {
		t.Fatalf("load missing file: %v", err)
	}
	if len(list) != 0 {
		t.Fatalf("missing file loaded %v, want empty", list)
	}

	want := []Session{
		{ID: "box", Name: "box", Group: "会话", Host: "127.0.0.1", Port: 2222, Protocol: "SSH", Username: "alice", Password: "secret", Description: "demo"},
		{ID: "two", Name: "two", Group: "服务器", Host: "10.0.0.2", Port: 22, Protocol: "SSH", Username: "root", Password: "", Description: ""},
	}
	if err := saveSessionsTo(file, want); err != nil {
		t.Fatalf("save: %v", err)
	}
	got, err := loadSessionsFrom(file)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("load = %+v, want %+v", got, want)
	}

	// Saving again replaces the file rather than appending to it.
	one := want[:1]
	if err := saveSessionsTo(file, one); err != nil {
		t.Fatalf("save one: %v", err)
	}
	got, err = loadSessionsFrom(file)
	if err != nil {
		t.Fatalf("load one: %v", err)
	}
	if !reflect.DeepEqual(got, one) {
		t.Fatalf("load = %+v, want %+v", got, one)
	}
}

func TestSessionsFileEmptyAndCorrupt(t *testing.T) {
	dir := t.TempDir()

	// nil saves as an encrypted empty JSON array, not plaintext "null".
	emptyFile := filepath.Join(dir, "empty.json")
	if err := saveSessionsTo(emptyFile, nil); err != nil {
		t.Fatalf("save nil: %v", err)
	}
	data, err := os.ReadFile(emptyFile)
	if err != nil {
		t.Fatal(err)
	}
	if !isSealedLocalData(data) || strings.Contains(string(data), "[]") {
		t.Fatalf("empty file is not encrypted: %q", data)
	}
	plain, err := openLocalData(data)
	if err != nil || strings.TrimSpace(string(plain)) != "[]" {
		t.Fatalf("empty decrypted file = %q, %v; want []", plain, err)
	}
	if got, err := loadSessionsFrom(emptyFile); err != nil || len(got) != 0 {
		t.Fatalf("load empty = %v, %v", got, err)
	}

	// Unencrypted files are rejected instead of being read as sessions.
	plaintext := filepath.Join(dir, "plaintext.json")
	if err := os.WriteFile(plaintext, []byte("[]"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadSessionsFrom(plaintext); err == nil || !strings.Contains(err.Error(), "FoxShell 加密格式") {
		t.Fatalf("load plaintext err = %v, want unsupported format error", err)
	}

	// Broken JSON is reported, not silently dropped.
	corrupt := filepath.Join(dir, "corrupt.json")
	sealedBad, err := sealLocalData([]byte("{not json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(corrupt, sealedBad, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadSessionsFrom(corrupt); err == nil || !strings.Contains(err.Error(), "格式错误") {
		t.Fatalf("load corrupt err = %v, want 格式错误", err)
	}
}

func TestSessionsEnvOverride(t *testing.T) {
	file := filepath.Join(t.TempDir(), "custom", "my-sessions.json")
	t.Setenv("FOXSHELL_SESSIONS_FILE", file)

	got, err := sessionsFile()
	if err != nil {
		t.Fatalf("sessionsFile: %v", err)
	}
	if got != file {
		t.Fatalf("sessionsFile = %q, want %q", got, file)
	}

	want := []Session{{ID: "11111111-1111-4111-8111-111111111111", Name: "env", Group: "会话", Host: "127.0.0.1", Port: 22, Protocol: "SSH", Username: "root"}}
	if err := saveSessions(want); err != nil {
		t.Fatalf("saveSessions: %v", err)
	}
	if _, err := os.Stat(file); err != nil {
		t.Fatalf("sessions file not written at override path: %v", err)
	}
	loaded, err := loadSessions()
	if err != nil {
		t.Fatalf("loadSessions: %v", err)
	}
	if !reflect.DeepEqual(loaded, want) {
		t.Fatalf("loadSessions = %+v, want %+v", loaded, want)
	}
}

func TestSessionsTestBinaryIsolation(t *testing.T) {
	t.Setenv("FOXSHELL_SESSIONS_FILE", "")
	file, err := sessionsFile()
	if err != nil {
		t.Fatalf("sessionsFile: %v", err)
	}
	if !strings.Contains(filepath.Base(filepath.Dir(file)), "foxshell-test-sessions-") {
		t.Fatalf("test binary sessions file = %q, want a temporary test directory", file)
	}
}
