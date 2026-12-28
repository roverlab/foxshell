// Cloud sync over GitHub Gists, WebDAV directories or S3 buckets. The payload
// (sessions, keys, AI provider config) is encrypted with AES-256-GCM under a
// scrypt key derived from the sync password. The destination, credentials and
// (optionally, when the user chooses to remember it) the sync password persist
// locally in sync.json (mode 0600, next to the other config files); the
// encrypted cloud copy never carries the password. GitLab sync was removed;
// legacy GitLab configs are ignored.
package backend

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
	"golang.org/x/crypto/scrypt"
)

// Supported cloud sync services.
const (
	SyncGitHub = "github"
	SyncWebDAV = "webdav"
	SyncS3     = "s3"
)

// syncFileName is the single Gist file this app owns.
const syncFileName = "foxshell-sync.json"

// SyncConfig is the locally persisted sync destination. The token and the
// optional remembered sync password stay on this machine in sync.json.
type SyncConfig struct {
	// Provider is "github" (default) or "webdav".
	Provider string `json:"provider,omitempty"`
	Token    string `json:"token"`
	// GistId is the GitHub Gist id. Empty until the first push creates one.
	GistId string `json:"gistId"`
	// BaseURL overrides the GitHub API endpoint (GitHub Enterprise or tests).
	BaseURL string `json:"baseUrl,omitempty"`
	// WebDAVURL is the writable WebDAV directory URL; independent from the
	// GitHub API override above so switching providers never mixes endpoints.
	WebDAVURL string `json:"webdavUrl,omitempty"`
	// WebDAVUsername and WebDAVPassword are HTTP Basic credentials for WebDAV.
	// They stay local in the encrypted sync.json and are never uploaded.
	WebDAVUsername string `json:"webdavUsername,omitempty"`
	WebDAVPassword string `json:"webdavPassword,omitempty"`
	// S3 settings target S3-compatible object storage through path-style
	// requests and AWS Signature Version 4. The prefix is an optional object
	// key prefix; every snapshot is still a separate timestamp-named object.
	S3Endpoint  string `json:"s3Endpoint,omitempty"`
	S3Region    string `json:"s3Region,omitempty"`
	S3Bucket    string `json:"s3Bucket,omitempty"`
	S3Prefix    string `json:"s3Prefix,omitempty"`
	S3AccessKey string `json:"s3AccessKey,omitempty"`
	S3SecretKey string `json:"s3SecretKey,omitempty"`
	// Password is the optionally remembered sync password used to derive the
	// encryption key. It is stored only in this local 0600 file so the title
	// bar's quick sync can run without asking again; empty means ask each time.
	Password string `json:"password,omitempty"`
	// SkipMerge makes pushes overwrite the cloud copy with the latest local
	// snapshot directly. The default is to merge the cloud copy locally first.
	SkipMerge bool `json:"skipMerge,omitempty"`
	// Scope selects which categories take part in sync. Nil means all three.
	Scope *SyncScope `json:"scope,omitempty"`
}

// SyncScope selects the categories carried by a sync operation.
type SyncScope struct {
	Sessions bool `json:"sessions"`
	Keys     bool `json:"keys"`
	Models   bool `json:"models"`
}

func normalizeSyncScope(s *SyncScope) SyncScope {
	if s == nil {
		return SyncScope{Sessions: true, Keys: true, Models: true}
	}
	return SyncScope{Sessions: s.Sessions, Keys: s.Keys, Models: s.Models}
}

func (c SyncConfig) scope() SyncScope {
	return normalizeSyncScope(c.Scope)
}

// filterSyncPayload clears the categories excluded by scope before upload or
// comparison, so excluded local data is never uploaded and never counts as a
// difference for conditional push.
func filterSyncPayload(payload SyncPayload, scope SyncScope) SyncPayload {
	if !scope.Sessions {
		payload.Sessions = []Session{}
	}
	if !scope.Keys {
		payload.Keys = []SSHKey{}
	}
	if !scope.Models {
		payload.AI.Providers = []AIProvider{}
		payload.AI.ChatProvider = ""
		payload.AI.ChatModel = ""
	}
	return payload
}

// SyncPayload is the encrypted body: a snapshot of everything worth carrying
// between machines.
type SyncPayload struct {
	App        string    `json:"app"`
	AppVersion string    `json:"appVersion"`
	DeviceName string    `json:"deviceName"`
	Platform   string    `json:"platform"`
	Version    int       `json:"version"`
	UpdatedAt  time.Time `json:"updatedAt"`
	Sessions   []Session `json:"sessions"`
	Keys       []SSHKey  `json:"keys"`
	// AI carries the providers and chat provider/model choice; device-local
	// safety settings (max steps, blacklist, hazards) stay out of the sync.
	AI AIConfig `json:"ai"`
}

// SyncPushResult reports what one push uploaded. Unchanged is true when the
// conditional push found the cloud copy already carries the same synced
// configuration, so no new Gist revision or snapshot file was written.
type SyncPushResult struct {
	GistId    string `json:"gistId"`
	VersionId string `json:"versionId,omitempty"`
	Sessions  int    `json:"sessions"`
	Keys      int    `json:"keys"`
	Providers int    `json:"providers"`
	UpdatedAt string `json:"updatedAt"`
	Unchanged bool   `json:"unchanged,omitempty"`
}

// SyncPullResult reports what one pull merged into the local stores.
type SyncPullResult struct {
	GistId           string `json:"gistId"`
	VersionId        string `json:"versionId,omitempty"`
	SessionsNew      int    `json:"sessionsNew"`
	SessionsUpdated  int    `json:"sessionsUpdated"`
	KeysNew          int    `json:"keysNew"`
	KeysUpdated      int    `json:"keysUpdated"`
	ProvidersNew     int    `json:"providersNew"`
	ProvidersUpdated int    `json:"providersUpdated"`
	UpdatedAt        string `json:"updatedAt"`
}

var (
	syncConfigMu sync.Mutex

	testSyncOnce sync.Once
	testSyncDir  string
	testSyncErr  error
)

func testSyncFile() (string, error) {
	testSyncOnce.Do(func() {
		dir, err := os.MkdirTemp("", "foxshell-test-sync-")
		if err != nil {
			testSyncErr = err
			return
		}
		testSyncDir = dir
	})
	if testSyncErr != nil {
		return "", testSyncErr
	}
	return filepath.Join(testSyncDir, "sync.json"), nil
}

// syncFile mirrors sessionsFile: FOXSHELL_SYNC_FILE overrides the location and
// test binaries get an isolated temporary path.
func syncFile() (string, error) {
	return localFilePath("FOXSHELL_SYNC_FILE", "sync.json", testSyncFile)
}

func defaultSyncConfig() SyncConfig {
	return SyncConfig{Provider: SyncGitHub}
}

func normalizeSyncConfig(cfg SyncConfig) (SyncConfig, error) {
	cfg.Provider = strings.ToLower(strings.TrimSpace(cfg.Provider))
	if cfg.Provider == "" {
		cfg.Provider = SyncGitHub
	}
	if cfg.Provider != SyncGitHub && cfg.Provider != SyncWebDAV && cfg.Provider != SyncS3 {
		return SyncConfig{}, fmt.Errorf("不支持的同步方式：%s。", cfg.Provider)
	}
	cfg.Token = strings.TrimSpace(cfg.Token)
	cfg.GistId = strings.TrimSpace(cfg.GistId)
	cfg.BaseURL = strings.TrimSpace(cfg.BaseURL)
	cfg.WebDAVURL = strings.TrimSpace(cfg.WebDAVURL)
	cfg.WebDAVUsername = strings.TrimSpace(cfg.WebDAVUsername)
	cfg.S3Endpoint = strings.TrimSpace(cfg.S3Endpoint)
	cfg.S3Region = strings.TrimSpace(cfg.S3Region)
	cfg.S3Bucket = strings.TrimSpace(cfg.S3Bucket)
	cfg.S3Prefix = strings.TrimSpace(cfg.S3Prefix)
	cfg.S3AccessKey = strings.TrimSpace(cfg.S3AccessKey)
	return cfg, nil
}

func loadSyncConfig() (SyncConfig, error) {
	syncConfigMu.Lock()
	defer syncConfigMu.Unlock()
	file, err := syncFile()
	if err != nil {
		return defaultSyncConfig(), err
	}
	data, err := os.ReadFile(file)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return defaultSyncConfig(), nil
		}
		return defaultSyncConfig(), fmt.Errorf("无法读取同步配置 %s：%v", file, err)
	}
	data, err = openLocalData(data)
	if err != nil {
		return defaultSyncConfig(), fmt.Errorf("同步配置 %s：%v", file, err)
	}
	// GitLab sync has been removed. Never reinterpret a saved GitLab token or
	// Snippet ID as GitHub credentials; drop the retired configuration instead.
	var legacy struct {
		Provider string `json:"provider"`
	}
	if err := json.Unmarshal(data, &legacy); err != nil {
		return defaultSyncConfig(), fmt.Errorf("同步配置格式错误：%v", err)
	}
	retired := strings.ToLower(strings.TrimSpace(legacy.Provider))
	if retired != "" && retired != SyncGitHub && retired != SyncWebDAV && retired != SyncS3 {
		return defaultSyncConfig(), nil
	}
	var cfg SyncConfig
	if err := json.Unmarshal(data, &cfg); err != nil {
		return defaultSyncConfig(), fmt.Errorf("同步配置格式错误：%v", err)
	}
	cfg, err = normalizeSyncConfig(cfg)
	if err != nil {
		return defaultSyncConfig(), nil
	}
	return cfg, nil
}

func saveSyncConfig(cfg SyncConfig) error {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	data, err = sealLocalData(data)
	if err != nil {
		return fmt.Errorf("无法加密同步配置：%v", err)
	}
	syncConfigMu.Lock()
	defer syncConfigMu.Unlock()
	file, err := syncFile()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return fmt.Errorf("无法创建同步配置目录：%v", err)
	}
	if err := os.WriteFile(file, data, 0o600); err != nil {
		return fmt.Errorf("无法写入同步配置：%v", err)
	}
	return nil
}

// ---- Encryption -----------------------------------------------------------

// syncEnvelope is what actually lands in the gist: a small plaintext wrapper
// identifying the app and format, with the AES-256-GCM ciphertext inside.
type syncEnvelope struct {
	App        string `json:"app"`
	AppVersion string `json:"appVersion"`
	DeviceName string `json:"deviceName"`
	Platform   string `json:"platform"`
	Format     int    `json:"format"`
	KDF        string `json:"kdf"`
	Salt       string `json:"salt"`
	Nonce      string `json:"nonce"`
	Data       string `json:"data"`
}

const (
	syncFormat       = 1
	syncKDFName      = "scrypt"
	syncScryptN      = 32768
	syncScryptR      = 8
	syncScryptP      = 1
	syncScryptKeyLen = 32
)

// syncDeviceMetadata identifies the app build and device that produced a sync
// snapshot. The values are stored both in the readable envelope and encrypted
// payload of foxshell-sync.json.
func syncDeviceMetadata() (version, deviceName, platform string) {
	deviceName, err := os.Hostname()
	deviceName = strings.TrimSpace(deviceName)
	if err != nil || deviceName == "" {
		deviceName = "unknown"
	}
	platform = strings.TrimSpace(runtime.GOOS)
	if platform == "" {
		platform = "unknown"
	}
	return AppVersion, deviceName, platform
}

func deriveSyncKey(password string, salt []byte) ([]byte, error) {
	key, err := scrypt.Key([]byte(password), salt, syncScryptN, syncScryptR, syncScryptP, syncScryptKeyLen)
	if err != nil {
		return nil, fmt.Errorf("无法从同步密码派生密钥：%v", err)
	}
	return key, nil
}

func encryptSyncPayload(plain []byte, password string) ([]byte, error) {
	if strings.TrimSpace(password) == "" {
		return nil, errors.New("请填写同步密码。")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	key, err := deriveSyncKey(password, salt)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	env := syncEnvelope{
		App:    "foxshell",
		Format: syncFormat,
		KDF:    syncKDFName,
		Salt:   base64.StdEncoding.EncodeToString(salt),
		Nonce:  base64.StdEncoding.EncodeToString(nonce),
		Data:   base64.StdEncoding.EncodeToString(gcm.Seal(nil, nonce, plain, nil)),
	}
	env.AppVersion, env.DeviceName, env.Platform = syncDeviceMetadata()
	return json.Marshal(env)
}

func decryptSyncPayload(data []byte, password string) ([]byte, error) {
	var env syncEnvelope
	if err := json.Unmarshal(data, &env); err != nil {
		return nil, errors.New("同步内容不是 FoxShell 的加密数据。")
	}
	if env.App != "foxshell" || env.Format != syncFormat {
		return nil, errors.New("同步内容版本不受支持，请更新应用后再试。")
	}
	salt, err := base64.StdEncoding.DecodeString(env.Salt)
	if err != nil || len(salt) == 0 {
		return nil, errors.New("同步内容已损坏（盐值无效）。")
	}
	nonce, err := base64.StdEncoding.DecodeString(env.Nonce)
	if err != nil {
		return nil, errors.New("同步内容已损坏（随机数无效）。")
	}
	cipherText, err := base64.StdEncoding.DecodeString(env.Data)
	if err != nil {
		return nil, errors.New("同步内容已损坏（密文无效）。")
	}
	key, err := deriveSyncKey(password, salt)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plain, err := gcm.Open(nil, nonce, cipherText, nil)
	if err != nil {
		return nil, errors.New("解密失败：同步密码错误，或数据已被改动。")
	}
	return plain, nil
}

// ---- Cloud API ------------------------------------------------------------

// syncAPIBase resolves the GitHub API root. An explicit baseURL overrides the
// default for GitHub Enterprise and tests pointing at a local stub server.
func syncAPIBase(baseURL string) (string, error) {
	base := strings.TrimSpace(baseURL)
	if base == "" {
		return "https://api.github.com", nil
	}
	if !strings.Contains(base, "://") {
		base = "https://" + base
	}
	return strings.TrimRight(base, "/"), nil
}

func syncAuthHeaders(token string) (map[string]string, error) {
	if strings.TrimSpace(token) == "" {
		return nil, errors.New("请填写访问令牌（personal access token）。")
	}
	return map[string]string{
		"Authorization": "Bearer " + token,
		"Accept":        "application/vnd.github+json",
	}, nil
}

// syncHTTP describes a cloud API response for the Chinese error messages.
func syncHTTPError(status int, body []byte) error {
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return errors.New("访问令牌无效或权限不足，请检查令牌及其授权范围（GitHub 需要 gist 权限）。")
	case http.StatusNotFound:
		return errors.New("找不到对应的 Gist，请检查 Gist ID 是否正确。")
	}
	detail := strings.TrimSpace(string(body))
	if len(detail) > 200 {
		detail = detail[:200]
	}
	return fmt.Errorf("同步服务返回 %d：%s", status, detail)
}

func syncDo(method, url string, headers map[string]string, body []byte) ([]byte, error) {
	req, err := http.NewRequest(method, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("无法连接同步服务：%v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, fmt.Errorf("读取同步服务响应失败：%v", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, syncHTTPError(resp.StatusCode, data)
	}
	return data, nil
}

// syncTestToken checks that the token authenticates against GitHub.
func syncTestToken(baseURL, token string) error {
	base, err := syncAPIBase(baseURL)
	if err != nil {
		return err
	}
	headers, err := syncAuthHeaders(token)
	if err != nil {
		return err
	}
	_, err = syncDo(http.MethodGet, base+"/user", headers, nil)
	return err
}

type gistFileBody struct {
	Content string `json:"content"`
}

type gistRequest struct {
	Description string                  `json:"description"`
	Public      bool                    `json:"public"`
	Files       map[string]gistFileBody `json:"files,omitempty"`
}

type gistResponse struct {
	ID        string `json:"id"`
	Truncated bool   `json:"truncated"`
	Files     map[string]struct {
		Content   string `json:"content"`
		Truncated bool   `json:"truncated"`
	} `json:"files"`
}

func gistWrite(baseURL, token, gistID, content string) (string, error) {
	base, err := syncAPIBase(baseURL)
	if err != nil {
		return "", err
	}
	headers, err := syncAuthHeaders(token)
	if err != nil {
		return "", err
	}
	if gistID == "" {
		data, err := syncDo(http.MethodPost, base+"/gists", headers, mustJSON(gistRequest{
			Description: "FoxShell 同步（加密）",
			Files:       map[string]gistFileBody{syncFileName: {Content: content}},
		}))
		if err != nil {
			return "", err
		}
		var out gistResponse
		if err := json.Unmarshal(data, &out); err != nil || out.ID == "" {
			return "", errors.New("创建 Gist 失败：服务响应无法解析。")
		}
		return out.ID, nil
	}
	if _, err := syncDo(http.MethodPatch, base+"/gists/"+gistID, headers, mustJSON(gistRequest{
		Files: map[string]gistFileBody{syncFileName: {Content: content}},
	})); err != nil {
		return "", err
	}
	return gistID, nil
}

func gistRead(baseURL, token, gistID string) ([]byte, error) {
	if strings.TrimSpace(gistID) == "" {
		return nil, errors.New("还没有同步目标：请先上传一次以创建 Gist，或填写已有的 ID。")
	}
	base, err := syncAPIBase(baseURL)
	if err != nil {
		return nil, err
	}
	headers, err := syncAuthHeaders(token)
	if err != nil {
		return nil, err
	}
	data, err := syncDo(http.MethodGet, base+"/gists/"+gistID, headers, nil)
	if err != nil {
		return nil, err
	}
	var out gistResponse
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, errors.New("读取 Gist 失败：服务响应无法解析。")
	}
	f, ok := out.Files[syncFileName]
	if !ok {
		return nil, fmt.Errorf("Gist 中没有 %s 文件，请确认这是 FoxShell 的同步 Gist。", syncFileName)
	}
	if f.Truncated || out.Truncated {
		return nil, errors.New("Gist 内容过大被截断，无法同步。")
	}
	return []byte(f.Content), nil
}

func mustJSON(v any) []byte {
	data, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return data
}

// ---- Sync entry points ----------------------------------------------------

// collectSyncPayload snapshots the current local stores.
func collectSyncPayload() (SyncPayload, error) {
	sessions, err := loadSessions()
	if err != nil {
		return SyncPayload{}, err
	}
	keys, err := loadKeys()
	if err != nil {
		return SyncPayload{}, err
	}
	ai, err := loadAIConfig()
	if err != nil {
		return SyncPayload{}, err
	}
	if sessions == nil {
		sessions = []Session{}
	}
	if keys == nil {
		keys = []SSHKey{}
	}
	version, deviceName, platform := syncDeviceMetadata()
	return SyncPayload{
		App:        "foxshell",
		AppVersion: version,
		DeviceName: deviceName,
		Platform:   platform,
		Version:    syncFormat,
		UpdatedAt:  time.Now().UTC(),
		Sessions:   sessions,
		Keys:       keys,
		AI:         ai,
	}, nil
}

// syncTestConnection verifies the configured sync target: GitHub token,
// WebDAV directory access or S3 bucket access. The context argument makes the
// binding async (a promise in TSX) so the UI never blocks on the network.
func syncTestConnection(ctx context.Context, cfg SyncConfig) error {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return err
	}
	target, err := newSyncTarget(cfg)
	if err != nil {
		return err
	}
	return target.Test(ctx)
}

// syncComparableConfig is the canonical form of only the configuration that
// actually participates in sync. Snapshot metadata (UpdatedAt, appVersion,
// deviceName, platform) and device-local AI safety settings are deliberately
// absent, and the top-level lists are sorted by each serialized item so
// order-only differences left by merging on another device do not trigger an
// upload.
type syncComparableConfig struct {
	Sessions     []string `json:"sessions"`
	Keys         []string `json:"keys"`
	Providers    []string `json:"providers"`
	ChatProvider string   `json:"chatProvider"`
	ChatModel    string   `json:"chatModel"`
}

func canonicalSyncItems[T any](items []T) ([]string, error) {
	out := make([]string, 0, len(items))
	for _, item := range items {
		data, err := json.Marshal(item)
		if err != nil {
			return nil, err
		}
		out = append(out, string(data))
	}
	sort.Strings(out)
	return out, nil
}

// syncConfigFingerprint reduces a payload to a deterministic string covering
// exactly the synced configuration: sessions, keys, AI providers and the
// selected chat provider/model. Two payloads are the same configuration when
// their fingerprints match.
func syncConfigFingerprint(payload SyncPayload) (string, error) {
	clean, _ := sanitizeSyncPayload(payload)
	sessions, err := canonicalSyncItems(clean.Sessions)
	if err != nil {
		return "", err
	}
	keys, err := canonicalSyncItems(clean.Keys)
	if err != nil {
		return "", err
	}
	providers, err := canonicalSyncItems(clean.AI.Providers)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(syncComparableConfig{
		Sessions:     sessions,
		Keys:         keys,
		Providers:    providers,
		ChatProvider: clean.AI.ChatProvider,
		ChatModel:    clean.AI.ChatModel,
	})
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func sameSyncConfig(local, remote SyncPayload) bool {
	localFP, err := syncConfigFingerprint(local)
	if err != nil {
		return false
	}
	remoteFP, err := syncConfigFingerprint(remote)
	if err != nil {
		return false
	}
	return localFP == remoteFP
}

// latestSyncConfig returns the decrypted newest cloud payload when it can be
// compared with local. Any read, decryption or parsing problem reports false
// so the caller falls back to uploading; only a positively confirmed match may
// skip a write.
func latestSyncConfig(ctx context.Context, target syncTarget, cfg SyncConfig, local SyncPayload) (syncPullSource, SyncPayload, bool) {
	if cfg.Provider == SyncGitHub && strings.TrimSpace(cfg.GistId) == "" {
		return syncPullSource{}, SyncPayload{}, false
	}
	source, err := target.ReadLatest(ctx)
	if err != nil || source.Empty {
		return syncPullSource{}, SyncPayload{}, false
	}
	plain, err := decryptSyncPayload(source.Data, cfg.Password)
	if err != nil {
		return syncPullSource{}, SyncPayload{}, false
	}
	var remote SyncPayload
	if err := json.Unmarshal(plain, &remote); err != nil {
		return syncPullSource{}, SyncPayload{}, false
	}
	remote, _ = sanitizeSyncPayload(remote)
	if !sameSyncConfig(local, remote) {
		return syncPullSource{}, SyncPayload{}, false
	}
	return source, remote, true
}

func uploadSyncPayload(ctx context.Context, cfg SyncConfig, target syncTarget, payload SyncPayload) (SyncPushResult, error) {
	plain, err := json.Marshal(payload)
	if err != nil {
		return SyncPushResult{}, err
	}
	enc, err := encryptSyncPayload(plain, cfg.Password)
	if err != nil {
		return SyncPushResult{}, err
	}
	out := SyncPushResult{
		Sessions:  len(payload.Sessions),
		Keys:      len(payload.Keys),
		Providers: len(payload.AI.Providers),
		UpdatedAt: payload.UpdatedAt.Format(time.RFC3339),
	}
	ref, err := target.PutSnapshot(ctx, enc)
	if err != nil {
		return SyncPushResult{}, err
	}
	out.GistId = ref.GistId
	out.VersionId = ref.VersionId
	return out, nil
}

// syncPush encrypts the current snapshot under the sync password and writes
// it through the provider-neutral target: update the Gist, or create a new
// timestamp-named file/object on WebDAV/S3. It always uploads and is used by
// explicit actions such as 「立即上传」 and version rollback.
func syncPush(ctx context.Context, cfg SyncConfig) (SyncPushResult, error) {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return SyncPushResult{}, err
	}
	payload, err := collectSyncPayload()
	if err != nil {
		return SyncPushResult{}, err
	}
	payload = filterSyncPayload(payload, cfg.scope())
	target, err := newSyncTarget(cfg)
	if err != nil {
		return SyncPushResult{}, err
	}
	return uploadSyncPayload(ctx, cfg, target, payload)
}

// syncPushIfChanged is the homepage quick-sync variant: when the newest cloud
// payload carries the same synced configuration as local, nothing is uploaded
// and Unchanged is reported. The comparison ignores UpdatedAt, app/device
// metadata, device-local AI safety settings and top-level list order. Any
// failure while reading or decrypting the cloud copy falls back to a normal
// upload, so a skip only happens after an exact match is confirmed.
func syncPushIfChanged(ctx context.Context, cfg SyncConfig) (SyncPushResult, error) {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return SyncPushResult{}, err
	}
	payload, err := collectSyncPayload()
	if err != nil {
		return SyncPushResult{}, err
	}
	payload = filterSyncPayload(payload, cfg.scope())
	target, err := newSyncTarget(cfg)
	if err != nil {
		return SyncPushResult{}, err
	}
	if source, remote, ok := latestSyncConfig(ctx, target, cfg, payload); ok {
		updatedAt := remote.UpdatedAt
		if updatedAt.IsZero() {
			updatedAt = payload.UpdatedAt
		}
		return SyncPushResult{
			GistId:    source.GistId,
			VersionId: source.VersionId,
			Sessions:  len(payload.Sessions),
			Keys:      len(payload.Keys),
			Providers: len(payload.AI.Providers),
			UpdatedAt: updatedAt.Format(time.RFC3339),
			Unchanged: true,
		}, nil
	}
	return uploadSyncPayload(ctx, cfg, target, payload)
}

// mergeSyncSessions merges remote sessions into the local list by id: remote
// wins for shared ids, local-only entries survive.
func mergeSyncSessions(local, remote []Session) (merged []Session, added, updated int) {
	index := map[string]int{}
	for i, s := range local {
		if s.ID != "" {
			index[s.ID] = i
		}
	}
	merged = append([]Session{}, local...)
	for _, r := range remote {
		if r.ID == "" || r.Name == "" {
			continue
		}
		if i, ok := index[r.ID]; ok {
			merged[i] = r
			updated++
		} else {
			merged = append(merged, r)
			index[r.ID] = len(merged) - 1
			added++
		}
	}
	return merged, added, updated
}

// mergeSyncKeys merges remote key entries by id, same rules as sessions.
func mergeSyncKeys(local, remote []SSHKey) (merged []SSHKey, added, updated int) {
	index := map[string]int{}
	for i, k := range local {
		if k.ID != "" {
			index[k.ID] = i
		}
	}
	merged = append([]SSHKey{}, local...)
	for _, r := range remote {
		if r.ID == "" || r.PrivateKey == "" {
			continue
		}
		if i, ok := index[r.ID]; ok {
			merged[i] = r
			updated++
		} else {
			merged = append(merged, r)
			index[r.ID] = len(merged) - 1
			added++
		}
	}
	return merged, added, updated
}

// syncPull reads the current Gist or the newest WebDAV snapshot, decrypts it
// with the sync password and merges the payload into the local stores (remote
// wins per id, local-only entries are kept).
func syncPull(ctx context.Context, cfg SyncConfig) (SyncPullResult, error) {
	cfg, err := normalizeSyncConfig(cfg)
	if err != nil {
		return SyncPullResult{}, err
	}
	target, err := newSyncTarget(cfg)
	if err != nil {
		return SyncPullResult{}, err
	}
	source, err := target.ReadLatest(ctx)
	if err != nil {
		return SyncPullResult{}, err
	}
	if source.Empty {
		// An empty WebDAV directory / S3 prefix is a valid "nothing to pull
		// yet" state so default merge-before-push can proceed with the first
		// upload.
		return SyncPullResult{}, nil
	}
	raw := source.Data
	plain, err := decryptSyncPayload(raw, cfg.Password)
	if err != nil {
		return SyncPullResult{}, err
	}
	var payload SyncPayload
	if err := json.Unmarshal(plain, &payload); err != nil {
		return SyncPullResult{}, errors.New("解密后的数据无法解析，同步密码可能不匹配。")
	}
	payload, _ = sanitizeSyncPayload(payload)
	payload = filterSyncPayload(payload, cfg.scope())

	localSessions, err := loadSessions()
	if err != nil {
		return SyncPullResult{}, err
	}
	localKeys, err := loadKeys()
	if err != nil {
		return SyncPullResult{}, err
	}
	localAI, err := loadAIConfig()
	if err != nil {
		return SyncPullResult{}, err
	}

	mergedSessions, sNew, sUpd := mergeSyncSessions(localSessions, payload.Sessions)
	mergedKeys, kNew, kUpd := mergeSyncKeys(localKeys, payload.Keys)
	mergedAI, pNew, pUpd := mergeSyncAIConfig(localAI, payload.AI)

	if err := saveSessions(mergedSessions); err != nil {
		return SyncPullResult{}, err
	}
	if err := saveKeys(mergedKeys); err != nil {
		return SyncPullResult{}, err
	}
	if err := saveAIConfig(mergedAI); err != nil {
		return SyncPullResult{}, err
	}
	return SyncPullResult{
		GistId:           source.GistId,
		VersionId:        source.VersionId,
		SessionsNew:      sNew,
		SessionsUpdated:  sUpd,
		KeysNew:          kNew,
		KeysUpdated:      kUpd,
		ProvidersNew:     pNew,
		ProvidersUpdated: pUpd,
		UpdatedAt:        payload.UpdatedAt.Format(time.RFC3339),
	}, nil
}

// mergeSyncAIConfig merges remote providers by id into the local config and
// adopts the remote chat provider/model only when they still resolve after
// the merge. Device-local safety settings are never touched.
func mergeSyncAIConfig(local, remote AIConfig) (merged AIConfig, added, updated int) {
	index := map[string]int{}
	for i, p := range local.Providers {
		if p.ID != "" {
			index[p.ID] = i
		}
	}
	providers := append([]AIProvider{}, local.Providers...)
	for _, r := range remote.Providers {
		if r.ID == "" {
			continue
		}
		if i, ok := index[r.ID]; ok {
			providers[i] = r
			updated++
		} else {
			providers = append(providers, r)
			index[r.ID] = len(providers) - 1
			added++
		}
	}
	merged = local
	merged.Providers = providers
	// Adopt the remote chat selection only when the remote actually had one;
	// an empty remote never clears the local choice. normalizeAIConfig
	// clears pairs that no longer resolve after the merge.
	if remote.ChatProvider != "" {
		merged.ChatProvider = remote.ChatProvider
		merged.ChatModel = remote.ChatModel
	}
	merged = normalizeAIConfig(merged)
	return merged, added, updated
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"loadSyncConfig":      loadSyncConfig,
		"saveSyncConfig":      saveSyncConfig,
		"syncTestConnection":  syncTestConnection,
		"syncPush":            syncPush,
		"syncPushIfChanged":   syncPushIfChanged,
		"syncPull":            syncPull,
		"syncVersions":        syncVersions,
		"syncRollbackVersion": func(ctx context.Context, cfg SyncConfig, version string, scope *SyncRestoreScope) (SyncRollbackResult, error) {
			return syncRollbackVersion(ctx, cfg, version, scope)
		},
		"syncDeleteVersion":   syncDeleteVersion,
	})
}
