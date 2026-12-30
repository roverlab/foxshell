//go:build darwin

package backend

import (
	"os/exec"
	"strings"
)

const zmodemPickFilesScript = `set theFiles to choose file with prompt "选择要上传的文件" with multiple selections allowed
set out to ""
repeat with f in theFiles
	set out to out & POSIX path of f & linefeed
end repeat
return out`

// platformPickZmodemFiles shows the macOS open panel with multiple selection
// allowed and returns the chosen POSIX paths. Cancellation is (nil, nil).
func platformPickZmodemFiles() ([]string, error) {
	out, err := exec.Command("osascript", "-e", zmodemPickFilesScript).Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && strings.Contains(string(ee.Stderr), "-128") {
			return nil, nil
		}
		return nil, err
	}
	var paths []string
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimRight(line, "\r")
		if line != "" {
			paths = append(paths, line)
		}
	}
	return paths, nil
}
