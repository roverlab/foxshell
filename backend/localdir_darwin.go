//go:build darwin

package backend

import (
	"os"
	"path/filepath"
)

// platformLocalDir returns the current user's Downloads folder on macOS.
func platformLocalDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, "Downloads")
}
