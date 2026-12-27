//go:build darwin

package backend

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLocalHomeDefaultsToCurrentUserDownloads(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		t.Fatal("cannot resolve the current user's home directory")
	}
	want := filepath.Join(home, "Downloads")

	if got := localHome(); got != want {
		t.Fatalf("localHome() = %q, want current user's Downloads %q", got, want)
	}
	listing, err := localList("")
	if err != nil {
		t.Fatalf("localList(\"\"): %v", err)
	}
	if listing.Path != want {
		t.Fatalf("localList(\"\").Path = %q, want current user's Downloads %q", listing.Path, want)
	}
}
