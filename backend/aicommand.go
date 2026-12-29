package backend

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Command execution safety limits. They are variables so tests can shorten
// them without changing production defaults.
var (
	aiCommandConfirmTTL = 60 * time.Second
	// aiCommandTimeoutForTest shortens the timeout in focused tests.
	aiCommandTimeoutForTest time.Duration
)

const (
	aiCommandOutputLimit = 1 << 20 // 1 MiB of captured PTY output per command
	aiAuditMaxRecords    = 200
)

func currentAICommandTimeout() time.Duration {
	if aiCommandTimeoutForTest > 0 {
		return aiCommandTimeoutForTest
	}
	cfg, err := loadAIConfig()
	if err != nil || cfg.CommandTimeoutSeconds <= 0 {
		return time.Duration(DefaultAICommandTimeoutSeconds) * time.Second
	}
	seconds := cfg.CommandTimeoutSeconds
	if seconds > MaxAICommandTimeoutSeconds {
		seconds = MaxAICommandTimeoutSeconds
	}
	return time.Duration(seconds) * time.Second
}

func formatAICommandTimeout(d time.Duration) string {
	if d > 0 && d%time.Second == 0 {
		return fmt.Sprintf("%d 秒", int(d/time.Second))
	}
	return d.String()
}

// ---- One-time confirmation grants -----------------------------------------

type aiConfirmGrant struct {
	commandHash    [32]byte
	tabID          string
	conversationID string
	host           string
	port           int
	username       string
	cwd            string
	expiresAt      time.Time
}

var (
	aiConfirmMu     sync.Mutex
	aiConfirmGrants = map[string]aiConfirmGrant{}
)

// issueAIConfirmGrant records a short-lived, single-use grant bound to the
// exact command, conversation, terminal tab and probed shell environment.
func issueAIConfirmGrant(tabID, conversationID, command, host string, port int, username, cwd string) (string, error) {
	tabID = strings.TrimSpace(tabID)
	conversationID = strings.TrimSpace(conversationID)
	if tabID == "" || conversationID == "" {
		return "", errors.New("缺少会话或终端信息，无法生成命令确认凭证。")
	}
	if strings.TrimSpace(command) == "" {
		return "", errors.New("命令不能为空。")
	}
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("无法生成命令确认凭证：%v", err)
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	now := time.Now()
	aiConfirmMu.Lock()
	defer aiConfirmMu.Unlock()
	for k, g := range aiConfirmGrants {
		if !now.Before(g.expiresAt) {
			delete(aiConfirmGrants, k)
		}
	}
	if len(aiConfirmGrants) >= 1024 {
		return "", errors.New("待确认的命令过多，请稍后再试。")
	}
	aiConfirmGrants[token] = aiConfirmGrant{
		commandHash:    sha256.Sum256([]byte(command)),
		tabID:          tabID,
		conversationID: conversationID,
		host:           host,
		port:           port,
		username:       username,
		cwd:            cwd,
		expiresAt:      now.Add(aiCommandConfirmTTL),
	}
	return token, nil
}

// consumeAIConfirmGrant validates and burns a confirmation grant. A mismatch
// also burns the grant so a stale or tampered token cannot be retried.
func consumeAIConfirmGrant(token, tabID, conversationID, command, host string, port int, username, cwd string) error {
	token = strings.TrimSpace(token)
	if token == "" {
		return errors.New("该命令被判定为高风险，必须经用户确认后才能执行（缺少确认凭证）。")
	}
	aiConfirmMu.Lock()
	defer aiConfirmMu.Unlock()
	g, ok := aiConfirmGrants[token]
	if !ok {
		return errors.New("确认凭证无效或已使用，必须经用户重新确认后才能执行。")
	}
	if !time.Now().Before(g.expiresAt) {
		delete(aiConfirmGrants, token)
		return errors.New("确认凭证已过期，必须经用户重新确认后才能执行。")
	}
	hash := sha256.Sum256([]byte(command))
	if subtle.ConstantTimeCompare(hash[:], g.commandHash[:]) != 1 ||
		g.tabID != tabID || g.conversationID != conversationID ||
		g.host != host || g.port != port || g.username != username || g.cwd != cwd {
		delete(aiConfirmGrants, token)
		return errors.New("确认凭证与当前命令、会话或主机不匹配，必须经用户重新确认后才能执行。")
	}
	delete(aiConfirmGrants, token)
	return nil
}

func revokeAIConfirmGrant(token string) {
	token = strings.TrimSpace(token)
	if token == "" {
		return
	}
	aiConfirmMu.Lock()
	delete(aiConfirmGrants, token)
	aiConfirmMu.Unlock()
}

// invalidateAITabConfirmGrants makes pending confirmations for a reconnecting
// or closing terminal invalid.
func invalidateAITabConfirmGrants(tabID string) {
	tabID = strings.TrimSpace(tabID)
	if tabID == "" {
		return
	}
	aiConfirmMu.Lock()
	for k, g := range aiConfirmGrants {
		if g.tabID == tabID {
			delete(aiConfirmGrants, k)
		}
	}
	aiConfirmMu.Unlock()
}

// ---- Sensitive output redaction -------------------------------------------

var (
	aiPEMPrivateKeyRe = regexp.MustCompile(`(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----`)
	aiAuthSchemeRe    = regexp.MustCompile(`(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+`)
	aiSecretFieldRe   = regexp.MustCompile(`(?i)(["']?(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credential)["']?\s*[:=]\s*["']?)([^\s,;"']+)`)
)

// redactSensitiveOutput masks common secrets before command output or audit
// text is returned to the assistant, persisted, or shown in the UI.
func redactSensitiveOutput(s string) string {
	if s == "" {
		return s
	}
	s = aiPEMPrivateKeyRe.ReplaceAllString(s, "[已脱敏私钥]")
	s = aiAuthSchemeRe.ReplaceAllString(s, "${1} [已脱敏]")
	s = aiSecretFieldRe.ReplaceAllString(s, "${1}[已脱敏]")
	return s
}

// ---- Bounded encrypted command audit --------------------------------------

// AICommandAudit is one local audit record. It intentionally stores no
// command output and redacts sensitive-looking values from commands/errors.
type AICommandAudit struct {
	Time           string `json:"time"`
	TabID          string `json:"tabId"`
	ConversationID string `json:"conversationId"`
	Command        string `json:"command"`
	RiskLevel      string `json:"riskLevel"`
	Confirmed      bool   `json:"confirmed"`
	FullAccess     bool   `json:"fullAccess"`
	ExecutionMode  string `json:"executionMode"`
	ExitCode       int    `json:"exitCode"`
	Stopped        bool   `json:"stopped"`
	Error          string `json:"error,omitempty"`
}

var (
	aiAuditMu      sync.Mutex
	aiAuditRecords []AICommandAudit
	aiAuditLoaded  bool
)

func testAIAuditFile() (string, error) {
	if _, err := testAIConfigFile(); err != nil {
		return "", err
	}
	return filepath.Join(testAIConfigDir, "ai-audit.json"), nil
}

func aiAuditFile() (string, error) {
	return localFilePath("FOXSHELL_AI_AUDIT_FILE", "ai-audit.json", testAIAuditFile)
}

func loadAIAuditLocked() {
	if aiAuditLoaded {
		return
	}
	aiAuditLoaded = true
	file, err := aiAuditFile()
	if err != nil {
		return
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return
	}
	plain, err := openLocalData(data)
	if err != nil {
		return
	}
	var records []AICommandAudit
	if json.Unmarshal(plain, &records) == nil {
		aiAuditRecords = records
	}
}

func saveAIAuditLocked() {
	file, err := aiAuditFile()
	if err != nil {
		return
	}
	raw, err := json.MarshalIndent(aiAuditRecords, "", "  ")
	if err != nil {
		return
	}
	raw = append(raw, '\n')
	sealed, err := sealLocalData(raw)
	if err != nil {
		return
	}
	dir := filepath.Dir(file)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	tmp, err := os.CreateTemp(dir, ".ai-audit-*.tmp")
	if err != nil {
		return
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	if _, err := tmp.Write(sealed); err != nil {
		_ = tmp.Close()
		return
	}
	if err := tmp.Close(); err != nil {
		return
	}
	_ = os.Chmod(tmpName, 0o600)
	_ = os.Rename(tmpName, file)
}

func appendAICommandAudit(rec AICommandAudit) {
	aiAuditMu.Lock()
	defer aiAuditMu.Unlock()
	loadAIAuditLocked()
	if len(aiAuditRecords) >= aiAuditMaxRecords {
		copy(aiAuditRecords, aiAuditRecords[len(aiAuditRecords)-aiAuditMaxRecords+1:])
		aiAuditRecords = aiAuditRecords[:aiAuditMaxRecords-1]
	}
	aiAuditRecords = append(aiAuditRecords, rec)
	saveAIAuditLocked()
}

// aiCommandAuditLog returns a copy of the bounded audit trail.
func aiCommandAuditLog() []AICommandAudit {
	aiAuditMu.Lock()
	defer aiAuditMu.Unlock()
	loadAIAuditLocked()
	out := make([]AICommandAudit, len(aiAuditRecords))
	copy(out, aiAuditRecords)
	return out
}
