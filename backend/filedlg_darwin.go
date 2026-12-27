//go:build darwin

package backend

import (
	"os/exec"
	"strings"
)

// platformPickTextFile shows the macOS open-file panel via osascript and
// returns the chosen POSIX path, or "" when the user cancels (osascript
// exits with error -128). POSIX paths are UTF-8, so Chinese file names are
// preserved exactly.
func platformPickTextFile() (string, error) {
	out, err := exec.Command("osascript", "-e",
		`POSIX path of (choose file with prompt "选择私钥文件")`).Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && strings.Contains(string(ee.Stderr), "-128") {
			return "", nil // user pressed Cancel
		}
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}
