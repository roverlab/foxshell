//go:build !windows && !darwin

package backend

import (
	"os"
	"path/filepath"
)

// platformLocalDir keeps the user's home directory as the default on systems
// other than Windows and macOS.
func platformLocalDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Clean(home)
}
