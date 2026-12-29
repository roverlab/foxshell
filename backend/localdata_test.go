package backend

import (
	"os"
	"path/filepath"
	"testing"
)

func TestEnsureLocalDataDirCreatesFoxshellDirectory(t *testing.T) {
	base := t.TempDir()
	want := filepath.Join(base, appStorageDirName)

	got, err := ensureLocalDataDir(base)
	if err != nil {
		t.Fatalf("ensureLocalDataDir(%q): %v", base, err)
	}
	if got != want {
		t.Fatalf("ensureLocalDataDir(%q) = %q, want %q", base, got, want)
	}
	info, err := os.Stat(got)
	if err != nil {
		t.Fatalf("stat(%q): %v", got, err)
	}
	if !info.IsDir() {
		t.Fatalf("%q is not a directory", got)
	}

	// Opening the directory again reuses the existing folder.
	if again, err := ensureLocalDataDir(base); err != nil || again != want {
		t.Fatalf("second ensureLocalDataDir(%q) = %q, %v; want %q", base, again, err, want)
	}
}
