package backend

import (
	"encoding/base64"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"
)

// fakePTYShell emulates the interactive shell protocol the AI assistant uses
// to run commands inside a terminal. It echoes a single input line and
// models the start marker, command output, end marker and next prompt.
type fakePTYShell struct {
	mu      sync.Mutex
	lineBuf string
	cwd     string
	run     func(cmd, cwd string) (output string, code uint32, newCwd string)
	// prompt draws the prompt shown after each command; nil keeps the plain "$ ".
	prompt func(cwd string) string
}

var (
	fakeEndPrintfRe   = regexp.MustCompile(`printf '%s%s %s %s\\n' '([^']*)' '([^']*)'`)
	fakeBeginPrintfRe = regexp.MustCompile(`^printf '%s%s' '([^']*)' '([^']*)'; if __xs_ai_cmd=\$\(printf '%s' '([A-Za-z0-9+/=]*)'`)
)

func newFakePTYShell(cwd string, run func(cmd, cwd string) (string, uint32, string)) *fakePTYShell {
	if run == nil {
		run = defaultPTYRun
	}
	return &fakePTYShell{cwd: cwd, run: run}
}

// FeedInput consumes raw bytes written to the shell and returns the bytes
// the shell should emit in response.
func (f *fakePTYShell) FeedInput(p []byte) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lineBuf += string(p)
	var out strings.Builder
	for {
		idx := strings.IndexByte(f.lineBuf, '\n')
		if idx < 0 {
			break
		}
		line := strings.TrimRight(f.lineBuf[:idx], "\r")
		f.lineBuf = f.lineBuf[idx+1:]
		out.WriteString(f.handleLineLocked(line))
	}
	return out.String()
}

func (f *fakePTYShell) handleLineLocked(line string) string {
	begin := fakeBeginPrintfRe.FindStringSubmatch(line)
	end := fakeEndPrintfRe.FindStringSubmatch(line)
	if begin == nil || end == nil {
		return ""
	}
	cmd, err := base64.StdEncoding.DecodeString(begin[3])
	if err != nil {
		return ""
	}
	res, code, newCwd := f.run(string(cmd), f.cwd)
	if newCwd != "" {
		f.cwd = newCwd
	}
	prompt := "$ "
	if f.prompt != nil {
		prompt = f.prompt(f.cwd)
	}
	return line + "\r\n" + begin[1] + begin[2] + res + end[1] + end[2] + fmt.Sprintf(" %d %s\r\n%s", code, f.cwd, prompt)
}

// defaultPTYRun emulates the small set of shell commands the TSX UI tests use.
func defaultPTYRun(cmd, cwd string) (string, uint32, string) {
	if strings.Contains(cmd, aiEnvOSMarker) {
		return aiEnvOSMarker + "Linux\n" + aiEnvShellMarker + "/bin/bash\n" + aiEnvCwdMarker + cwd + "\n", 0, cwd
	}
	trim := strings.TrimSpace(cmd)
	switch {
	case trim == "pwd":
		return cwd + "\n", 0, cwd
	case strings.HasPrefix(trim, "cd "):
		return "", 0, strings.TrimSpace(strings.TrimPrefix(trim, "cd "))
	case strings.HasPrefix(trim, "echo "):
		return strings.TrimPrefix(trim, "echo ") + "\n", 0, cwd
	case strings.HasPrefix(trim, "rm "):
		return "removed\n", 0, cwd
	case strings.HasPrefix(trim, "sleep "):
		time.Sleep(4 * time.Second)
		return "", 0, cwd
	default:
		return "ok:" + trim + "\n", 0, cwd
	}
}
