package backend

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/net/webdav"
)

// These mock servers are test-only helpers for the TSX UI tests: a fake
// OpenAI-compatible provider and a fake SSH shell. They listen on fixed
// loopback ports that app.test.tsx points the settings dialog at.
const (
	mockOpenAIAddr = "127.0.0.1:38901"
	mockSSHAddr    = "127.0.0.1:38902"
	mockWebDAVAddr = "127.0.0.1:38903"
	mockS3Addr     = "127.0.0.1:38904"
)

var (
	mockOpenCodeMu       sync.Mutex
	mockOpenCodeSessions []string
	mockChatModels       []string
)

// recordMockOpenCodeSession keeps the x-opencode-session header of each mock
// chat completion request so UI tests can assert per-conversation reuse.
func recordMockOpenCodeSession(sessionID string) {
	mockOpenCodeMu.Lock()
	mockOpenCodeSessions = append(mockOpenCodeSessions, sessionID)
	mockOpenCodeMu.Unlock()
}

// testAIOpenCodeSessions returns the recorded headers and optionally resets
// the trace before the next test conversation starts.
func testAIOpenCodeSessions(reset bool) []string {
	mockOpenCodeMu.Lock()
	defer mockOpenCodeMu.Unlock()
	out := append([]string(nil), mockOpenCodeSessions...)
	if reset {
		mockOpenCodeSessions = nil
	}
	return out
}

// recordMockChatModel keeps the requested model of each mock chat completion
// so UI tests can prove a conversation sends with its own bound model.
func recordMockChatModel(model string) {
	mockOpenCodeMu.Lock()
	mockChatModels = append(mockChatModels, model)
	mockOpenCodeMu.Unlock()
}

// testAIChatModels returns the requested models and optionally resets them.
func testAIChatModels(reset bool) []string {
	mockOpenCodeMu.Lock()
	defer mockOpenCodeMu.Unlock()
	out := append([]string(nil), mockChatModels...)
	if reset {
		mockChatModels = nil
	}
	return out
}

func init() {
	// The in-process OpenAI / SSH mock servers are only for test binaries
	// (backend Go tests and the TSX interface tests, which link this package
	// through main). A normal app build never opens these loopback ports.
	if !testing.Testing() {
		return
	}
	mockSFTPRoot = prepareMockSFTPRoot()
	mockLocalFixtureDir = prepareMockLocalFixture()
	mockWebDAVRoot = prepareMockWebDAV()
	startMockOpenAI(mockOpenAIAddr)
	startMockSSHShell(mockSSHAddr, "tester", "s3cret")
	startMockWebDAV(mockWebDAVAddr)
	startMockS3(mockS3Addr)
	tsx.RegisterFunctions("xshell", map[string]any{
		"testDropSSH": func(id string) {
			aiShellsMu.Lock()
			h := aiShells[id]
			aiShellsMu.Unlock()
			if h != nil {
				_ = h.conn.client.Close()
			}
		},
		"testSftpLocalDir":       func() string { return mockLocalFixtureDir },
		"testAIOpenCodeSessions": testAIOpenCodeSessions,
		"testAIChatModels":       testAIChatModels,
		"testWebDAVURL":          func() string { return "http://" + mockWebDAVAddr + "/dav/" },
		"testS3Endpoint":         func() string { return "http://" + mockS3Addr },
		"testSetSftpDelayMs":     func(ms int) { sftpTestDelayMs.Store(int64(ms)) },
		"testSetPickDirectoryResult": func(dir string) {
			if dir == "" {
				setPickDirectoryOverride(nil)
				return
			}
			setPickDirectoryOverride(func() (string, error) { return dir, nil })
		},
		"testEmitZmodemState":    emitZmodemEventForTest,
		"testEmitTerminalOutput": emitTerminalOutputForTest,
		"testTerminalFocused":    terminalFocusedForTest,
	})
}

// mockSFTPRoot holds the files the TSX tests browse through the mock SSH
// server's SFTP subsystem. They are created once per test binary.
var (
	mockSFTPRoot        string
	mockLocalFixtureDir string
	mockWebDAVRoot      string
)

func writeMockFixture(root, rel, content string) {
	p := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return
	}
	_ = os.WriteFile(p, []byte(content), 0o644)
}

func prepareMockSFTPRoot() string {
	root, err := os.MkdirTemp("", "foxshell-mock-sftp-*")
	if err != nil {
		return ""
	}
	writeMockFixture(root, "notes.txt", "hello mock sftp\n第二行\n")
	writeMockFixture(root, "delete-me.txt", "to be deleted\n")
	writeMockFixture(root, "docs/guide.md", "# Guide\n\nMock SFTP fixture.\n")
	return root
}

// prepareMockLocalFixture makes a safe local directory for upload/download UI
// tests, so they never depend on or write to the user's real Desktop.
func prepareMockLocalFixture() string {
	root, err := os.MkdirTemp("", "foxshell-local-fixture-*")
	if err != nil {
		return ""
	}
	writeMockFixture(root, "upload-me.txt", "local fixture content\n")
	writeMockFixture(root, "bg-upload.txt", "background transfer fixture\n")
	if err := os.MkdirAll(filepath.Join(root, "downloads"), 0o755); err != nil {
		return ""
	}
	if err := os.MkdirAll(filepath.Join(root, "picked"), 0o755); err != nil {
		return ""
	}
	return root
}

// prepareMockWebDAV seeds a temporary WebDAV directory with two timestamp-named
// sync files for the Sync settings UI tests. Their contents are opaque: only
// listing and deletion are exercised before the UI uploads a real snapshot.
func prepareMockWebDAV() string {
	root, err := os.MkdirTemp("", "foxshell-mock-webdav-*")
	if err != nil {
		return ""
	}
	writeMockFixture(root, "foxshell-sync-20250101-010203.000Z.json", "older fixture")
	writeMockFixture(root, "foxshell-sync-20250102-040506.789Z.json", "newer fixture")
	writeMockFixture(root, "not-a-sync-file.txt", "ignored")
	return root
}

func startMockWebDAV(addr string) {
	if mockWebDAVRoot == "" {
		return
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return
	}
	dav := &webdav.Handler{
		Prefix:     "/dav",
		FileSystem: webdav.Dir(mockWebDAVRoot),
		LockSystem: webdav.NewMemLS(),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/dav/", func(w http.ResponseWriter, r *http.Request) {
		u, p, ok := r.BasicAuth()
		if !ok || u != "dav-user" || p != "dav-app-password" {
			w.Header().Set("WWW-Authenticate", `Basic realm="foxshell-test-webdav"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		dav.ServeHTTP(w, r)
	})
	go func() { _ = http.Serve(ln, mux) }()
}

const (
	mockS3Bucket    = "sync-bucket"
	mockS3Prefix    = "foxshell-test/"
	mockS3AccessKey = "s3-test-access"
	mockS3SecretKey = "s3-test-secret"
	mockS3Region    = "us-east-1"
)

var mockS3Store struct {
	mu      sync.Mutex
	objects map[string][]byte
}

func mockS3Error(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, "<Error><Code>%s</Code><Message>mock S3 error</Message></Error>", code)
}

// startMockS3 serves a minimal path-style S3 API for the TSX UI test. It
// verifies the real SigV4 Authorization generated by the backend, then exposes
// a tiny in-memory bucket seeded with two timestamp-named sync objects.
func startMockS3(addr string) {
	mockS3Store.objects = map[string][]byte{
		mockS3Prefix + "foxshell-sync-20250101-010203.000Z.json": []byte("older s3 fixture"),
		mockS3Prefix + "foxshell-sync-20250102-040506.789Z.json": []byte("newer s3 fixture"),
		mockS3Prefix + "notes.txt":                               []byte("ignored"),
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		payloadHash := r.Header.Get("X-Amz-Content-Sha256")
		if payloadHash != s3SHA256Hex(body) {
			mockS3Error(w, http.StatusForbidden, "SignatureDoesNotMatch")
			return
		}
		signedAt, err := time.Parse("20060102T150405Z", r.Header.Get("X-Amz-Date"))
		if err != nil {
			mockS3Error(w, http.StatusForbidden, "AccessDenied")
			return
		}
		headers := map[string]string{
			"x-amz-content-sha256": payloadHash,
			"x-amz-date":           r.Header.Get("X-Amz-Date"),
		}
		wantAuth := awsV4Authorization(
			r.Method,
			r.URL.EscapedPath(),
			awsCanonicalQuery(r.URL.Query()),
			r.Host,
			headers,
			payloadHash,
			signedAt,
			"s3",
			mockS3Region,
			mockS3AccessKey,
			mockS3SecretKey,
		)
		if r.Header.Get("Authorization") != wantAuth {
			mockS3Error(w, http.StatusForbidden, "SignatureDoesNotMatch")
			return
		}
		bucketPath := "/" + mockS3Bucket
		if r.URL.Path != bucketPath && !strings.HasPrefix(r.URL.Path, bucketPath+"/") {
			mockS3Error(w, http.StatusNotFound, "NoSuchBucket")
			return
		}
		key := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, bucketPath), "/")
		switch r.Method {
		case http.MethodGet:
			if key == "" && r.URL.Query().Get("list-type") == "2" {
				prefix := r.URL.Query().Get("prefix")
				mockS3Store.mu.Lock()
				keys := make([]string, 0, len(mockS3Store.objects))
				for k := range mockS3Store.objects {
					if strings.HasPrefix(k, prefix) {
						keys = append(keys, k)
					}
				}
				sort.Strings(keys)
				var out strings.Builder
				out.WriteString(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">`)
				_, _ = fmt.Fprintf(&out, "<Name>%s</Name><Prefix>%s</Prefix><IsTruncated>false</IsTruncated>", mockS3Bucket, prefix)
				for _, k := range keys {
					_, _ = fmt.Fprintf(&out, "<Contents><Key>%s</Key></Contents>", k)
				}
				out.WriteString("</ListBucketResult>")
				mockS3Store.mu.Unlock()
				w.Header().Set("Content-Type", "application/xml")
				_, _ = w.Write([]byte(out.String()))
				return
			}
			mockS3Store.mu.Lock()
			value, ok := mockS3Store.objects[key]
			mockS3Store.mu.Unlock()
			if !ok {
				mockS3Error(w, http.StatusNotFound, "NoSuchKey")
				return
			}
			_, _ = w.Write(value)
		case http.MethodPut:
			mockS3Store.mu.Lock()
			mockS3Store.objects[key] = append([]byte(nil), body...)
			mockS3Store.mu.Unlock()
			w.Header().Set("ETag", `"mock-etag"`)
			w.WriteHeader(http.StatusOK)
		case http.MethodDelete:
			mockS3Store.mu.Lock()
			delete(mockS3Store.objects, key)
			mockS3Store.mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		default:
			mockS3Error(w, http.StatusMethodNotAllowed, "MethodNotAllowed")
		}
	})
	go func() { _ = http.Serve(ln, mux) }()
}

func startMockOpenAI(addr string) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/models", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"mock-chat"},{"id":"mock-tool"},{"id":"mock-stream"}]}`))
	})
	mux.HandleFunc("/v1/chat/completions", mockChatCompletions)
	go func() { _ = http.Serve(ln, mux) }()
}

func mockSSEChunk(w http.ResponseWriter, delta map[string]any, finish string) {
	var fr any
	if finish != "" {
		fr = finish
	}
	payload, _ := json.Marshal(map[string]any{
		"choices": []map[string]any{{"delta": delta, "finish_reason": fr}},
	})
	_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

func mockSSEUsage(w http.ResponseWriter, prompt, completion, cached int) {
	payload, _ := json.Marshal(map[string]any{
		"choices": []map[string]any{},
		"usage": map[string]any{
			"prompt_tokens":         prompt,
			"completion_tokens":     completion,
			"prompt_tokens_details": map[string]any{"cached_tokens": cached},
		},
	})
	_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

func mockToolCall(w http.ResponseWriter, id, command string) {
	mockSSEChunk(w, map[string]any{
		"tool_calls": []map[string]any{{
			"index": 0,
			"id":    id,
			"type":  "function",
			"function": map[string]any{
				"name":      "run_shell_command",
				"arguments": fmt.Sprintf(`{"command":%q}`, command),
			},
		}},
	}, "tool_calls")
}

func mockChatCompletions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	recordMockOpenCodeSession(r.Header.Get(OpenCodeSessionHeader))
	var req struct {
		Model    string `json:"model"`
		Stream   bool   `json:"stream"`
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	recordMockChatModel(req.Model)
	lastUser := -1
	for i, m := range req.Messages {
		if m.Role == "user" {
			lastUser = i
		}
	}
	userText := ""
	if lastUser >= 0 {
		userText = req.Messages[lastUser].Content
	}
	toolCount := 0
	lastToolContent := ""
	for i := lastUser + 1; i < len(req.Messages); i++ {
		if req.Messages[i].Role == "tool" {
			toolCount++
			lastToolContent = req.Messages[i].Content
		}
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	switch {
	case strings.Contains(userText, "stream-hello"):
		mockSSEChunk(w, map[string]any{"content": "你好"}, "")
		mockSSEChunk(w, map[string]any{"content": "，我是 Mock AI"}, "")
		mockSSEChunk(w, map[string]any{}, "stop")
	case strings.Contains(userText, "stream-slow"):
		mockSSEChunk(w, map[string]any{"content": "第一段"}, "")
		time.Sleep(600 * time.Millisecond)
		mockSSEChunk(w, map[string]any{"content": "第二段"}, "stop")
	case strings.Contains(userText, "stream-usage"):
		mockSSEChunk(w, map[string]any{"content": "用量回复"}, "stop")
		mockSSEUsage(w, 2000, 12, 1024)
	case strings.Contains(userText, "stream-report"):
		// A long plain-text report arriving in small chunks, like a real model
		// answer. It exercises incremental Markdown layout while the panel keeps
		// following the newest lines, then the settled final rendering.
		report := "我使用的 `docker ps` 只显示了前 20 行，可能还有容器没有列出。整体状态良好：负载低、磁盘占用低、内存充足，所有容器均正常运行且没有重启记录。\n\n" +
			"如果你需要我继续查看某一部分，例如具体容器的日志、nginx 配置、gitlab 资源占用，或完整的容器列表，请告诉我。\n\n" +
			"目前可以确认的情况如下：\n\n" +
			"- `nginx` 反向代理运行正常，最近一小时没有错误级别日志，连接数保持在正常区间。\n" +
			"- `gitlab` 各个组件均已启动，资源占用保持在预期范围内，后台任务队列没有明显积压。\n" +
			"- 数据库容器健康检查通过，主从复制延迟低于一秒，慢查询数量没有异常增加。\n" +
			"- 其余业务容器没有出现频繁重启或内存持续增长的情况，端口监听状态正常。\n\n" +
			"如果需要更完整的报告，我可以继续查看每个容器的详细指标，例如 CPU、内存、磁盘读写和网络流量，也可以把全部容器的列表、镜像版本和最近一次重启时间整理出来。请告诉我你希望优先检查的服务名称，我会按顺序继续排查并给出结论。"
		runes := []rune(report)
		for start := 0; start < len(runes); start += 9 {
			end := start + 9
			if end > len(runes) {
				end = len(runes)
			}
			mockSSEChunk(w, map[string]any{"content": string(runes[start:end])}, "")
			time.Sleep(18 * time.Millisecond)
		}
		mockSSEChunk(w, map[string]any{}, "stop")
	case strings.Contains(userText, "stream-markdown"):
		md := "# 服务状态\n\n**正常**运行，`uptime` 如下：\n\n- 项目一\n- [x] 已完成任务\n\n| 大小 | 文件或目录 |\n| --- | --- |\n| **3.6G** | `.cache/kopia/67334584a68a68b5/contents` |\n| **861M** | `open-ai-canvas` |\n| **1M** | [表格链接](https://in-table.example) |\n\n> 注意：仅测试数据。\n\n```bash\necho ok\n```\n\n[文档](https://example.com)\n\n<a href=\"https://example.org\">HTML 链接</a>\n\n[参考链接][ref] 与 <https://auto.example>\n\n[ref]: https://reference.example"
		mockSSEChunk(w, map[string]any{"content": md}, "stop")
	case strings.Contains(userText, "run-multistep"):
		switch toolCount {
		case 0:
			mockSSEChunk(w, map[string]any{"content": "先切换目录。"}, "")
			mockToolCall(w, "call_cd", "cd /tmp")
		case 1:
			mockToolCall(w, "call_pwd", "pwd")
		default:
			mockSSEChunk(w, map[string]any{"content": "多步任务完成，当前目录为 /tmp。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		}
	case strings.Contains(userText, "run-safe"):
		if toolCount == 0 {
			mockSSEChunk(w, map[string]any{"content": "我来执行命令。"}, "")
			mockToolCall(w, "call_safe", "echo ai-safe")
		} else {
			mockSSEChunk(w, map[string]any{"content": "命令执行完成，输出为 ai-safe。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		}
	case strings.Contains(userText, "服务器的健康状况"):
		// The README demo: one natural question leads the assistant to run
		// three read-only checks in the current shell, then summarize them.
		switch toolCount {
		case 0:
			mockSSEChunk(w, map[string]any{"content": "好的，我先检查磁盘、内存和 nginx 的运行状态。"}, "")
			mockToolCall(w, "call_df", "df -h /")
		case 1:
			mockToolCall(w, "call_free", "free -h")
		case 2:
			mockToolCall(w, "call_nginx", "systemctl status nginx")
		default:
			mockSSEChunk(w, map[string]any{"content": "检查完成，`staging-api` 目前整体运行正常：\n\n"}, "")
			mockSSEChunk(w, map[string]any{"content": "- **磁盘**：根分区已用 **42%**，剩余 28G，空间充足。\n"}, "")
			mockSSEChunk(w, map[string]any{"content": "- **内存**：已用 1.7G / 3.8G，可用约 1.9G，未使用交换分区。\n"}, "")
			mockSSEChunk(w, map[string]any{"content": "- **nginx**：状态为 `active (running)`，已连续运行约两周。\n\n"}, "")
			mockSSEChunk(w, map[string]any{"content": "暂时没有发现需要处理的异常。需要的话，我可以继续查看 nginx 的错误日志或访问量最高的接口。"}, "stop")
		}
	case strings.Contains(userText, "run-devnull"):
		if toolCount == 0 {
			mockToolCall(w, "call_devnull", "ls /tmp 2>/dev/null")
		} else if strings.Contains(lastToolContent, "拒绝") {
			mockSSEChunk(w, map[string]any{"content": "已取消执行 devnull 命令。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		} else {
			mockSSEChunk(w, map[string]any{"content": "devnull 命令已执行完成。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		}
	case strings.Contains(userText, "run-docker"):
		if toolCount == 0 {
			mockToolCall(w, "call_docker", "docker ps")
		} else if strings.Contains(lastToolContent, "拒绝") {
			mockSSEChunk(w, map[string]any{"content": "已取消执行 docker 命令。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		} else {
			mockSSEChunk(w, map[string]any{"content": "docker 命令已执行完成。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		}
	case strings.Contains(userText, "run-danger"):
		if toolCount == 0 {
			mockSSEChunk(w, map[string]any{"content": "需要执行删除命令。"}, "")
			mockToolCall(w, "call_danger", "rm -rf /tmp/ai-danger")
		} else if strings.Contains(lastToolContent, "拒绝") {
			mockSSEChunk(w, map[string]any{"content": "已取消执行，未删除任何文件。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		} else {
			mockSSEChunk(w, map[string]any{"content": "删除命令已执行完成。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		}
	case strings.Contains(userText, "run-sleep"):
		if toolCount == 0 {
			mockToolCall(w, "call_sleep", "sleep 100")
		} else {
			mockSSEChunk(w, map[string]any{"content": "已停止。"}, "")
			mockSSEChunk(w, map[string]any{}, "stop")
		}
	default:
		mockSSEChunk(w, map[string]any{"content": "Mock 回复：" + userText}, "")
		mockSSEChunk(w, map[string]any{}, "stop")
	}
	_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
}

// ---- Mock SSH shell --------------------------------------------------------

func startMockSSHShell(addr, user, pass string) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		return
	}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pw []byte) (*ssh.Permissions, error) {
			if c.User() == user && string(pw) == pass {
				return nil, nil
			}
			return nil, errors.New("invalid credentials")
		},
	}
	cfg.AddHostKey(signer)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return
	}
	go func() {
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			go serveMockSSHConn(nc, cfg)
		}
	}()
}

func serveMockSSHConn(nc net.Conn, cfg *ssh.ServerConfig) {
	sc, chans, reqs, err := ssh.NewServerConn(nc, cfg)
	if err != nil {
		_ = nc.Close()
		return
	}
	defer sc.Close()
	go ssh.DiscardRequests(reqs)
	for newCh := range chans {
		if newCh.ChannelType() != "session" {
			_ = newCh.Reject(ssh.UnknownChannelType, "only session")
			continue
		}
		ch, requests, err := newCh.Accept()
		if err != nil {
			continue
		}
		go serveMockSSHSession(ch, requests)
	}
}

func serveMockSSHSession(ch ssh.Channel, requests <-chan *ssh.Request) {
	defer ch.Close()
	for req := range requests {
		switch req.Type {
		case "pty-req":
			_ = req.Reply(true, nil)
		case "window-change":
			// no reply needed
		case "signal":
			_ = req.Reply(true, nil)
		case "shell":
			_ = req.Reply(true, nil)
			go func() {
				_, _ = ch.Write([]byte(mockShellWelcome))
				emu := newFakePTYShell("/home/tester", mockPTYRun)
				emu.prompt = mockShellPrompt
				buf := make([]byte, 4096)
				for {
					n, err := ch.Read(buf)
					if err != nil {
						return
					}
					if out := emu.FeedInput(buf[:n]); out != "" {
						_, _ = ch.Write([]byte(out))
					}
				}
			}()
		case "subsystem":
			var p struct{ Name string }
			if err := ssh.Unmarshal(req.Payload, &p); err == nil && p.Name == "sftp" && mockSFTPRoot != "" {
				_ = req.Reply(true, nil)
				server, err := sftp.NewServer(ch, sftp.WithServerWorkingDirectory(mockSFTPRoot))
				if err != nil {
					_ = ch.Close()
					return
				}
				_ = server.Serve()
				_ = server.Close()
				return
			}
			_ = req.Reply(false, nil)
		default:
			_ = req.Reply(false, nil)
		}
	}
}

// ---- README demo shell -----------------------------------------------------

// mockShellPrompt is the colored prompt drawn after every mock command. The
// terminal's AI filter keeps only what follows the status line, so this is
// what a user sees once the assistant finishes a command.
func mockShellPrompt(cwd string) string {
	dir := cwd
	const home = "/home/tester"
	switch {
	case dir == "" || dir == home:
		dir = "~"
	case strings.HasPrefix(dir, home+"/"):
		dir = "~" + strings.TrimPrefix(dir, home)
	}
	return "\x1b[01;32mtester@staging-api\x1b[00m:\x1b[01;34m" + dir + "\x1b[00m$ "
}

// mockShellWelcome is the motd-style banner a new mock terminal starts with.
var mockShellWelcome = "Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 6.8.0-45-generic x86_64)\r\n\r\n" +
	" * Documentation:  https://help.ubuntu.com\r\n" +
	" * Management:     https://landscape.canonical.com\r\n" +
	" * Support:        https://ubuntu.com/pro\r\n\r\n" +
	"  System load: 0.08              Usage of /:   42% of 48.27GB\r\n" +
	"  Memory usage: 45%              Swap usage:  0%\r\n" +
	"  IPv4 address for eth0: 10.0.2.15\r\n\r\n" +
	"Last login: Sun Dec 27 08:52:10 2026 from 10.0.0.8\r\n" +
	mockShellPrompt("/home/tester")

// mockPTYRun answers the read-only checks used by the README demo and falls
// back to the small command set the other UI tests rely on.
func mockPTYRun(cmd, cwd string) (string, uint32, string) {
	crlf := func(s string) string { return strings.ReplaceAll(s, "\n", "\r\n") }
	switch strings.TrimSpace(cmd) {
	case "df -h /":
		return crlf("Filesystem      Size  Used Avail Use% Mounted on\n" +
			"/dev/sda1        48G   20G   28G  42% /\n"), 0, cwd
	case "free -h":
		return crlf("               total        used        free      shared  buff/cache   available\n" +
			"Mem:           3.8Gi       1.7Gi       387Mi        12Mi       1.8Gi       1.9Gi\n" +
			"Swap:             0B          0B          0B\n"), 0, cwd
	case "systemctl status nginx":
		return crlf("\x1b[0;32m●\x1b[0m nginx.service - A high performance web server and a reverse proxy server\n" +
			"     Loaded: loaded (/usr/lib/systemd/system/nginx.service; enabled; preset: enabled)\n" +
			"     Active: \x1b[0;32mactive (running)\x1b[0m since Mon 2026-12-14 03:12:08 UTC; 1 week 5 days ago\n" +
			"       Docs: man:nginx(8)\n" +
			"   Main PID: 842 (nginx)\n" +
			"      Tasks: 5 (limit: 4578)\n" +
			"     Memory: 8.6M (peak: 9.1M)\n" +
			"        CPU: 12ms\n" +
			"     CGroup: /system.slice/nginx.service\n" +
			"             ├─842 \"nginx: master process /usr/sbin/nginx -g daemon on; master_process on;\"\n" +
			"             ├─843 \"nginx: worker process\"\n" +
			"             └─844 \"nginx: worker process\"\n"), 0, cwd
	default:
		return defaultPTYRun(cmd, cwd)
	}
}
