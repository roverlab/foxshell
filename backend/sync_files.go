package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// Local configuration import/export reuses the encrypted sync envelope and
// payload: the exported file is exactly one foxshell-sync.json snapshot, and
// importing it decrypts with the sync password and replaces the local stores.
const maxSyncFileSize = 1 << 20

var (
	pickSyncFilePath = platformPickSyncFile
	saveSyncFilePath = platformSaveSyncFile
)

// localPickSyncFile shows the system "open file" dialog ("" when cancelled).
func localPickSyncFile(ctx context.Context) (string, error) {
	return pickSyncFilePath()
}

func localReadSyncFile(path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", errors.New("请选择要导入的配置文件。")
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("无法读取配置文件：%v", err)
	}
	if info.IsDir() {
		return "", errors.New("所选路径是一个目录，请选择配置文件。")
	}
	if info.Size() > maxSyncFileSize {
		return "", errors.New("配置文件超过 1 MB，无法导入。")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("无法读取配置文件：%v", err)
	}
	return string(data), nil
}

// localExportSyncFile writes the current encrypted sync snapshot to a local
// file chosen by the user. Cancellation returns "" with no error.
func localExportSyncFile(ctx context.Context, defaultName, password string) (string, error) {
	if len(defaultName) == 0 {
		return "", errors.New("没有可导出的配置内容。")
	}
	path, err := saveSyncFilePath(defaultName)
	if err != nil {
		return "", err
	}
	path = strings.TrimSpace(path)
	if path == "" {
		return "", nil
	}
	cfg, err := normalizeSyncConfig(SyncConfig{Password: password})
	if err != nil {
		return "", err
	}
	payload, err := collectSyncPayload()
	if err != nil {
		return "", err
	}
	payload = filterSyncPayload(payload, cfg.scope())
	plain, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	enc, err := encryptSyncPayload(plain, password)
	if err != nil {
		return "", err
	}
	if len(enc) > maxSyncFileSize {
		return "", errors.New("配置内容超过 1 MB，无法导出。")
	}
	if err := os.WriteFile(path, enc, 0o644); err != nil {
		return "", fmt.Errorf("无法写入配置文件：%v", err)
	}
	return path, nil
}

// localImportSyncFile decrypts one exported snapshot and replaces the local
// sessions, keys and AI provider selection (device-local safety settings stay).
func localImportSyncFile(raw, password string, scope *SyncRestoreScope) (SyncRollbackResult, error) {
	restore := normalizeRestoreScope(scope)
	plain, err := decryptSyncPayload([]byte(raw), password)
	if err != nil {
		return SyncRollbackResult{}, err
	}
	var payload SyncPayload
	if err := json.Unmarshal(plain, &payload); err != nil {
		return SyncRollbackResult{}, errors.New("解密后的配置数据无法解析，同步密码可能不匹配。")
	}
	if payload.App != "foxshell" {
		return SyncRollbackResult{}, errors.New("该文件不是 FoxShell 的配置数据。")
	}
	payload, _ = sanitizeSyncPayload(payload)
	sessions := payload.Sessions
	if sessions == nil {
		sessions = []Session{}
	}
	keys := payload.Keys
	if keys == nil {
		keys = []SSHKey{}
	}
	localAI, err := loadAIConfig()
	if err != nil {
		return SyncRollbackResult{}, err
	}
	restoredAI := localAI
	restoredAI.Providers = append([]AIProvider(nil), payload.AI.Providers...)
	restoredAI.ChatProvider = payload.AI.ChatProvider
	restoredAI.ChatModel = payload.AI.ChatModel
	restoredAI = normalizeAIConfig(restoredAI)
	out := SyncRollbackResult{UpdatedAt: payload.UpdatedAt.Format(time.RFC3339)}
	if restore.Sessions {
		if err := saveSessions(sessions); err != nil {
			return SyncRollbackResult{}, err
		}
		out.Sessions = len(sessions)
	}
	if restore.Keys {
		if err := saveKeys(keys); err != nil {
			return SyncRollbackResult{}, err
		}
		out.Keys = len(keys)
	}
	if restore.Models {
		if err := saveAIConfig(restoredAI); err != nil {
			return SyncRollbackResult{}, err
		}
		out.Providers = len(payload.AI.Providers)
	}
	return out, nil
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"localPickSyncFile":   localPickSyncFile,
		"localReadSyncFile":   localReadSyncFile,
		"localExportSyncFile": localExportSyncFile,
		"localImportSyncFile": localImportSyncFile,
	})
}
