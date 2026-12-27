//go:build darwin

package backend

import (
	"fmt"
	"os/exec"
	"strings"
)

func platformPickTerminalScheme() (string, error) {
	out, err := exec.Command("osascript", "-e",
		`POSIX path of (choose file with prompt "导入终端配色方案")`).Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && strings.Contains(string(ee.Stderr), "-128") {
			return "", nil
		}
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

func appleScriptLiteral(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	return strings.ReplaceAll(s, `"`, `\"`)
}

func platformSaveTerminalScheme(defaultName string) (string, error) {
	script := fmt.Sprintf(`POSIX path of (choose file name with prompt "导出终端配色方案" default name "%s")`,
		appleScriptLiteral(defaultName))
	out, err := exec.Command("osascript", "-e", script).Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && strings.Contains(string(ee.Stderr), "-128") {
			return "", nil
		}
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}
