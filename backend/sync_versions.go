package backend

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// SyncVersion is one cloud snapshot of the encrypted sync file: a GitHub Gist
// revision, or a timestamp-named file/object on WebDAV or S3.
type SyncVersion struct {
	ID        string `json:"id"`
	ShortID   string `json:"shortId"`
	CreatedAt string `json:"createdAt"`
	Title     string `json:"title"`
}

// SyncRollbackResult reports the local stores restored from one revision.
type SyncRollbackResult struct {
	Version   string `json:"version"`
	ShortID   string `json:"shortId"`
	Sessions  int    `json:"sessions"`
	Keys      int    `json:"keys"`
	Providers int    `json:"providers"`
	UpdatedAt string `json:"updatedAt"`
}

func shortSyncVersion(id string) string {
	if len(id) > 7 {
		return id[:7]
	}
	return id
}

func validSyncVersionID(id string) bool {
	if len(id) == 0 || len(id) > 128 {
		return false
	}
	for _, r := range id {
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F') || r == '-' || r == '_' {
			continue
		}
		return false
	}
	return true
}

func syncVersionTime(value string) string {
	if strings.TrimSpace(value) == "" {
		return ""
	}
	if t, err := time.Parse(time.RFC3339, value); err == nil {
		return t.UTC().Format(time.RFC3339)
	}
	return value
}

// syncVersions lists GitHub Gist revisions, or directly lists timestamp-named
// snapshot files/objects through the shared snapshotStore implementation.
func syncVersions(ctx context.Context, cfg SyncConfig) ([]SyncVersion, error) {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return nil, err
	}
	target, err := newSyncTarget(cfg)
	if err != nil {
		return nil, err
	}
	return target.Versions(ctx)
}

// syncVersionContent GETs the encrypted sync file for one GitHub revision or
// WebDAV/S3 snapshot.
func syncVersionContent(ctx context.Context, cfg SyncConfig, version string) ([]byte, error) {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return nil, err
	}
	target, err := newSyncTarget(cfg)
	if err != nil {
		return nil, err
	}
	return target.ReadVersion(ctx, version)
}

// syncRollbackVersion restores the local sessions, keys and AI provider
// selection from one historical revision or snapshot. Pushing the restored
// state is a separate step so a network error never hides that local data was
// restored.
func syncRollbackVersion(ctx context.Context, cfg SyncConfig, version string) (SyncRollbackResult, error) {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return SyncRollbackResult{}, err
	}
	target, err := newSyncTarget(cfg)
	if err != nil {
		return SyncRollbackResult{}, err
	}
	version = strings.TrimSpace(version)
	raw, err := target.ReadVersion(ctx, version)
	if err != nil {
		return SyncRollbackResult{}, err
	}
	plain, err := decryptSyncPayload(raw, cfg.Password)
	if err != nil {
		return SyncRollbackResult{}, err
	}
	var payload SyncPayload
	if err := json.Unmarshal(plain, &payload); err != nil {
		return SyncRollbackResult{}, errors.New("解密后的版本数据无法解析，同步密码可能不匹配。")
	}
	if payload.App != "foxshell" {
		return SyncRollbackResult{}, errors.New("该版本不是 FoxShell 的同步数据。")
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
	if err := saveSessions(sessions); err != nil {
		return SyncRollbackResult{}, err
	}
	if err := saveKeys(keys); err != nil {
		return SyncRollbackResult{}, err
	}
	if err := saveAIConfig(restoredAI); err != nil {
		return SyncRollbackResult{}, err
	}
	return SyncRollbackResult{
		Version:   version,
		ShortID:   target.ShortVersionID(version),
		Sessions:  len(sessions),
		Keys:      len(keys),
		Providers: len(payload.AI.Providers),
		UpdatedAt: payload.UpdatedAt.Format(time.RFC3339),
	}, nil
}

// syncDeleteVersion permanently deletes one snapshot file/object. GitHub Gist
// revisions cannot be deleted through its API, so its target rejects this.
func syncDeleteVersion(ctx context.Context, cfg SyncConfig, version string) error {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return err
	}
	target, err := newSyncTarget(cfg)
	if err != nil {
		return err
	}
	return target.DeleteVersion(ctx, version)
}
