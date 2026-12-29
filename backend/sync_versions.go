package backend

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const (
	syncVersionPageDefaultLimit = 10
	syncVersionPageMaxLimit     = 100
)

// SyncVersionPage is one page of version history. NextCursor is empty when
// there are no older versions left; otherwise pass it back to fetch the next
// page.
type SyncVersionPage struct {
	Versions   []SyncVersion `json:"versions"`
	NextCursor string        `json:"nextCursor"`
}

func normalizeSyncVersionLimit(limit int) int {
	if limit <= 0 {
		return syncVersionPageDefaultLimit
	}
	if limit > syncVersionPageMaxLimit {
		return syncVersionPageMaxLimit
	}
	return limit
}

// SyncRestoreScope selects which categories a local restore replaces. It is
// passed explicitly per restore action and is independent of SyncConfig.Scope.
type SyncRestoreScope struct {
	Sessions bool `json:"sessions"`
	Keys     bool `json:"keys"`
	Models   bool `json:"models"`
}

func normalizeRestoreScope(s *SyncRestoreScope) SyncRestoreScope {
	if s == nil {
		return SyncRestoreScope{Sessions: true, Keys: true, Models: true}
	}
	return *s
}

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

// syncVersionsPage returns one page of version history starting after cursor.
// An empty cursor starts at the newest version.
func syncVersionsPage(ctx context.Context, cfg SyncConfig, cursor string, limit int) (SyncVersionPage, error) {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return SyncVersionPage{}, err
	}
	target, err := newSyncTarget(cfg)
	if err != nil {
		return SyncVersionPage{}, err
	}
	return target.VersionPage(ctx, strings.TrimSpace(cursor), normalizeSyncVersionLimit(limit))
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

// syncRollbackVersion restores selected local categories from one historical
// revision or snapshot. A nil scope restores all three; pushing the restored
// state is never part of this function.
func syncRollbackVersion(ctx context.Context, cfg SyncConfig, version string, scope *SyncRestoreScope) (SyncRollbackResult, error) {
	restore := normalizeRestoreScope(scope)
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
	if restore.Sessions {
		if err := saveSessions(sessions); err != nil {
			return SyncRollbackResult{}, err
		}
	}
	if restore.Keys {
		if err := saveKeys(keys); err != nil {
			return SyncRollbackResult{}, err
		}
	}
	if restore.Models {
		if err := saveAIConfig(restoredAI); err != nil {
			return SyncRollbackResult{}, err
		}
	}
	out := SyncRollbackResult{
		Version:   version,
		ShortID:   target.ShortVersionID(version),
		UpdatedAt: payload.UpdatedAt.Format(time.RFC3339),
	}
	if restore.Sessions {
		out.Sessions = len(sessions)
	}
	if restore.Keys {
		out.Keys = len(keys)
	}
	if restore.Models {
		out.Providers = len(payload.AI.Providers)
	}
	return out, nil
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
