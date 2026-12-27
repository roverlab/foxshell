//go:build windows

package backend

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

// platformLocalDir returns the current user's Desktop on Windows. The shell
// known folder is authoritative because Desktop can be redirected (for
// example into OneDrive), in which case %USERPROFILE%\Desktop is not the
// folder the user actually sees.
func platformLocalDir() string {
	if dir, err := windows.KnownFolderPath(windows.FOLDERID_Desktop, 0); err == nil && dir != "" {
		return dir
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, "Desktop")
}
