//go:build darwin

package backend

import (
	"os/exec"
	"strings"
)

func choosePathScript(script string) (string, error) {
	out, err := exec.Command("osascript", "-e", script).Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && strings.Contains(string(ee.Stderr), "-128") {
			return "", nil // user pressed Cancel
		}
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

func platformPickUploadFile() (string, error) {
	return choosePathScript(`POSIX path of (choose file with prompt "选择要上传的文件")`)
}

func platformPickDirectory() (string, error) {
	return choosePathScript(`POSIX path of (choose folder with prompt "选择下载位置")`)
}
