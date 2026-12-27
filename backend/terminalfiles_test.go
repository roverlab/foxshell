package backend

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTerminalSchemeFileExportAndRead(t *testing.T) {
	oldSave := saveTerminalSchemePath
	defer func() { saveTerminalSchemePath = oldSave }()

	out := filepath.Join(t.TempDir(), "Ocean.foxshell-theme.json")
	askedName := ""
	saveTerminalSchemePath = func(defaultName string) (string, error) {
		askedName = defaultName
		return out, nil
	}
	content := "{\n  \"format\": \"foxshell-terminal-scheme\"\n}\n"
	written, err := localSaveTerminalScheme(context.Background(), "Ocean.foxshell-theme.json", content)
	if err != nil {
		t.Fatalf("save scheme: %v", err)
	}
	if askedName != "Ocean.foxshell-theme.json" || written != out {
		t.Fatalf("save dialog got name %q and returned %q", askedName, written)
	}
	raw, err := os.ReadFile(out)
	if err != nil || string(raw) != content {
		t.Fatalf("saved file = %q, err %v", string(raw), err)
	}
	read, err := localReadTerminalScheme(out)
	if err != nil || read != content {
		t.Fatalf("read exported scheme = %q, err %v", read, err)
	}

	// Cancelling the native dialog is not an error and writes no file.
	cancelledPath := filepath.Join(t.TempDir(), "cancelled.json")
	saveTerminalSchemePath = func(string) (string, error) { return "", nil }
	written, err = localSaveTerminalScheme(context.Background(), "Cancelled.json", content)
	if err != nil || written != "" {
		t.Fatalf("cancelled save returned path %q, err %v", written, err)
	}
	if _, statErr := os.Stat(cancelledPath); !os.IsNotExist(statErr) {
		t.Fatalf("cancelled save unexpectedly wrote %s", cancelledPath)
	}

	// Import rejects oversized files with a readable message.
	large := filepath.Join(t.TempDir(), "large.json")
	if err := os.WriteFile(large, []byte(strings.Repeat("x", maxTerminalSchemeFileSize+1)), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := localReadTerminalScheme(large); err == nil || !strings.Contains(err.Error(), "超过 1 MB") {
		t.Fatalf("oversized import error = %v", err)
	}
	if _, err := localSaveTerminalScheme(context.Background(), "large.json", strings.Repeat("x", maxTerminalSchemeFileSize+1)); err == nil {
		t.Fatal("oversized export was accepted")
	}
}
