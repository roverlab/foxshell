package backend

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// Session is one saved SSH session. Sessions live in a JSON file in the
// user's config directory so the session tree survives restarts.
type Session struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Group       string `json:"group"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Protocol    string `json:"protocol"`
	Username    string `json:"username"`
	Password    string `json:"password"`
	Description string `json:"description"`
	// AuthType is "password" (default) or "key"; KeyId references an SSHKey
	// entry when AuthType is "key". Both cross the TSX binding unchanged, so
	// key-auth sessions survive restarts and sync. KeyId (not KeyID) keeps
	// the binding's lower-camel field name matching the TSX side's keyId.
	AuthType string `json:"authType,omitempty"`
	KeyId    string `json:"keyId,omitempty"`
}

var (
	sessionsMu sync.Mutex

	testSessionsOnce sync.Once
	testSessionsDir  string
	testSessionsErr  error
)

// testSessionsFile gives test binaries a throwaway directory so tests never
// read or write the user's real sessions.
func testSessionsFile() (string, error) {
	testSessionsOnce.Do(func() {
		dir, err := os.MkdirTemp("", "foxshell-test-sessions-")
		if err != nil {
			testSessionsErr = err
			return
		}
		testSessionsDir = dir
	})
	if testSessionsErr != nil {
		return "", testSessionsErr
	}
	return filepath.Join(testSessionsDir, "sessions.json"), nil
}

// sessionsFile is the path of the local sessions file. FOXSHELL_SESSIONS_FILE
// overrides the location; test binaries get an isolated temporary file.
func sessionsFile() (string, error) {
	return localFilePath("FOXSHELL_SESSIONS_FILE", "sessions.json", testSessionsFile)
}

func loadSessionsFrom(file string) ([]Session, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []Session{}, nil
		}
		return nil, fmt.Errorf("无法读取会话文件 %s：%v", file, err)
	}
	data, err = openLocalData(data)
	if err != nil {
		return nil, fmt.Errorf("会话文件 %s：%v", file, err)
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return []Session{}, nil
	}
	var sessions []Session
	if err := json.Unmarshal(data, &sessions); err != nil {
		return nil, fmt.Errorf("会话文件 %s 格式错误：%v", file, err)
	}
	if sessions == nil {
		sessions = []Session{}
	}
	return sessions, nil
}

func saveSessionsTo(file string, sessions []Session) error {
	if sessions == nil {
		sessions = []Session{}
	}
	data, err := json.MarshalIndent(sessions, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	data, err = sealLocalData(data)
	if err != nil {
		return fmt.Errorf("无法加密会话文件 %s：%v", file, err)
	}
	dir := filepath.Dir(file)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("无法创建会话目录 %s：%v", dir, err)
	}
	// Write a temporary file next to the target and rename it into place, so
	// a crash or full disk never leaves a half-written sessions file.
	tmp, err := os.CreateTemp(dir, ".sessions-*.tmp")
	if err != nil {
		return fmt.Errorf("无法写入会话文件 %s：%v", file, err)
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("无法写入会话文件 %s：%v", file, err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("无法写入会话文件 %s：%v", file, err)
	}
	_ = os.Chmod(tmpName, 0o600)
	if err := os.Rename(tmpName, file); err != nil {
		return fmt.Errorf("无法写入会话文件 %s：%v", file, err)
	}
	return nil
}

// loadSessions returns the saved sessions, empty when none were saved yet.
func loadSessions() ([]Session, error) {
	sessionsMu.Lock()
	defer sessionsMu.Unlock()
	file, err := sessionsFile()
	if err != nil {
		return nil, err
	}
	list, err := loadSessionsFrom(file)
	if err != nil {
		return nil, err
	}
	clean, changed := sanitizeSessions(list)
	if changed {
		_ = saveSessionsTo(file, clean)
	}
	return clean, nil
}

// saveSessions replaces the saved sessions with sessions.
func saveSessions(sessions []Session) error {
	sessionsMu.Lock()
	defer sessionsMu.Unlock()
	file, err := sessionsFile()
	if err != nil {
		return err
	}
	clean, _ := sanitizeSessions(sessions)
	return saveSessionsTo(file, clean)
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"loadSessions": loadSessions,
		"saveSessions": saveSessions,
	})
}
