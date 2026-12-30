package backend

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// ---- Configuration ---------------------------------------------------------

// AIModel is one selectable model of an OpenAI-compatible provider. Manual
// models are added by the user when probing fails or misses a model.
type AIModel struct {
	ID     string
	Name   string
	Manual bool
}

// AIProvider is one OpenAI-compatible provider entry with the models the
// user has added to it (probed candidates are added on selection).
type AIProvider struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	BaseURL  string    `json:"baseURL"`
	APIToken string    `json:"apiToken"`
	Models   []AIModel `json:"models"`
}

// DefaultAIMaxSteps is the default limit of automatic tool-call rounds in
// one conversation turn.
const DefaultAIMaxSteps = 20

const (
	// DefaultAICommandTimeoutSeconds is the default per-command execution timeout.
	DefaultAICommandTimeoutSeconds = 60
	// MaxAICommandTimeoutSeconds is the upper bound accepted from settings.
	MaxAICommandTimeoutSeconds = 3600
)

// AIConfig is the locally persisted AI configuration: the configured
// providers plus the provider/model chosen for chatting in the AI panel, and
// the command execution / safety settings.
type AIConfig struct {
	Providers    []AIProvider `json:"providers"`
	ChatProvider string       `json:"chatProviderId"`
	ChatModel    string       `json:"chatModel"`
	// MaxSteps limits consecutive tool-call rounds in one turn.
	MaxSteps int `json:"maxSteps"`
	// CommandTimeoutSeconds limits how long one shell command may run.
	CommandTimeoutSeconds int `json:"commandTimeoutSeconds"`
	// Blacklist lists command names (or path.Match patterns) that always
	// require manual confirmation. Empty means no blacklist entries.
	Blacklist []string `json:"blacklist"`
	// ExecutionMode is the default execution mode for new conversations:
	// "ask" (confirm every command), "auto" (local risk rules) or "full".
	ExecutionMode string `json:"executionMode"`
}

const (
	AIExecutionModeAsk  = "ask"
	AIExecutionModeAuto = "auto"
	AIExecutionModeFull = "full"
)

func normalizeAIExecutionMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case AIExecutionModeAsk:
		return AIExecutionModeAsk
	case AIExecutionModeFull:
		return AIExecutionModeFull
	default:
		return AIExecutionModeAuto
	}
}

// AIShellEnv describes the shell environment the assistant is attached to.
type AIShellEnv struct {
	Connected bool
	Host      string
	Port      int
	Username  string
	OS        string
	Shell     string
	Cwd       string
	Error     string
}

// AIToolCall is one function call requested by the model.
type AIToolCall struct {
	Id        string
	Name      string
	Arguments string
}

// AIChatMessage is one message in the OpenAI chat conversation. ToolCalls is
// set on assistant messages that request tools, ToolCallId on tool results.
type AIChatMessage struct {
	Role       string
	Content    string
	ToolCallId string
	ToolName   string
	ToolCalls  []AIToolCall
}

// AIUsage is the token accounting one completion round reports. CachedTokens
// is the prompt portion the provider served from its prompt cache (OpenAI's
// prompt_tokens_details.cached_tokens); providers that omit the detail leave
// it at zero, which the status bar renders as "无缓存数据" rather than 0%.
// SystemPromptTokens and ToolDefinitionTokens are local estimates of the
// overhead included in PromptTokens (the provider count already covers them).
// PromptEstimated/CompletionEstimated mark counts filled in locally because
// the provider omitted that part of usage.
type AIUsage struct {
	PromptTokens         int
	CompletionTokens     int
	CachedTokens         int
	SystemPromptTokens   int
	ToolDefinitionTokens int
	PromptEstimated      bool
	CompletionEstimated  bool
}

// AICompletion is the final result of one streamed chat completion round.
type AICompletion struct {
	Content      string
	ToolCalls    []AIToolCall
	FinishReason string
	Usage        AIUsage
}

// AIExecResult is the outcome of one shell command executed over the active
// terminal's SSH connection.
type AIExecResult struct {
	Command  string
	Output   string
	ExitCode int
	Stopped  bool
	Cwd      string
}

var (
	aiConfigMu sync.Mutex

	testAIConfigOnce sync.Once
	testAIConfigDir  string
	testAIConfigErr  error
)

func testAIConfigFile() (string, error) {
	testAIConfigOnce.Do(func() {
		dir, err := os.MkdirTemp("", "foxshell-test-ai-")
		if err != nil {
			testAIConfigErr = err
			return
		}
		testAIConfigDir = dir
	})
	if testAIConfigErr != nil {
		return "", testAIConfigErr
	}
	return filepath.Join(testAIConfigDir, "ai.json"), nil
}

// aiConfigFile is the local path of the AI configuration.
// FOXSHELL_AI_CONFIG_FILE overrides it; test binaries get an isolated
// temporary file.
func aiConfigFile() (string, error) {
	return localFilePath("FOXSHELL_AI_CONFIG_FILE", "ai.json", testAIConfigFile)
}

func normalizeAIProvider(p AIProvider) AIProvider {
	p.ID = strings.TrimSpace(p.ID)
	p.Name = strings.TrimSpace(p.Name)
	p.BaseURL = normalizeBaseURL(p.BaseURL)
	p.APIToken = strings.TrimSpace(p.APIToken)
	models := make([]AIModel, 0, len(p.Models))
	seen := map[string]bool{}
	for _, m := range p.Models {
		id := strings.TrimSpace(m.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		name := strings.TrimSpace(m.Name)
		if name == "" {
			name = id
		}
		models = append(models, AIModel{ID: id, Name: name, Manual: m.Manual})
	}
	p.Models = models
	return p
}

func normalizeAIConfig(cfg AIConfig) AIConfig {
	providers := make([]AIProvider, 0, len(cfg.Providers))
	used := map[string]bool{}
	autoID := func() string {
		for {
			id := uuid.NewString()
			if !used[id] {
				return id
			}
		}
	}
	for _, raw := range cfg.Providers {
		p := normalizeAIProvider(raw)
		if p.ID == "" {
			p.ID = autoID()
		}
		if used[p.ID] {
			p.ID = autoID()
		}
		used[p.ID] = true
		providers = append(providers, p)
	}
	chatProvider := strings.TrimSpace(cfg.ChatProvider)
	chatModel := strings.TrimSpace(cfg.ChatModel)
	valid := false
	for _, p := range providers {
		if p.ID != chatProvider {
			continue
		}
		for _, m := range p.Models {
			if chatModel != "" && m.ID == chatModel {
				valid = true
				break
			}
		}
		break
	}
	if !valid {
		chatProvider, chatModel = "", ""
		for _, p := range providers {
			if len(p.Models) > 0 {
				chatProvider, chatModel = p.ID, p.Models[0].ID
				break
			}
		}
	}
	maxSteps := cfg.MaxSteps
	if maxSteps <= 0 {
		maxSteps = DefaultAIMaxSteps
	}
	if maxSteps > 1000 {
		maxSteps = 1000
	}
	blacklist := cfg.Blacklist
	if blacklist == nil {
		blacklist = defaultAIBlacklist()
	} else {
		blacklist = normalizeBlacklist(blacklist)
	}
	commandTimeoutSeconds := cfg.CommandTimeoutSeconds
	if commandTimeoutSeconds <= 0 {
		commandTimeoutSeconds = DefaultAICommandTimeoutSeconds
	}
	if commandTimeoutSeconds > MaxAICommandTimeoutSeconds {
		commandTimeoutSeconds = MaxAICommandTimeoutSeconds
	}
	return AIConfig{
		Providers:             providers,
		ChatProvider:          chatProvider,
		ChatModel:             chatModel,
		MaxSteps:              maxSteps,
		CommandTimeoutSeconds: commandTimeoutSeconds,
		Blacklist:             blacklist,
		ExecutionMode:         normalizeAIExecutionMode(cfg.ExecutionMode),
	}
}

func loadAIConfigFrom(file string) (AIConfig, error) {
	empty := normalizeAIConfig(AIConfig{Providers: []AIProvider{}})
	data, err := os.ReadFile(file)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return empty, nil
		}
		return AIConfig{}, fmt.Errorf("无法读取 AI 配置文件 %s：%v", file, err)
	}
	data, err = openLocalData(data)
	if err != nil {
		return AIConfig{}, fmt.Errorf("AI 配置文件 %s：%v", file, err)
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return empty, nil
	}
	var cfg AIConfig
	if err := json.Unmarshal(data, &cfg); err != nil {
		return AIConfig{}, fmt.Errorf("AI 配置文件 %s 格式错误：%v", file, err)
	}
	return normalizeAIConfig(cfg), nil
}

func saveAIConfigTo(file string, cfg AIConfig) error {
	cfg = normalizeAIConfig(cfg)
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	data, err = sealLocalData(data)
	if err != nil {
		return fmt.Errorf("无法加密 AI 配置文件 %s：%v", file, err)
	}
	dir := filepath.Dir(file)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("无法创建 AI 配置目录 %s：%v", dir, err)
	}
	tmp, err := os.CreateTemp(dir, ".ai-*.tmp")
	if err != nil {
		return fmt.Errorf("无法写入 AI 配置文件 %s：%v", file, err)
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("无法写入 AI 配置文件 %s：%v", file, err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("无法写入 AI 配置文件 %s：%v", file, err)
	}
	_ = os.Chmod(tmpName, 0o600)
	if err := os.Rename(tmpName, file); err != nil {
		return fmt.Errorf("无法写入 AI 配置文件 %s：%v", file, err)
	}
	return nil
}

func loadAIConfig() (AIConfig, error) {
	aiConfigMu.Lock()
	defer aiConfigMu.Unlock()
	file, err := aiConfigFile()
	if err != nil {
		return normalizeAIConfig(AIConfig{Providers: []AIProvider{}}), err
	}
	cfg, err := loadAIConfigFrom(file)
	if err != nil {
		return cfg, err
	}
	clean, changed := sanitizeAIConfig(cfg)
	if changed {
		_ = saveAIConfigTo(file, clean)
	}
	return clean, nil
}

func saveAIConfig(cfg AIConfig) error {
	aiConfigMu.Lock()
	defer aiConfigMu.Unlock()
	file, err := aiConfigFile()
	if err != nil {
		return err
	}
	clean, _ := sanitizeAIConfig(cfg)
	return saveAIConfigTo(file, clean)
}

// ---- OpenAI-compatible HTTP client ----------------------------------------

var aiHTTPClient = &http.Client{
	Transport: &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   15 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 90 * time.Second,
	},
}

func normalizeBaseURL(raw string) string {
	return strings.TrimRight(strings.TrimSpace(raw), "/")
}

func aiEndpoint(base, suffix string) string {
	return normalizeBaseURL(base) + "/" + strings.TrimLeft(suffix, "/")
}

func setAIRequestHeaders(req *http.Request, token string) {
	req.Header.Set("Accept", "application/json")
	if req.Method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	if token = strings.TrimSpace(token); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
}

// aiNewAgentSession is the TSX bridge that starts a new Agent conversation
// with a fresh UUID. The controller stores the returned ID per conversation
// and passes the same ID to every aiChatStream request in that conversation.
func aiNewAgentSession() string {
	return NewAgentSession().ID
}

func aiErrorMessage(status int, body []byte) string {
	var payload struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
		Message string `json:"message"`
	}
	msg := ""
	if err := json.Unmarshal(body, &payload); err == nil {
		msg = strings.TrimSpace(payload.Error.Message)
		if msg == "" {
			msg = strings.TrimSpace(payload.Message)
		}
	}
	if msg == "" {
		msg = strings.TrimSpace(string(body))
	}
	if r := []rune(msg); len(r) > 300 {
		msg = string(r[:300]) + "..."
	}
	switch status {
	case http.StatusUnauthorized:
		if msg != "" {
			return "认证失败（HTTP 401），请检查 API Token：" + msg
		}
		return "认证失败（HTTP 401），请检查 API Token。"
	case http.StatusForbidden:
		if msg != "" {
			return "无权访问（HTTP 403）：" + msg
		}
		return "无权访问（HTTP 403），请检查 API Token 或权限。"
	case http.StatusNotFound:
		return "接口不存在（HTTP 404），请检查 API Base URL 是否正确。"
	case http.StatusTooManyRequests:
		if msg != "" {
			return "请求过于频繁或额度不足（HTTP 429）：" + msg
		}
		return "请求过于频繁或额度不足（HTTP 429）。"
	}
	if msg != "" {
		return fmt.Sprintf("AI 请求失败（HTTP %d）：%s", status, msg)
	}
	return fmt.Sprintf("AI 请求失败（HTTP %d）。", status)
}

func readAIErrorBody(r io.Reader) []byte {
	data, _ := io.ReadAll(io.LimitReader(r, 32<<10))
	return data
}

// aiProbeModels queries GET {baseURL}/models for the provider's models.
func aiProbeModels(ctx context.Context, baseURL, token string) ([]AIModel, error) {
	base := normalizeBaseURL(baseURL)
	if base == "" {
		return nil, errors.New("API Base URL 不能为空。")
	}
	reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, aiEndpoint(base, "models"), nil)
	if err != nil {
		return nil, fmt.Errorf("API Base URL 格式错误：%v", err)
	}
	setAIRequestHeaders(req, token)
	resp, err := aiHTTPClient.Do(req)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return nil, errors.New("已取消探测模型。")
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, errors.New("探测模型超时，请检查 API Base URL 和网络。")
		}
		return nil, fmt.Errorf("无法连接 AI 服务：%v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, errors.New(aiErrorMessage(resp.StatusCode, readAIErrorBody(resp.Body)))
	}
	var payload struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
		Models []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"models"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&payload); err != nil {
		return nil, fmt.Errorf("解析模型列表失败：%v", err)
	}
	seen := map[string]bool{}
	models := make([]AIModel, 0, len(payload.Data)+len(payload.Models))
	add := func(id, name string) {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		if strings.TrimSpace(name) == "" {
			name = id
		}
		models = append(models, AIModel{ID: id, Name: strings.TrimSpace(name), Manual: false})
	}
	for _, m := range payload.Data {
		add(m.ID, m.ID)
	}
	for _, m := range payload.Models {
		add(m.ID, m.Name)
	}
	sort.Slice(models, func(i, j int) bool {
		return strings.ToLower(models[i].ID) < strings.ToLower(models[j].ID)
	})
	return models, nil
}

// aiTestConnection checks the provider's /models endpoint and reports a
// human-readable result.
func aiTestConnection(ctx context.Context, baseURL, token string) (string, error) {
	models, err := aiProbeModels(ctx, baseURL, token)
	if err != nil {
		return "", err
	}
	if len(models) == 0 {
		return "连接成功，但供应商未返回模型列表，可手动添加模型。", nil
	}
	return fmt.Sprintf("连接成功，可用模型 %d 个。", len(models)), nil
}

// ---- System prompt and tool schema ----------------------------------------

func buildAISystemPrompt(env AIShellEnv) string {
	state := "未连接（当前无法执行命令）"
	if env.Connected {
		state = "已连接"
	}
	host := env.Host
	if host == "" {
		host = "(未知)"
	}
	user := env.Username
	if user == "" {
		user = "(未知)"
	}
	osName := env.OS
	if osName == "" {
		osName = "(未知)"
	}
	shell := env.Shell
	if shell == "" {
		shell = "(未知)"
	}
	cwd := env.Cwd
	if cwd == "" {
		cwd = "(未知)"
	}
	var b strings.Builder
	b.WriteString("你是内嵌在 FoxShell 终端中的 Shell AI 助手，帮助用户在当前 SSH Shell 会话中完成任务。\n")
	b.WriteString("当前 Shell 环境信息：\n")
	b.WriteString("- 连接状态: " + state + "\n")
	b.WriteString("- 主机: " + host + "\n")
	if env.Port > 0 {
		b.WriteString(fmt.Sprintf("- 端口: %d\n", env.Port))
	}
	b.WriteString("- 用户名: " + user + "\n")
	b.WriteString("- 操作系统: " + osName + "\n")
	b.WriteString("- Shell 类型: " + shell + "\n")
	b.WriteString("- 当前工作目录: " + cwd + "\n")
	if env.Error != "" {
		b.WriteString("- 环境提示: " + env.Error + "\n")
	}
	b.WriteString("\n你可以调用 run_shell_command 工具在当前 Shell 会话中执行命令：\n")
	b.WriteString("1. 只读的普通命令会直接执行；删除、覆盖、批量修改等高风险命令会先等待用户确认。\n")
	b.WriteString("2. 命令执行后会返回退出码、输出和新的工作目录；请根据实际结果继续下一步，直到完成任务。\n")
	b.WriteString("3. 不要编造未执行的命令或输出；用户拒绝执行命令时，请尊重并给出替代方案。\n")
	b.WriteString("4. 只执行完成任务所必需的命令，保持命令简洁明确，使用与用户相同的语言回答。")
	return b.String()
}

func aiToolDefinitions() []map[string]any {
	return []map[string]any{
		{
			"type": "function",
			"function": map[string]any{
				"name":        "run_shell_command",
				"description": "在当前关联的 Shell 会话中执行一条 Shell 命令，并返回退出码、输出和新的工作目录。高风险命令会由用户确认后才会执行。",
				"parameters": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"command": map[string]any{
							"type":        "string",
							"description": "要执行的完整 Shell 命令",
						},
					},
					"required": []string{"command"},
				},
			},
		},
	}
}

func buildOpenAIMessages(systemPrompt string, messages []AIChatMessage) []map[string]any {
	out := make([]map[string]any, 0, len(messages)+1)
	out = append(out, map[string]any{"role": "system", "content": systemPrompt})
	for _, m := range messages {
		role := strings.TrimSpace(m.Role)
		if role == "" {
			role = "user"
		}
		msg := map[string]any{"role": role, "content": m.Content}
		switch role {
		case "assistant":
			if len(m.ToolCalls) > 0 {
				calls := make([]map[string]any, 0, len(m.ToolCalls))
				for i, c := range m.ToolCalls {
					id := strings.TrimSpace(c.Id)
					if id == "" {
						id = fmt.Sprintf("call_%d", i+1)
					}
					calls = append(calls, map[string]any{
						"id":   id,
						"type": "function",
						"function": map[string]any{
							"name":      c.Name,
							"arguments": c.Arguments,
						},
					})
				}
				msg["tool_calls"] = calls
			}
		case "tool":
			if id := strings.TrimSpace(m.ToolCallId); id != "" {
				msg["tool_call_id"] = id
			}
			if name := strings.TrimSpace(m.ToolName); name != "" {
				msg["name"] = name
			}
		}
		out = append(out, msg)
	}
	return out
}

// ---- Streaming chat completion --------------------------------------------

type aiRawString string

func (s *aiRawString) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		*s = ""
		return nil
	}
	if trimmed[0] == '"' {
		var v string
		if err := json.Unmarshal(trimmed, &v); err != nil {
			return err
		}
		*s = aiRawString(v)
		return nil
	}
	if trimmed[0] == '[' {
		var parts []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		}
		if err := json.Unmarshal(trimmed, &parts); err != nil {
			// Content part arrays sometimes use {"content": "..."}.
			var generic []map[string]any
			if err2 := json.Unmarshal(trimmed, &generic); err2 != nil {
				return err
			}
			var sb strings.Builder
			for _, p := range generic {
				if t, ok := p["text"].(string); ok {
					sb.WriteString(t)
				}
			}
			*s = aiRawString(sb.String())
			return nil
		}
		var sb strings.Builder
		for _, p := range parts {
			sb.WriteString(p.Text)
		}
		*s = aiRawString(sb.String())
		return nil
	}
	*s = ""
	return nil
}

type aiStreamToolCall struct {
	Index    int    `json:"index"`
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string      `json:"name"`
		Arguments aiRawString `json:"arguments"`
	} `json:"function"`
}

type aiStreamChunk struct {
	Choices []struct {
		Delta struct {
			Content   aiRawString        `json:"content"`
			ToolCalls []aiStreamToolCall `json:"tool_calls"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	// Usage arrives on the final chunk when the request asks for
	// stream_options.include_usage; that chunk carries an empty choices list.
	Usage *struct {
		PromptTokens        int `json:"prompt_tokens"`
		CompletionTokens    int `json:"completion_tokens"`
		PromptTokensDetails *struct {
			CachedTokens int `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func parseNonStreamCompletion(data []byte, onDelta func(string)) (AICompletion, error) {
	var payload struct {
		Choices []struct {
			Message struct {
				Content   aiRawString `json:"content"`
				ToolCalls []struct {
					ID       string `json:"id"`
					Type     string `json:"type"`
					Function struct {
						Name      string      `json:"name"`
						Arguments aiRawString `json:"arguments"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"message"`
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
		Usage *struct {
			PromptTokens        int `json:"prompt_tokens"`
			CompletionTokens    int `json:"completion_tokens"`
			PromptTokensDetails *struct {
				CachedTokens int `json:"cached_tokens"`
			} `json:"prompt_tokens_details"`
		} `json:"usage"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return AICompletion{}, fmt.Errorf("解析 AI 响应失败：%v", err)
	}
	if payload.Error != nil && strings.TrimSpace(payload.Error.Message) != "" {
		return AICompletion{}, errors.New(payload.Error.Message)
	}
	comp := AICompletion{ToolCalls: []AIToolCall{}}
	if payload.Usage != nil {
		comp.Usage = AIUsage{PromptTokens: payload.Usage.PromptTokens, CompletionTokens: payload.Usage.CompletionTokens}
		if payload.Usage.PromptTokensDetails != nil {
			comp.Usage.CachedTokens = payload.Usage.PromptTokensDetails.CachedTokens
		}
	}
	if len(payload.Choices) == 0 {
		return comp, nil
	}
	ch := payload.Choices[0]
	comp.Content = string(ch.Message.Content)
	comp.FinishReason = ch.FinishReason
	if comp.Content != "" && onDelta != nil {
		onDelta(comp.Content)
	}
	for i, tc := range ch.Message.ToolCalls {
		id := strings.TrimSpace(tc.ID)
		if id == "" {
			id = fmt.Sprintf("call_%d", i+1)
		}
		comp.ToolCalls = append(comp.ToolCalls, AIToolCall{
			Id:        id,
			Name:      tc.Function.Name,
			Arguments: string(tc.Function.Arguments),
		})
	}
	return comp, nil
}

var (
	aiStreamMu      sync.Mutex
	aiStreamCancels = map[string]context.CancelFunc{}
)

func registerAIStream(id string, cancel context.CancelFunc) {
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	aiStreamMu.Lock()
	aiStreamCancels[id] = cancel
	aiStreamMu.Unlock()
}

func unregisterAIStream(id string, cancel context.CancelFunc) {
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	aiStreamMu.Lock()
	if aiStreamCancels[id] != nil {
		delete(aiStreamCancels, id)
	}
	aiStreamMu.Unlock()
	_ = cancel
}

// aiPause waits ms milliseconds and resolves via the host event loop; the AI
// panel uses it to pace its incremental text reveal without JS timers.
func aiPause(ctx context.Context, ms int) error {
	if ms < 0 {
		ms = 0
	}
	t := time.NewTimer(time.Duration(ms) * time.Millisecond)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// aiCancelChat stops an in-flight streaming completion (and its HTTP request).
func aiCancelChat(streamID string) {
	id := strings.TrimSpace(streamID)
	if id == "" {
		return
	}
	aiStreamMu.Lock()
	cancel := aiStreamCancels[id]
	aiStreamMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// aiChatStream sends one OpenAI-compatible streaming chat completion with
// tool definitions. Content deltas are reported through onDelta; the final
// completion contains the full text and any assembled tool calls. Every
// request in one Agent conversation passes the same agentSessionID, which is
// sent as the OpenCode session header; an empty ID is rejected rather than
// letting each HTTP request start a different session.
func aiChatStream(
	ctx context.Context,
	streamID string,
	agentSessionID string,
	cfg AIProvider,
	model string,
	messages []AIChatMessage,
	env AIShellEnv,
	onDelta func(string),
) (AICompletion, error) {
	agentSessionID = strings.TrimSpace(agentSessionID)
	if agentSessionID == "" {
		return AICompletion{}, errors.New("缺少 Agent 会话 ID，无法发送请求。")
	}
	base := normalizeBaseURL(cfg.BaseURL)
	if base == "" {
		return AICompletion{}, errors.New("API Base URL 不能为空，请先在 AI 设置中配置。")
	}
	model = strings.TrimSpace(model)
	if model == "" {
		return AICompletion{}, errors.New("尚未选择模型，请在 AI 面板的模型选择器中选择模型。")
	}
	reqCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	registerAIStream(streamID, cancel)
	defer unregisterAIStream(streamID, cancel)

	systemPrompt := buildAISystemPrompt(env)
	tools := aiToolDefinitions()
	openAIMessages := buildOpenAIMessages(systemPrompt, messages)
	reqBody := map[string]any{
		"model":          model,
		"messages":       openAIMessages,
		"tools":          tools,
		"tool_choice":    "auto",
		"stream":         true,
		"stream_options": map[string]any{"include_usage": true},
	}
	encoded, err := json.Marshal(reqBody)
	if err != nil {
		return AICompletion{}, fmt.Errorf("构建 AI 请求失败：%v", err)
	}
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, aiEndpoint(base, "chat/completions"), bytes.NewReader(encoded))
	if err != nil {
		return AICompletion{}, fmt.Errorf("API Base URL 格式错误：%v", err)
	}
	setAIRequestHeaders(req, cfg.APIToken)
	(&AgentSession{ID: agentSessionID}).SetRequestHeader(req)
	req.Header.Set("Accept", "text/event-stream")

	resp, err := aiHTTPClient.Do(req)
	if err != nil {
		if errors.Is(err, context.Canceled) || reqCtx.Err() == context.Canceled {
			return AICompletion{}, errors.New("已停止生成")
		}
		return AICompletion{}, fmt.Errorf("无法连接 AI 服务：%v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return AICompletion{}, errors.New(aiErrorMessage(resp.StatusCode, readAIErrorBody(resp.Body)))
	}
	contentType := strings.ToLower(resp.Header.Get("Content-Type"))
	if contentType != "" && !strings.Contains(contentType, "text/event-stream") {
		data, rerr := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		if rerr != nil {
			if reqCtx.Err() == context.Canceled {
				return AICompletion{}, errors.New("已停止生成")
			}
			return AICompletion{}, fmt.Errorf("读取 AI 响应失败：%v", rerr)
		}
		comp, perr := parseNonStreamCompletion(data, onDelta)
		if perr != nil {
			return AICompletion{}, perr
		}
		applyAITokenUsage(&comp.Usage, systemPrompt, tools, messages, comp)
		return comp, nil
	}

	reader := bufio.NewReader(resp.Body)
	var content strings.Builder
	toolCalls := map[int]*AIToolCall{}
	finishReason := ""
	usage := AIUsage{}
	for {
		line, rerr := reader.ReadString('\n')
		if len(line) > 0 {
			line = strings.TrimRight(line, "\r\n")
			if strings.HasPrefix(line, "data:") {
				data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
				if data == "[DONE]" {
					break
				}
				if data != "" {
					var chunk aiStreamChunk
					if uerr := json.Unmarshal([]byte(data), &chunk); uerr == nil {
						if chunk.Error != nil && strings.TrimSpace(chunk.Error.Message) != "" {
							return AICompletion{}, errors.New(chunk.Error.Message)
						}
						if chunk.Usage != nil {
							usage = AIUsage{PromptTokens: chunk.Usage.PromptTokens, CompletionTokens: chunk.Usage.CompletionTokens}
							if chunk.Usage.PromptTokensDetails != nil {
								usage.CachedTokens = chunk.Usage.PromptTokensDetails.CachedTokens
							}
						}
						for _, ch := range chunk.Choices {
							if delta := string(ch.Delta.Content); delta != "" {
								content.WriteString(delta)
								if onDelta != nil {
									onDelta(delta)
								}
							}
							for _, tc := range ch.Delta.ToolCalls {
								idx := tc.Index
								call := toolCalls[idx]
								if call == nil {
									call = &AIToolCall{}
									toolCalls[idx] = call
								}
								if id := strings.TrimSpace(tc.ID); id != "" {
									call.Id = id
								}
								if name := strings.TrimSpace(tc.Function.Name); name != "" {
									call.Name = name
								}
								call.Arguments += string(tc.Function.Arguments)
							}
							if fr := strings.TrimSpace(ch.FinishReason); fr != "" {
								finishReason = fr
							}
						}
					}
				}
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			if reqCtx.Err() == context.Canceled {
				return AICompletion{}, errors.New("已停止生成")
			}
			return AICompletion{}, fmt.Errorf("读取流式响应失败：%v", rerr)
		}
	}

	comp := AICompletion{Content: content.String(), FinishReason: finishReason, ToolCalls: []AIToolCall{}, Usage: usage}
	indexes := make([]int, 0, len(toolCalls))
	for idx := range toolCalls {
		indexes = append(indexes, idx)
	}
	sort.Ints(indexes)
	for _, idx := range indexes {
		call := *toolCalls[idx]
		if strings.TrimSpace(call.Id) == "" {
			call.Id = fmt.Sprintf("call_%d", idx+1)
		}
		comp.ToolCalls = append(comp.ToolCalls, call)
	}
	if reqCtx.Err() == context.Canceled {
		return AICompletion{}, errors.New("已停止生成")
	}
	applyAITokenUsage(&comp.Usage, systemPrompt, tools, messages, comp)
	return comp, nil
}

// ---- Attached SSH shells for AI tools -------------------------------------

// aiShellHandle runs AI commands inside a terminal tab's interactive shell
// (the same PTY the user sees on the left) by writing marker-wrapped
// commands to its stdin and capturing the PTY output stream.
type aiShellHandle struct {
	mu       sync.Mutex // guards state below and serializes commands
	conn     *sshConn
	host     string
	port     int
	username string
	probed   bool
	osName   string
	shell    string
	cwd      string

	capMu   sync.Mutex
	capture *aiPtyCapture
	seq     int
}

var (
	aiShellsMu sync.Mutex
	aiShells   = map[string]*aiShellHandle{}
)

// registerAIShell attaches the AI tools to a connected terminal's shell.
func registerAIShell(key string, conn *sshConn, host string, port int, username string) *aiShellHandle {
	key = strings.TrimSpace(key)
	if key == "" || conn == nil {
		return nil
	}
	// A reconnect replaces the tab's shell; old confirmation grants must not
	// carry over to the new host or directory.
	invalidateAITabConfirmGrants(key)
	h := &aiShellHandle{conn: conn, host: strings.TrimSpace(host), port: port, username: strings.TrimSpace(username)}
	conn.SetOutputHook(h.feedOutput)
	aiShellsMu.Lock()
	aiShells[key] = h
	aiShellsMu.Unlock()
	return h
}

// unregisterAIShell removes the handle for key only when it is still h, so
// a reconnecting tab's old cleanup never removes the new connection.
func unregisterAIShell(key string, h *aiShellHandle) {
	if h == nil {
		return
	}
	key = strings.TrimSpace(key)
	aiShellsMu.Lock()
	if aiShells[key] == h {
		delete(aiShells, key)
		invalidateAITabConfirmGrants(key)
		if h.conn != nil {
			h.conn.SetOutputHook(nil)
		}
	}
	aiShellsMu.Unlock()
}

// sshLatency measures the round-trip time of a terminal tab's SSH connection
// by sending a keepalive probe with want-reply and timing the answer. The
// terminal status bar polls it on a timer. Every connected tab registers an
// AI shell handle (see terminalview), so the map doubles as the connection
// registry for non-AI features.
func sshLatency(tabID string) (int, error) {
	key := strings.TrimSpace(tabID)
	aiShellsMu.Lock()
	h := aiShells[key]
	aiShellsMu.Unlock()
	if h == nil || h.conn == nil || h.conn.client == nil {
		return 0, errors.New("该终端未连接，无法测量延迟。")
	}
	client := h.conn.client
	type probeResult struct {
		ms  int
		err error
	}
	probe := make(chan probeResult, 1)
	go func() {
		start := time.Now()
		// OpenSSH answers keepalive@openssh.com with a failure status, but
		// the reply itself is what we time; the payload is irrelevant.
		_, _, err := client.SendRequest("keepalive@openssh.com", true, nil)
		if err != nil {
			probe <- probeResult{ms: -1, err: errors.New("延迟探测失败，连接可能已断开。")}
			return
		}
		probe <- probeResult{ms: int(time.Since(start).Milliseconds())}
	}()
	select {
	case r := <-probe:
		if r.err != nil {
			return 0, r.err
		}
		return r.ms, nil
	case <-time.After(3 * time.Second):
		return 0, errors.New("延迟探测超时。")
	}
}

func lookupAIShell(key string) *aiShellHandle {
	aiShellsMu.Lock()
	defer aiShellsMu.Unlock()
	return aiShells[strings.TrimSpace(key)]
}

func (h *aiShellHandle) feedOutput(p []byte) {
	h.capMu.Lock()
	c := h.capture
	h.capMu.Unlock()
	if c != nil {
		c.feed(p)
	}
}

// aiPtyCapture buffers PTY output chunks for the command currently running.
type aiPtyCapture struct {
	mu     sync.Mutex
	buf    []byte
	notify chan struct{}
}

func newAIPtyCapture() *aiPtyCapture {
	return &aiPtyCapture{notify: make(chan struct{}, 1)}
}

func (c *aiPtyCapture) feed(p []byte) {
	c.mu.Lock()
	c.buf = append(c.buf, p...)
	c.mu.Unlock()
	select {
	case c.notify <- struct{}{}:
	default:
	}
}

func (c *aiPtyCapture) take() []byte {
	c.mu.Lock()
	b := c.buf
	c.buf = nil
	c.mu.Unlock()
	return b
}

// aiPtyParser extracts the output between a begin marker and an end marker
// from the terminal output stream, keeping only the bytes after the marker
// suffix line for the exit code and working directory.
type aiPtyParser struct {
	begin  []byte
	end    []byte
	phase  int // 0 searching begin, 1 collecting output, 2 reading suffix
	hold   []byte
	out    bytes.Buffer
	trunc  bool
	limit  int
	suffix []byte
	done   bool
}

func (p *aiPtyParser) appendOut(b []byte) {
	if len(b) == 0 {
		return
	}
	rem := p.limit - p.out.Len()
	if rem <= 0 {
		p.trunc = true
		return
	}
	if len(b) > rem {
		p.out.Write(b[:rem])
		p.trunc = true
		return
	}
	p.out.Write(b)
}

func (p *aiPtyParser) write(chunk []byte) {
	if p.done || len(chunk) == 0 {
		return
	}
	p.hold = append(p.hold, chunk...)
	for {
		switch p.phase {
		case 0:
			idx := bytes.Index(p.hold, p.begin)
			if idx < 0 {
				keep := len(p.begin) - 1
				if len(p.hold) > keep {
					p.hold = append(p.hold[:0], p.hold[len(p.hold)-keep:]...)
				}
				return
			}
			p.phase = 1
			p.hold = p.hold[idx+len(p.begin):]
		case 1:
			idx := bytes.Index(p.hold, p.end)
			if idx < 0 {
				keep := len(p.end) - 1
				if len(p.hold) > keep {
					p.appendOut(p.hold[:len(p.hold)-keep])
					p.hold = append(p.hold[:0], p.hold[len(p.hold)-keep:]...)
				}
				return
			}
			p.appendOut(p.hold[:idx])
			p.hold = p.hold[idx+len(p.end):]
			p.phase = 2
		case 2:
			nl := bytes.IndexByte(p.hold, '\n')
			if nl < 0 {
				if len(p.hold) > 4096 {
					p.done = true
					p.hold = nil
				}
				return
			}
			p.suffix = []byte(strings.TrimRight(string(p.hold[:nl]), "\r"))
			p.done = true
			p.hold = nil
			return
		}
	}
}

func (p *aiPtyParser) output() string {
	s := p.out.String()
	if p.trunc {
		s += "\n...[输出过长，已截断]"
	}
	return s
}

// cleanPTYOutput converts PTY line endings and strips terminal escape codes
// so command output is readable in the AI panel.
func cleanPTYOutput(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch ch {
		case '\x1b':
			if i+1 >= len(s) {
				continue
			}
			switch s[i+1] {
			case '[':
				j := i + 2
				for j < len(s) && !(s[j] >= 0x40 && s[j] <= 0x7e) {
					j++
				}
				if j < len(s) {
					i = j
				}
			case ']':
				j := i + 2
				for j < len(s) {
					if s[j] == '\x07' {
						break
					}
					if s[j] == '\x1b' && j+1 < len(s) && s[j+1] == '\\' {
						j++
						break
					}
					j++
				}
				if j < len(s) {
					i = j
				}
			default:
				i++
			}
		case '\r':
			// drop leftover carriage returns
		default:
			b.WriteByte(ch)
		}
	}
	return b.String()
}

const (
	aiEnvOSMarker    = "__FOXSHELL_AI_ENV_OS__"
	aiEnvShellMarker = "__FOXSHELL_AI_ENV_SHELL__"
	aiEnvCwdMarker   = "__FOXSHELL_AI_ENV_CWD__"
)

const aiEnvProbeCommand = "printf '%s%s%s\\n' '" + aiEnvOSMarker + "' '' \"$(uname -s 2>/dev/null || echo Unknown)\"\n" +
	"printf '%s%s%s\\n' '" + aiEnvShellMarker + "' '' \"${SHELL:-/bin/sh}\"\n" +
	"printf '%s%s%s\\n' '" + aiEnvCwdMarker + "' '' \"$(pwd 2>/dev/null || echo /)\"\n"

func parseProbeOutput(out string) (osName, shell, cwd string) {
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(line, "\r")
		switch {
		case strings.HasPrefix(line, aiEnvOSMarker):
			osName = strings.TrimSpace(strings.TrimPrefix(line, aiEnvOSMarker))
		case strings.HasPrefix(line, aiEnvShellMarker):
			shell = strings.TrimSpace(strings.TrimPrefix(line, aiEnvShellMarker))
		case strings.HasPrefix(line, aiEnvCwdMarker):
			cwd = strings.TrimSpace(strings.TrimPrefix(line, aiEnvCwdMarker))
		}
	}
	return
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

type aiPtyResult struct {
	Output   string
	ExitCode int
	Stopped  bool
	Cwd      string
}

func (h *aiShellHandle) interruptShellLocked() {
	if h.conn == nil {
		return
	}
	_, _ = h.conn.Write([]byte{0x03})
}

// runInShellLocked runs one command in the interactive shell. The caller
// holds h.mu. One physical input line avoids intermediate PS1/PS2 prompts.
// The display filter hides that line's echo and the lifecycle markers.
func (h *aiShellHandle) runInShellLocked(ctx context.Context, command string) (aiPtyResult, error) {
	if h.conn == nil {
		return aiPtyResult{}, errors.New("当前会话尚未连接，无法执行命令。")
	}
	h.seq++
	token := fmt.Sprintf("%d_%d", time.Now().UnixNano(), h.seq)
	beginMarker := "__XS_AI_B_" + token + "__"
	endMarker := "__XS_AI_E_" + token + "__"
	splitMarker := func(m string) (string, string) {
		mid := len(m) / 2
		return m[:mid], m[mid:]
	}
	b1, b2 := splitMarker(beginMarker)
	e1, e2 := splitMarker(endMarker)

	cap := newAIPtyCapture()
	h.capMu.Lock()
	h.capture = cap
	h.capMu.Unlock()
	defer func() {
		h.capMu.Lock()
		if h.capture == cap {
			h.capture = nil
		}
		h.capMu.Unlock()
	}()

	parser := &aiPtyParser{begin: []byte(beginMarker), end: []byte(endMarker), limit: aiCommandOutputLimit}

	cmd := strings.TrimRight(command, "\r\n")
	displayCmd := cmd
	if command == aiEnvProbeCommand {
		displayCmd = ""
	}
	h.conn.display.beginCommand(beginMarker, endMarker, displayCmd)
	defer h.conn.display.recoverCommand(beginMarker)
	encoded := base64.StdEncoding.EncodeToString([]byte(cmd))
	decode := "printf '%s' '" + encoded + "' | base64 "
	line := "printf '%s%s' " + shellQuote(b1) + " " + shellQuote(b2) +
		"; if __xs_ai_cmd=$(" + decode + "-d 2>/dev/null) || __xs_ai_cmd=$(" + decode + "-D); then eval \"$__xs_ai_cmd\"; else false; fi; " +
		"printf '%s%s %s %s\\n' " + shellQuote(e1) + " " + shellQuote(e2) + " \"$?\" \"$PWD\"\n"
	if _, err := h.conn.Write([]byte(line)); err != nil {
		return aiPtyResult{}, fmt.Errorf("写入终端失败：%v", err)
	}
	beginTimer := time.NewTimer(5 * time.Second)
	defer beginTimer.Stop()
	for parser.phase < 1 {
		select {
		case <-ctx.Done():
			h.interruptShellLocked()
			return aiPtyResult{Stopped: true, ExitCode: -1, Cwd: h.cwd}, nil
		case <-beginTimer.C:
			return aiPtyResult{}, errors.New("终端 Shell 未响应，请确认左侧终端处于可输入状态。")
		case <-cap.notify:
			parser.write(cap.take())
		}
	}

	for !parser.done {
		select {
		case <-ctx.Done():
			h.interruptShellLocked()
			out := strings.TrimRight(cleanPTYOutput(parser.output()), "\n")
			return aiPtyResult{Output: out, Stopped: true, ExitCode: -1, Cwd: h.cwd}, nil
		case <-cap.notify:
			parser.write(cap.take())
		}
	}

	output := strings.TrimRight(cleanPTYOutput(parser.output()), "\n")
	suffix := strings.TrimPrefix(string(parser.suffix), " ")
	rcStr, cwd := suffix, ""
	if sp := strings.IndexByte(suffix, ' '); sp >= 0 {
		rcStr = suffix[:sp]
		cwd = suffix[sp+1:]
	}
	rc, err := strconv.Atoi(strings.TrimSpace(rcStr))
	if err != nil {
		rc = -1
	}
	if cwd == "" {
		cwd = h.cwd
	}
	h.cwd = cwd
	return aiPtyResult{Output: output, ExitCode: rc, Cwd: cwd}, nil
}

func (h *aiShellHandle) ensureProbedLocked(ctx context.Context) error {
	if h.probed {
		return nil
	}
	pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	raw, err := h.runInShellLocked(pctx, aiEnvProbeCommand)
	if err != nil {
		return fmt.Errorf("无法获取当前 Shell 环境：%v", err)
	}
	if raw.Stopped || raw.ExitCode != 0 {
		detail := strings.TrimSpace(raw.Output)
		if detail != "" {
			return fmt.Errorf("无法获取当前 Shell 环境（退出码 %d）：%s", raw.ExitCode, detail)
		}
		return fmt.Errorf("无法获取当前 Shell 环境（退出码 %d）。", raw.ExitCode)
	}
	osName, shell, cwd := parseProbeOutput(raw.Output)
	if osName == "" {
		osName = "Unknown"
	}
	if shell == "" {
		shell = "/bin/sh"
	}
	if cwd == "" {
		cwd = "/"
	}
	h.osName, h.shell, h.cwd = osName, shell, cwd
	h.probed = true
	return nil
}

// aiGetEnv reports the shell environment associated with tabID.
func aiGetEnv(ctx context.Context, tabID string) AIShellEnv {
	tabID = strings.TrimSpace(tabID)
	if tabID == "" {
		return AIShellEnv{Error: "没有打开的 Shell 会话"}
	}
	h := lookupAIShell(tabID)
	if h == nil {
		return AIShellEnv{Error: "当前会话尚未连接，请先登录。"}
	}
	env := AIShellEnv{Host: h.host, Port: h.port, Username: h.username}
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.ensureProbedLocked(ctx); err != nil {
		env.Error = err.Error()
		return env
	}
	env.Connected = true
	env.OS = h.osName
	env.Shell = h.shell
	env.Cwd = h.cwd
	return env
}

var (
	aiExecMu      sync.Mutex
	aiExecCancels = map[string]context.CancelFunc{}
)

func registerAIExec(id string, cancel context.CancelFunc) {
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	aiExecMu.Lock()
	aiExecCancels[id] = cancel
	aiExecMu.Unlock()
}

func unregisterAIExec(id string) {
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	aiExecMu.Lock()
	delete(aiExecCancels, id)
	aiExecMu.Unlock()
}

// aiStopCommand cancels the running AI command identified by execID.
func aiStopCommand(execID string) {
	id := strings.TrimSpace(execID)
	if id == "" {
		return
	}
	aiExecMu.Lock()
	cancel := aiExecCancels[id]
	aiExecMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// AICommandPreparation is returned before a command is shown to the user.
// ConfirmationToken is present only when the command requires confirmation;
// it is bound to the exact command, conversation, tab and probed environment.
type AICommandPreparation struct {
	Risk              AICommandRisk
	ConfirmationToken string
	Host              string
	Cwd               string
	Error             string
}

// aiPrepareCommand classifies a command and issues a one-time confirmation
// token. Blocked commands never receive a token and therefore cannot be
// executed by confirming them.
func aiPrepareCommand(ctx context.Context, tabID, conversationID, command, executionMode string) AICommandPreparation {
	cmd := strings.TrimSpace(command)
	tabID = strings.TrimSpace(tabID)
	conversationID = strings.TrimSpace(conversationID)
	mode := normalizeAIExecutionMode(executionMode)
	prep := AICommandPreparation{Risk: newCommandRisk(riskFullAccess)}
	if cmd == "" {
		prep.Error = "命令不能为空。"
		return prep
	}
	if mode == AIExecutionModeFull {
		return prep
	}
	risk := classifyCommandRiskWith(cmd, currentAIRiskOptions())
	if risk.Blocked {
		prep.Risk = risk
		return prep
	}
	if mode == AIExecutionModeAsk {
		reasons := append([]string{"当前为手动确认模式：每条命令执行前都需要用户确认"}, risk.Reasons...)
		risk = newCommandRisk(riskConfirm, reasons...)
	}
	prep.Risk = risk
	h := lookupAIShell(tabID)
	if h == nil {
		prep.Error = "当前会话尚未连接，无法执行命令。"
		return prep
	}
	h.mu.Lock()
	err := h.ensureProbedLocked(ctx)
	host, port, username, cwd := h.host, h.port, h.username, h.cwd
	h.mu.Unlock()
	if err != nil {
		prep.Error = err.Error()
		return prep
	}
	prep.Host = host
	prep.Cwd = cwd
	if risk.RequiresConfirm {
		token, err := issueAIConfirmGrant(tabID, conversationID, cmd, host, port, username, cwd)
		if err != nil {
			prep.Error = err.Error()
			return prep
		}
		prep.ConfirmationToken = token
	}
	return prep
}

// aiRevokeCommandConfirmation drops a pending confirmation token when the
// user cancels or the request is abandoned.
func aiRevokeCommandConfirmation(token string) {
	revokeAIConfirmGrant(token)
}

// aiExecCommand runs one command in the SSH terminal shell associated with
// tabID. executionMode is "ask" (confirm every command), "auto" (local risk
// rules) or "full" (complete access; risk classification and confirmation are
// skipped). Confirmed commands must supply a valid one-time token.
func aiExecCommand(ctx context.Context, execID, tabID, conversationID, command, confirmationToken, executionMode string) (res AIExecResult, err error) {
	cmd := strings.TrimSpace(command)
	tabID = strings.TrimSpace(tabID)
	conversationID = strings.TrimSpace(conversationID)
	mode := normalizeAIExecutionMode(executionMode)
	fullAccess := mode == AIExecutionModeFull
	res = AIExecResult{Command: cmd, ExitCode: -1}
	// Release pending grants even if execution fails before validation or
	// the command no longer needs confirmation under the current policy.
	if confirmationToken != "" {
		defer revokeAIConfirmGrant(confirmationToken)
	}
	audit := AICommandAudit{
		Time:           time.Now().UTC().Format(time.RFC3339Nano),
		TabID:          tabID,
		ConversationID: conversationID,
		Command:        redactSensitiveOutput(cmd),
		FullAccess:     fullAccess,
		ExecutionMode:  mode,
		RiskLevel:      "full_access",
	}
	risk := newCommandRisk(riskFullAccess)
	requiresConfirm := false
	if !fullAccess {
		risk = classifyCommandRiskWith(cmd, currentAIRiskOptions())
		audit.RiskLevel = risk.Level
		requiresConfirm = risk.RequiresConfirm || mode == AIExecutionModeAsk
	}
	defer func() {
		audit.ExitCode = res.ExitCode
		audit.Stopped = res.Stopped
		if err != nil {
			audit.Error = redactSensitiveOutput(err.Error())
		}
		appendAICommandAudit(audit)
	}()
	if cmd == "" {
		return res, errors.New("命令不能为空。")
	}
	if !fullAccess {
		if risk.Blocked {
			return res, errors.New("该命令属于高危操作，已被安全策略禁止执行。")
		}
		if requiresConfirm && strings.TrimSpace(confirmationToken) == "" {
			return res, errors.New("该命令必须经用户确认后才能执行。")
		}
	}
	h := lookupAIShell(tabID)
	if h == nil {
		return res, errors.New("当前会话尚未连接，无法执行命令。")
	}
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	registerAIExec(execID, cancel)
	defer unregisterAIExec(execID)

	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.ensureProbedLocked(runCtx); err != nil {
		return res, err
	}
	if runCtx.Err() != nil {
		res.Stopped = true
		res.Cwd = h.cwd
		return res, nil
	}
	if !fullAccess && requiresConfirm {
		if err := consumeAIConfirmGrant(confirmationToken, tabID, conversationID, cmd, h.host, h.port, h.username, h.cwd); err != nil {
			return res, err
		}
		audit.Confirmed = true
	}
	timeout := currentAICommandTimeout()
	execCtx, cancelTimeout := context.WithTimeout(runCtx, timeout)
	defer cancelTimeout()
	raw, runErr := h.runInShellLocked(execCtx, cmd)
	res.Cwd = h.cwd
	if errors.Is(execCtx.Err(), context.DeadlineExceeded) {
		if raw.Cwd != "" {
			res.Cwd = raw.Cwd
		}
		res.Output = redactSensitiveOutput(raw.Output)
		res.Stopped = false
		res.ExitCode = -1
		return res, fmt.Errorf("命令执行超时（%s），已停止。", formatAICommandTimeout(timeout))
	}
	if runErr != nil {
		if runCtx.Err() != nil {
			res.Stopped = true
			return res, nil
		}
		return res, runErr
	}
	res.Output = redactSensitiveOutput(raw.Output)
	res.Cwd = raw.Cwd
	if raw.Stopped {
		res.Stopped = true
		res.ExitCode = -1
		return res, nil
	}
	res.ExitCode = raw.ExitCode
	return res, nil
}

// currentAIRiskOptions loads the configured safety options; on a broken
// config file the built-in defaults still apply.
func currentAIRiskOptions() AICommandRiskOptions {
	cfg, err := loadAIConfig()
	if err != nil {
		return defaultCommandRiskOptions()
	}
	return AICommandRiskOptions{Blacklist: cfg.Blacklist}
}

// aiClassifyCommand exposes the risk classifier to the UI before execution.
func aiClassifyCommand(command string) AICommandRisk {
	return classifyCommandRiskWith(command, currentAIRiskOptions())
}

// aiDefaultBlacklist returns the built-in blacklist entries so the settings
// page can restore them.
func aiDefaultBlacklist() []string {
	return defaultAIBlacklist()
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"loadAIConfig":                loadAIConfig,
		"saveAIConfig":                saveAIConfig,
		"aiProbeModels":               aiProbeModels,
		"aiTestConnection":            aiTestConnection,
		"aiChatStream":                aiChatStream,
		"aiNewAgentSession":           aiNewAgentSession,
		"aiCancelChat":                aiCancelChat,
		"aiPause":                     aiPause,
		"aiGetEnv":                    aiGetEnv,
		"aiPrepareCommand":            aiPrepareCommand,
		"aiExecCommand":               aiExecCommand,
		"aiRevokeCommandConfirmation": aiRevokeCommandConfirmation,
		"aiStopCommand":               aiStopCommand,
		"aiClassifyCommand":           aiClassifyCommand,
		"aiDefaultBlacklist":          aiDefaultBlacklist,
		"aiCommandAuditLog":           aiCommandAuditLog,
		"sshLatency":                  sshLatency,
	})
}
