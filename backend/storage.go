package backend

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
)

const appStorageDirName = "foxshell"

func configBaseDir() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		home, herr := os.UserHomeDir()
		if herr != nil || home == "" {
			return "", fmt.Errorf("无法确定本地配置目录：%v", err)
		}
		dir = filepath.Join(home, ".config")
	}
	return dir, nil
}

func envPath(name string) string {
	if p := strings.TrimSpace(os.Getenv(name)); p != "" {
		return filepath.Clean(p)
	}
	return ""
}

// localFilePath resolves an encrypted store's path. The FOXSHELL_* override
// takes effect when set; test binaries get an isolated temporary file.
func localFilePath(envName, fileName string, testFile func() (string, error)) (string, error) {
	if p := envPath(envName); p != "" {
		return p, nil
	}
	if testing.Testing() {
		return testFile()
	}
	dir, err := configBaseDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, appStorageDirName, fileName), nil
}

// validPersistentUUID reports whether id is one of the app-generated UUID
// identifiers persisted in local files and cloud sync payloads. External model
// and tool-call ids are protocol identifiers and are not checked here.
func validPersistentUUID(id string) bool {
	if len(id) != 36 {
		return false
	}
	_, err := uuid.Parse(id)
	return err == nil
}

// ---- UUID-only cleanup for synced local stores -----------------------------

func sanitizeSessions(list []Session) ([]Session, bool) {
	out := make([]Session, 0, len(list))
	changed := false
	for _, s := range list {
		if !validPersistentUUID(s.ID) {
			changed = true
			continue
		}
		if s.KeyId != "" && !validPersistentUUID(s.KeyId) {
			s.KeyId = ""
			if s.AuthType == "key" {
				s.AuthType = "password"
			}
			changed = true
		}
		out = append(out, s)
	}
	return out, changed
}

func sanitizeKeys(list []SSHKey) ([]SSHKey, bool) {
	out := make([]SSHKey, 0, len(list))
	changed := false
	for _, k := range list {
		if !validPersistentUUID(k.ID) {
			changed = true
			continue
		}
		out = append(out, k)
	}
	return out, changed
}

func sanitizeAIConfig(cfg AIConfig) (AIConfig, bool) {
	beforeProvider, beforeModel := cfg.ChatProvider, cfg.ChatModel
	providers := make([]AIProvider, 0, len(cfg.Providers))
	changed := false
	for _, p := range cfg.Providers {
		if !validPersistentUUID(p.ID) {
			changed = true
			continue
		}
		providers = append(providers, p)
	}
	if len(providers) != len(cfg.Providers) {
		changed = true
	}
	cfg.Providers = providers
	// If the selected provider was removed, keep the selected model when the
	// same external model id is still offered by a surviving provider.
	selectedKept := false
	for _, p := range providers {
		if p.ID == cfg.ChatProvider {
			selectedKept = true
			break
		}
	}
	if !selectedKept && cfg.ChatProvider != "" {
		for _, p := range providers {
			found := false
			for _, m := range p.Models {
				if m.ID == cfg.ChatModel {
					cfg.ChatProvider = p.ID
					found = true
					break
				}
			}
			if found {
				break
			}
		}
	}
	cfg = normalizeAIConfig(cfg)
	if cfg.ChatProvider != beforeProvider || cfg.ChatModel != beforeModel {
		changed = true
	}
	return cfg, changed
}

func sanitizeSyncPayload(payload SyncPayload) (SyncPayload, bool) {
	sessions, sChanged := sanitizeSessions(payload.Sessions)
	keys, kChanged := sanitizeKeys(payload.Keys)
	ai, aChanged := sanitizeAIConfig(payload.AI)
	payload.Sessions = sessions
	payload.Keys = keys
	payload.AI = ai
	return payload, sChanged || kChanged || aChanged
}
