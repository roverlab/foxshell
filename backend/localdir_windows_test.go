//go:build windows

package backend

import (
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestLocalHomeDefaultsToCurrentUserDesktop(t *testing.T) {
	want, err := windows.KnownFolderPath(windows.FOLDERID_Desktop, 0)
	if err != nil {
		t.Fatalf("KnownFolderPath(FOLDERID_Desktop): %v", err)
	}
	want = filepath.Clean(want)

	if got := localHome(); !strings.EqualFold(got, want) {
		t.Fatalf("localHome() = %q, want current user's Desktop %q", got, want)
	}
	listing, err := localList("")
	if err != nil {
		t.Fatalf("localList(\"\"): %v", err)
	}
	if !strings.EqualFold(listing.Path, want) {
		t.Fatalf("localList(\"\").Path = %q, want current user's Desktop %q", listing.Path, want)
	}
}
