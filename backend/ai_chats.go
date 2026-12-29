package backend

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// AI conversation history lives under <config>/foxshell/chats:
//
//	chats/<session-id>/index.json       plaintext index (id, title, timestamps)
//	chats/<session-id>/<conversation>.json  encrypted conversation content
//
// The interface owns the conversation document shape (titles, entries,
// drafts, token usage, OpenCode agent session ids). The backend persists each
// conversation separately and keeps the readable index in step with the files.
const (
	aiChatIndexFileName = "index.json"
	aiChatIndexVersion  = 1
	aiChatsDirName      = "chats"
)

// aiChatIndexEntry is the metadata shown in index.json. It intentionally has
// no message content and no draft.
type aiChatIndexEntry struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	CreatedAt  int64  `json:"createdAt"`
	UpdatedAt  int64  `json:"updatedAt"`
	EntryCount int    `json:"entryCount"`
}

type aiChatIndex struct {
	Version       int                `json:"version"`
	Conversations []aiChatIndexEntry `json:"conversations"`
}

// aiChatIndexed is the aggregate document shape exchanged with the interface.
// Only the persisted conversation fields are read here; RawMessage keeps the
// content file's JSON exactly as the interface serialized it.
type aiChatsDocument struct {
	Version  int                          `json:"version"`
	Sessions map[string][]json.RawMessage `json:"sessions"`
}

type aiChatConversationMeta struct {
	ID        string            `json:"id"`
	Title     string            `json:"title"`
	CreatedAt int64             `json:"createdAt"`
	UpdatedAt int64             `json:"updatedAt"`
	Entries   []json.RawMessage `json:"entries"`
}

type aiChatFile struct {
	raw   []byte
	entry aiChatIndexEntry
}

var (
	aiChatsMu sync.Mutex

	testAIChatsOnce sync.Once
	testAIChatsDir  string
	testAIChatsErr  error
)

func testAIChatsRoot() (string, error) {
	testAIChatsOnce.Do(func() {
		dir, err := os.MkdirTemp("", "foxshell-test-chats-")
		if err != nil {
			testAIChatsErr = err
			return
		}
		testAIChatsDir = filepath.Join(dir, aiChatsDirName)
	})
	if testAIChatsErr != nil {
		return "", testAIChatsErr
	}
	return testAIChatsDir, nil
}

// aiChatsDir is the per-user chats directory. FOXSHELL_AI_CHATS_DIR overrides
// it; test binaries get an isolated temporary directory.
func aiChatsDir() (string, error) {
	if p := envPath("FOXSHELL_AI_CHATS_DIR"); p != "" {
		return p, nil
	}
	if testing.Testing() {
		return testAIChatsRoot()
	}
	dir, err := configBaseDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, appStorageDirName, aiChatsDirName), nil
}

func validAIID(id string) bool {
	if len(id) != 36 {
		return false
	}
	_, err := uuid.Parse(id)
	return err == nil
}

func writeAIAtomic(file string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(file)
	tmp, err := os.CreateTemp(dir, ".ai-chat-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmpName, mode); err != nil {
		return err
	}
	return os.Rename(tmpName, file)
}

// splitAIChatsDocument validates the aggregate document and splits it into
// one encrypted payload and one plaintext index entry per conversation.
func splitAIChatsDocument(data string) (map[string][]aiChatFile, error) {
	out := map[string][]aiChatFile{}
	if strings.TrimSpace(data) == "" {
		return out, nil
	}
	var doc aiChatsDocument
	if err := json.Unmarshal([]byte(data), &doc); err != nil {
		return nil, fmt.Errorf("AI 对话数据不是有效的 JSON：%v", err)
	}
	for sid, conversations := range doc.Sessions {
		if !validAIID(sid) {
			return nil, fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
		}
		seen := map[string]bool{}
		for _, raw := range conversations {
			var meta aiChatConversationMeta
			if err := json.Unmarshal(raw, &meta); err != nil {
				return nil, fmt.Errorf("AI 对话内容格式错误：%v", err)
			}
			if !validAIID(meta.ID) {
				return nil, fmt.Errorf("AI 对话 ID 不是有效的 UUID：%q", meta.ID)
			}
			if seen[meta.ID] {
				return nil, fmt.Errorf("AI 对话 ID 重复：%q", meta.ID)
			}
			seen[meta.ID] = true
			var compact bytes.Buffer
			if err := json.Compact(&compact, raw); err != nil {
				return nil, fmt.Errorf("AI 对话内容格式错误：%v", err)
			}
			out[sid] = append(out[sid], aiChatFile{
				raw: append([]byte(nil), compact.Bytes()...),
				entry: aiChatIndexEntry{
					ID:         meta.ID,
					Title:      meta.Title,
					CreatedAt:  meta.CreatedAt,
					UpdatedAt:  meta.UpdatedAt,
					EntryCount: len(meta.Entries),
				},
			})
		}
	}
	return out, nil
}

// writeAIChatSession writes one session's conversations under dir, then its
// index.json (plaintext, atomic), and prunes stale conversation files there.
func writeAIChatSession(dir string, conversations []aiChatFile) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("无法创建 AI 对话目录 %s：%v", dir, err)
	}
	want := map[string]bool{}
	index := aiChatIndex{Version: aiChatIndexVersion, Conversations: make([]aiChatIndexEntry, 0, len(conversations))}
	for _, f := range conversations {
		want[f.entry.ID] = true
		index.Conversations = append(index.Conversations, f.entry)
		path := filepath.Join(dir, f.entry.ID+".json")
		if existing, readErr := os.ReadFile(path); readErr == nil && isSealedLocalData(existing) {
			if plain, openErr := openLocalData(existing); openErr == nil && bytes.Equal(bytes.TrimSpace(plain), f.raw) {
				continue
			}
		}
		sealed, err := sealLocalData(f.raw)
		if err != nil {
			return fmt.Errorf("无法加密 AI 对话 %s：%v", path, err)
		}
		if err := writeAIAtomic(path, sealed, 0o600); err != nil {
			return fmt.Errorf("无法写入 AI 对话文件 %s：%v", path, err)
		}
	}
	indexData, err := json.MarshalIndent(index, "", "  ")
	if err != nil {
		return fmt.Errorf("无法生成 AI 对话索引：%v", err)
	}
	indexData = append(indexData, '\n')
	indexPath := filepath.Join(dir, aiChatIndexFileName)
	if existing, readErr := os.ReadFile(indexPath); readErr != nil || !bytes.Equal(existing, indexData) {
		if err := writeAIAtomic(indexPath, indexData, 0o600); err != nil {
			return fmt.Errorf("无法写入 AI 对话索引 %s：%v", indexPath, err)
		}
	}
	items, err := os.ReadDir(dir)
	if err != nil {
		return fmt.Errorf("无法读取 AI 对话目录 %s：%v", dir, err)
	}
	for _, item := range items {
		name := item.Name()
		if item.IsDir() || name == aiChatIndexFileName {
			continue
		}
		isConversation := strings.HasSuffix(name, ".json") && validAIID(strings.TrimSuffix(name, ".json"))
		if (isConversation && !want[strings.TrimSuffix(name, ".json")]) || strings.HasPrefix(name, ".ai-chat-") {
			if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
				return fmt.Errorf("无法清理旧 AI 对话文件 %s：%v", filepath.Join(dir, name), err)
			}
		}
	}
	return nil
}

// saveAIChatsToDir writes every conversation under <root>/<session>/<id>.json
// (encrypted), then its index.json (plaintext, atomic). Files and session
// folders that are no longer part of the document are removed afterwards.
func saveAIChatsToDir(root, data string) error {
	files, err := splitAIChatsDocument(data)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return fmt.Errorf("无法创建 AI 对话目录 %s：%v", root, err)
	}
	desired := map[string]bool{}
	for sid, conversations := range files {
		if len(conversations) == 0 {
			continue
		}
		if err := writeAIChatSession(filepath.Join(root, sid), conversations); err != nil {
			return err
		}
		desired[sid] = true
	}
	// Drop whole folders for sessions that no longer have any persisted
	// conversation. Only UUID-named folders below our own root are touched.
	rootEntries, err := os.ReadDir(root)
	if err != nil {
		return fmt.Errorf("无法读取 AI 对话目录 %s：%v", root, err)
	}
	for _, folder := range rootEntries {
		sid := folder.Name()
		if !folder.IsDir() || !validAIID(sid) || desired[sid] {
			continue
		}
		dir := filepath.Join(root, sid)
		if err := os.RemoveAll(dir); err != nil {
			return fmt.Errorf("无法清理 AI 对话目录 %s：%v", dir, err)
		}
	}
	return nil
}

// loadAIChatsFromDir reads each session's plaintext index and then the
// encrypted conversation files it lists, returning the aggregate document
// shape the interface expects.
func loadAIChatsFromDir(root string) (string, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}
		return "", fmt.Errorf("无法读取 AI 对话目录 %s：%v", root, err)
	}
	doc := aiChatsDocument{Version: aiChatIndexVersion, Sessions: map[string][]json.RawMessage{}}
	for _, folder := range entries {
		sid := folder.Name()
		if !folder.IsDir() || !validAIID(sid) {
			continue
		}
		dir := filepath.Join(root, sid)
		indexPath := filepath.Join(dir, aiChatIndexFileName)
		indexData, err := os.ReadFile(indexPath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return "", fmt.Errorf("AI 对话索引缺失：%s", indexPath)
			}
			return "", fmt.Errorf("无法读取 AI 对话索引 %s：%v", indexPath, err)
		}
		var index aiChatIndex
		if err := json.Unmarshal(indexData, &index); err != nil {
			return "", fmt.Errorf("AI 对话索引 %s 格式错误：%v", indexPath, err)
		}
		if index.Version != aiChatIndexVersion {
			return "", fmt.Errorf("AI 对话索引版本不受支持：%s", indexPath)
		}
		seen := map[string]bool{}
		conversations := make([]json.RawMessage, 0, len(index.Conversations))
		for _, entry := range index.Conversations {
			if !validAIID(entry.ID) {
				return "", fmt.Errorf("AI 对话索引中的 ID 不是有效的 UUID：%q", entry.ID)
			}
			if seen[entry.ID] {
				return "", fmt.Errorf("AI 对话索引中的 ID 重复：%q", entry.ID)
			}
			seen[entry.ID] = true
			path := filepath.Join(dir, entry.ID+".json")
			sealed, err := os.ReadFile(path)
			if err != nil {
				if errors.Is(err, os.ErrNotExist) {
					return "", fmt.Errorf("AI 对话索引引用的文件缺失：%s", path)
				}
				return "", fmt.Errorf("无法读取 AI 对话文件 %s：%v", path, err)
			}
			plain, err := openLocalData(sealed)
			if err != nil {
				return "", fmt.Errorf("AI 对话文件 %s：%v", path, err)
			}
			var meta aiChatConversationMeta
			if err := json.Unmarshal(plain, &meta); err != nil || meta.ID != entry.ID {
				return "", fmt.Errorf("AI 对话文件 %s 内容无效", path)
			}
			var compact bytes.Buffer
			if err := json.Compact(&compact, plain); err != nil {
				return "", fmt.Errorf("AI 对话文件 %s 内容无效：%v", path, err)
			}
			conversations = append(conversations, append([]byte(nil), compact.Bytes()...))
		}
		if len(conversations) > 0 {
			doc.Sessions[sid] = conversations
		}
	}
	out, err := json.Marshal(doc)
	if err != nil {
		return "", fmt.Errorf("无法编码 AI 对话数据：%v", err)
	}
	return string(out), nil
}

// loadAIChatSessionFromDir reads only one session's index and conversations,
// returning "" when that session has no chat directory. The interface loads
// chats per saved session on demand, so opening the app does not decrypt or
// parse every other session's history.
func loadAIChatSessionFromDir(root, sid string) (string, error) {
	if !validAIID(sid) {
		return "", fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
	}
	dir := filepath.Join(root, sid)
	indexPath := filepath.Join(dir, aiChatIndexFileName)
	indexData, err := os.ReadFile(indexPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			if _, statErr := os.Stat(dir); errors.Is(statErr, os.ErrNotExist) {
				return "", nil
			}
			return "", fmt.Errorf("AI 对话索引缺失：%s", indexPath)
		}
		return "", fmt.Errorf("无法读取 AI 对话索引 %s：%v", indexPath, err)
	}
	var index aiChatIndex
	if err := json.Unmarshal(indexData, &index); err != nil {
		return "", fmt.Errorf("AI 对话索引 %s 格式错误：%v", indexPath, err)
	}
	if index.Version != aiChatIndexVersion {
		return "", fmt.Errorf("AI 对话索引版本不受支持：%s", indexPath)
	}
	seen := map[string]bool{}
	conversations := make([]json.RawMessage, 0, len(index.Conversations))
	for _, entry := range index.Conversations {
		if !validAIID(entry.ID) {
			return "", fmt.Errorf("AI 对话索引中的 ID 不是有效的 UUID：%q", entry.ID)
		}
		if seen[entry.ID] {
			return "", fmt.Errorf("AI 对话索引中的 ID 重复：%q", entry.ID)
		}
		seen[entry.ID] = true
		path := filepath.Join(dir, entry.ID+".json")
		sealed, err := os.ReadFile(path)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return "", fmt.Errorf("AI 对话索引引用的文件缺失：%s", path)
			}
			return "", fmt.Errorf("无法读取 AI 对话文件 %s：%v", path, err)
		}
		plain, err := openLocalData(sealed)
		if err != nil {
			return "", fmt.Errorf("AI 对话文件 %s：%v", path, err)
		}
		var meta aiChatConversationMeta
		if err := json.Unmarshal(plain, &meta); err != nil || meta.ID != entry.ID {
			return "", fmt.Errorf("AI 对话文件 %s 内容无效", path)
		}
		var compact bytes.Buffer
		if err := json.Compact(&compact, plain); err != nil {
			return "", fmt.Errorf("AI 对话文件 %s 内容无效：%v", path, err)
		}
		conversations = append(conversations, append([]byte(nil), compact.Bytes()...))
	}
	if len(conversations) == 0 {
		return "", nil
	}
	doc := aiChatsDocument{Version: aiChatIndexVersion, Sessions: map[string][]json.RawMessage{sid: conversations}}
	out, err := json.Marshal(doc)
	if err != nil {
		return "", fmt.Errorf("无法编码 AI 对话数据：%v", err)
	}
	return string(out), nil
}

// saveAIChatSessionToDir replaces one session's chat directory and leaves
// every other session's files untouched.
func saveAIChatSessionToDir(root, sid, data string) error {
	if !validAIID(sid) {
		return fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
	}
	files, err := splitAIChatsDocument(data)
	if err != nil {
		return err
	}
	for other := range files {
		if other != sid {
			return fmt.Errorf("AI 对话会话 ID 不匹配：%q", other)
		}
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return fmt.Errorf("无法创建 AI 对话目录 %s：%v", root, err)
	}
	dir := filepath.Join(root, sid)
	if conversations := files[sid]; len(conversations) > 0 {
		return writeAIChatSession(dir, conversations)
	}
	if err := os.RemoveAll(dir); err != nil {
		return fmt.Errorf("无法清理 AI 对话目录 %s：%v", dir, err)
	}
	return nil
}

// readAIChatSessionIndex loads <root>/<sid>/index.json. A missing session
// directory is not an error (exists=false); a directory without its index is.
func readAIChatSessionIndex(dir string) (aiChatIndex, bool, error) {
	indexPath := filepath.Join(dir, aiChatIndexFileName)
	data, err := os.ReadFile(indexPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			if _, statErr := os.Stat(dir); errors.Is(statErr, os.ErrNotExist) {
				return aiChatIndex{Version: aiChatIndexVersion}, false, nil
			}
			return aiChatIndex{}, false, fmt.Errorf("AI 对话索引缺失：%s", indexPath)
		}
		return aiChatIndex{}, false, fmt.Errorf("无法读取 AI 对话索引 %s：%v", indexPath, err)
	}
	var index aiChatIndex
	if err := json.Unmarshal(data, &index); err != nil {
		return aiChatIndex{}, false, fmt.Errorf("AI 对话索引 %s 格式错误：%v", indexPath, err)
	}
	if index.Version != aiChatIndexVersion {
		return aiChatIndex{}, false, fmt.Errorf("AI 对话索引版本不受支持：%s", indexPath)
	}
	seen := map[string]bool{}
	for _, entry := range index.Conversations {
		if !validAIID(entry.ID) {
			return aiChatIndex{}, false, fmt.Errorf("AI 对话索引中的 ID 不是有效的 UUID：%q", entry.ID)
		}
		if seen[entry.ID] {
			return aiChatIndex{}, false, fmt.Errorf("AI 对话索引中的 ID 重复：%q", entry.ID)
		}
		seen[entry.ID] = true
	}
	return index, true, nil
}

func writeAIChatIndex(dir string, index aiChatIndex) error {
	data, err := json.MarshalIndent(index, "", "  ")
	if err != nil {
		return fmt.Errorf("无法生成 AI 对话索引：%v", err)
	}
	data = append(data, '\n')
	indexPath := filepath.Join(dir, aiChatIndexFileName)
	if existing, readErr := os.ReadFile(indexPath); readErr == nil && bytes.Equal(existing, data) {
		return nil
	}
	if err := writeAIAtomic(indexPath, data, 0o600); err != nil {
		return fmt.Errorf("无法写入 AI 对话索引 %s：%v", indexPath, err)
	}
	return nil
}

// loadAIChatSessionIndexFromDir returns the plaintext metadata index of one
// session without decrypting any conversation content.
func loadAIChatSessionIndexFromDir(root, sid string) (string, error) {
	if !validAIID(sid) {
		return "", fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
	}
	dir := filepath.Join(root, sid)
	index, exists, err := readAIChatSessionIndex(dir)
	if err != nil {
		return "", err
	}
	if !exists {
		return "", nil
	}
	out, err := json.Marshal(index)
	if err != nil {
		return "", fmt.Errorf("无法编码 AI 对话索引：%v", err)
	}
	return string(out), nil
}

// loadAIChatConversationFromDir decrypts only one conversation.
func loadAIChatConversationFromDir(root, sid, cid string) (string, error) {
	if !validAIID(sid) {
		return "", fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
	}
	if !validAIID(cid) {
		return "", fmt.Errorf("AI 对话 ID 不是有效的 UUID：%q", cid)
	}
	dir := filepath.Join(root, sid)
	index, exists, err := readAIChatSessionIndex(dir)
	if err != nil {
		return "", err
	}
	found := false
	for _, entry := range index.Conversations {
		if entry.ID == cid {
			found = true
			break
		}
	}
	if !exists || !found {
		return "", fmt.Errorf("AI 对话索引中没有该对话：%s", cid)
	}
	path := filepath.Join(dir, cid+".json")
	sealed, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("AI 对话索引引用的文件缺失：%s", path)
		}
		return "", fmt.Errorf("无法读取 AI 对话文件 %s：%v", path, err)
	}
	plain, err := openLocalData(sealed)
	if err != nil {
		return "", fmt.Errorf("AI 对话文件 %s：%v", path, err)
	}
	var meta aiChatConversationMeta
	if err := json.Unmarshal(plain, &meta); err != nil || meta.ID != cid {
		return "", fmt.Errorf("AI 对话文件 %s 内容无效", path)
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, plain); err != nil {
		return "", fmt.Errorf("AI 对话文件 %s 内容无效：%v", path, err)
	}
	doc := aiChatsDocument{
		Version:  aiChatIndexVersion,
		Sessions: map[string][]json.RawMessage{sid: {json.RawMessage(append([]byte(nil), compact.Bytes()...))}},
	}
	out, err := json.Marshal(doc)
	if err != nil {
		return "", fmt.Errorf("无法编码 AI 对话数据：%v", err)
	}
	return string(out), nil
}

// aiChatStoredConversation is the encrypted on-disk conversation shape. It is
// kept separate from the aggregate document so a windowed update can merge a
// changed tail without reading or rewriting any other conversation.
type aiChatStoredConversation struct {
	ID             string            `json:"id"`
	Title          string            `json:"title"`
	Entries        []json.RawMessage `json:"entries"`
	Draft          string            `json:"draft"`
	Usage          json.RawMessage   `json:"usage"`
	ChatProvider   string            `json:"chatProvider"`
	ChatModel      string            `json:"chatModel"`
	AgentSessionID string            `json:"agentSessionId"`
	ExecutionMode  *string           `json:"executionMode,omitempty"`
	Messages       []json.RawMessage `json:"messages"`
	CreatedAt      int64             `json:"createdAt"`
	UpdatedAt      int64             `json:"updatedAt"`
}

// aiChatWindowResponse carries only one bounded slice of a conversation plus
// small metadata and aggregate counters. The interface never receives the
// unloaded entries or the model context from this call.
type aiChatWindowResponse struct {
	ID             string            `json:"id"`
	Title          string            `json:"title"`
	Draft          string            `json:"draft"`
	Usage          json.RawMessage   `json:"usage"`
	ChatProvider   string            `json:"chatProvider"`
	ChatModel      string            `json:"chatModel"`
	AgentSessionID string            `json:"agentSessionId"`
	ExecutionMode  *string           `json:"executionMode,omitempty"`
	CreatedAt      int64             `json:"createdAt"`
	UpdatedAt      int64             `json:"updatedAt"`
	Entries        []json.RawMessage `json:"entries"`
	Start          int               `json:"start"`
	End            int               `json:"end"`
	Total          int               `json:"total"`
	Turns          int               `json:"turns"`
	Steps          int               `json:"steps"`
}

// aiChatConversationUpdate is the partial write shape used by the windowed
// interface. Pointer fields distinguish "leave unchanged" from setting an
// empty string; entries replace the stored tail from entryStart onward.
type aiChatConversationUpdate struct {
	Title          *string            `json:"title,omitempty"`
	Draft          *string            `json:"draft,omitempty"`
	Usage          json.RawMessage    `json:"usage,omitempty"`
	ChatProvider   *string            `json:"chatProvider,omitempty"`
	ChatModel      *string            `json:"chatModel,omitempty"`
	AgentSessionID *string            `json:"agentSessionId,omitempty"`
	ExecutionMode  *string            `json:"executionMode,omitempty"`
	CreatedAt      *int64             `json:"createdAt,omitempty"`
	UpdatedAt      *int64             `json:"updatedAt,omitempty"`
	EntryStart     *int               `json:"entryStart,omitempty"`
	Entries        *[]json.RawMessage `json:"entries,omitempty"`
	Messages       json.RawMessage    `json:"messages,omitempty"`
}

// readAIChatConversationPlain decrypts one indexed conversation. It is shared
// by the window and model-context readers so both enforce the same index and
// id validation without touching other files.
func readAIChatConversationPlain(root, sid, cid string) ([]byte, error) {
	if !validAIID(sid) {
		return nil, fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
	}
	if !validAIID(cid) {
		return nil, fmt.Errorf("AI 对话 ID 不是有效的 UUID：%q", cid)
	}
	dir := filepath.Join(root, sid)
	index, exists, err := readAIChatSessionIndex(dir)
	if err != nil {
		return nil, err
	}
	found := false
	for _, entry := range index.Conversations {
		if entry.ID == cid {
			found = true
			break
		}
	}
	if !exists || !found {
		return nil, fmt.Errorf("AI 对话索引中没有该对话：%s", cid)
	}
	path := filepath.Join(dir, cid+".json")
	sealed, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("AI 对话索引引用的文件缺失：%s", path)
		}
		return nil, fmt.Errorf("无法读取 AI 对话文件 %s：%v", path, err)
	}
	plain, err := openLocalData(sealed)
	if err != nil {
		return nil, fmt.Errorf("AI 对话文件 %s：%v", path, err)
	}
	var meta aiChatConversationMeta
	if err := json.Unmarshal(plain, &meta); err != nil || meta.ID != cid {
		return nil, fmt.Errorf("AI 对话文件 %s 内容无效", path)
	}
	return plain, nil
}

// loadAIChatWindowFromDir returns the bounded entries slice ending at before
// (the newest entries when before < 0), clamped by maxEntries and maxBytes.
// The newest entry of a non-empty window is always included even if it alone
// exceeds the byte budget, so a large tool output cannot make progress stall.
func loadAIChatWindowFromDir(root, sid, cid string, before, maxEntries, maxBytes int) (string, error) {
	plain, err := readAIChatConversationPlain(root, sid, cid)
	if err != nil {
		return "", err
	}
	var stored aiChatStoredConversation
	if err := json.Unmarshal(plain, &stored); err != nil {
		return "", fmt.Errorf("AI 对话文件内容无效：%v", err)
	}
	if maxEntries <= 0 {
		maxEntries = 40
	}
	total := len(stored.Entries)
	end := total
	if before >= 0 && before < total {
		end = before
	}
	start := end
	budget := 0
	for start > 0 && end-start < maxEntries {
		size := len(stored.Entries[start-1])
		if end-start > 0 && maxBytes > 0 && budget+size > maxBytes {
			break
		}
		budget += size
		start--
	}
	entries := stored.Entries[start:end]
	if entries == nil {
		entries = []json.RawMessage{}
	}
	turns, steps := 0, 0
	for _, raw := range stored.Entries {
		var e struct {
			Kind      string `json:"kind"`
			Role      string `json:"role"`
			ModelCall bool   `json:"modelCall"`
		}
		if json.Unmarshal(raw, &e) != nil {
			continue
		}
		switch {
		case e.Kind == "message" && e.Role == "user":
			turns++
		case e.Kind == "message" && e.Role == "assistant" && e.ModelCall:
			steps++
		}
	}
	out, err := json.Marshal(aiChatWindowResponse{
		ID:             stored.ID,
		Title:          stored.Title,
		Draft:          stored.Draft,
		Usage:          stored.Usage,
		ChatProvider:   stored.ChatProvider,
		ChatModel:      stored.ChatModel,
		AgentSessionID: stored.AgentSessionID,
		ExecutionMode:  stored.ExecutionMode,
		CreatedAt:      stored.CreatedAt,
		UpdatedAt:      stored.UpdatedAt,
		Entries:        entries,
		Start:          start,
		End:            end,
		Total:          total,
		Turns:          turns,
		Steps:          steps,
	})
	if err != nil {
		return "", fmt.Errorf("无法编码 AI 对话窗口：%v", err)
	}
	return string(out), nil
}

// loadAIChatMessagesFromDir returns only the model context for one
// conversation. Older conversations that stored only display entries get the
// same message fallback the interface used when restoring a full document.
func loadAIChatMessagesFromDir(root, sid, cid string) (string, error) {
	plain, err := readAIChatConversationPlain(root, sid, cid)
	if err != nil {
		return "", err
	}
	var stored struct {
		Entries  []json.RawMessage `json:"entries"`
		Messages []json.RawMessage `json:"messages"`
	}
	if err := json.Unmarshal(plain, &stored); err != nil {
		return "", fmt.Errorf("AI 对话文件内容无效：%v", err)
	}
	messages := stored.Messages
	if len(messages) == 0 {
		messages = []json.RawMessage{}
		for _, raw := range stored.Entries {
			var e struct {
				Kind    string `json:"kind"`
				Role    string `json:"role"`
				Content string `json:"content"`
			}
			if json.Unmarshal(raw, &e) != nil || e.Kind != "message" {
				continue
			}
			msg, err := json.Marshal(struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			}{Role: e.Role, Content: e.Content})
			if err != nil {
				return "", fmt.Errorf("无法编码 AI 对话上下文：%v", err)
			}
			messages = append(messages, msg)
		}
	}
	if messages == nil {
		messages = []json.RawMessage{}
	}
	out, err := json.Marshal(messages)
	if err != nil {
		return "", fmt.Errorf("无法编码 AI 对话上下文：%v", err)
	}
	return string(out), nil
}

func compactRawJSONItems(items []json.RawMessage) ([]json.RawMessage, error) {
	out := make([]json.RawMessage, 0, len(items))
	for _, item := range items {
		var compact bytes.Buffer
		if err := json.Compact(&compact, item); err != nil {
			return nil, err
		}
		out = append(out, append(json.RawMessage(nil), compact.Bytes()...))
	}
	return out, nil
}

// updateAIChatConversationToDir merges one partial update into an encrypted
// conversation file and refreshes only that conversation's index entry. Entry
// writes replace stored entries from entryStart to the end; the prefix that is
// no longer in interface memory stays untouched on disk. A missing Messages
// field leaves the stored model context alone.
func updateAIChatConversationToDir(root, sid, cid, patch string) error {
	if !validAIID(sid) {
		return fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
	}
	if !validAIID(cid) {
		return fmt.Errorf("AI 对话 ID 不是有效的 UUID：%q", cid)
	}
	var update aiChatConversationUpdate
	if err := json.Unmarshal([]byte(patch), &update); err != nil {
		return fmt.Errorf("AI 对话更新数据无效：%v", err)
	}
	dir := filepath.Join(root, sid)
	path := filepath.Join(dir, cid+".json")
	stored := aiChatStoredConversation{ID: cid}
	existing, err := os.ReadFile(path)
	if err == nil {
		plain, openErr := openLocalData(existing)
		if openErr != nil {
			return fmt.Errorf("AI 对话文件 %s：%v", path, openErr)
		}
		if err := json.Unmarshal(plain, &stored); err != nil || stored.ID != cid {
			return fmt.Errorf("AI 对话文件 %s 内容无效", path)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("无法读取 AI 对话文件 %s：%v", path, err)
	} else {
		stored.Title = "新对话"
	}
	if stored.Entries == nil {
		stored.Entries = []json.RawMessage{}
	}
	if stored.Messages == nil {
		stored.Messages = []json.RawMessage{}
	}
	if update.Title != nil {
		stored.Title = *update.Title
	}
	if update.Draft != nil {
		stored.Draft = *update.Draft
	}
	if update.ChatProvider != nil {
		stored.ChatProvider = *update.ChatProvider
	}
	if update.ChatModel != nil {
		stored.ChatModel = *update.ChatModel
	}
	if update.AgentSessionID != nil {
		stored.AgentSessionID = *update.AgentSessionID
	}
	if update.ExecutionMode != nil {
		mode := normalizeAIExecutionMode(*update.ExecutionMode)
		stored.ExecutionMode = &mode
	}
	if update.CreatedAt != nil {
		stored.CreatedAt = *update.CreatedAt
	}
	if update.UpdatedAt != nil {
		stored.UpdatedAt = *update.UpdatedAt
	}
	if len(update.Usage) > 0 {
		var usage any
		if err := json.Unmarshal(update.Usage, &usage); err != nil {
			return fmt.Errorf("AI 对话用量数据无效：%v", err)
		}
		var compact bytes.Buffer
		if err := json.Compact(&compact, update.Usage); err != nil {
			return fmt.Errorf("AI 对话用量数据无效：%v", err)
		}
		stored.Usage = append(json.RawMessage(nil), compact.Bytes()...)
	}
	if update.Entries != nil {
		start := 0
		if update.EntryStart != nil {
			start = *update.EntryStart
		}
		if start < 0 || start > len(stored.Entries) {
			return fmt.Errorf("AI 对话条目起点 %d 超出范围（共 %d 条）", start, len(stored.Entries))
		}
		tail, err := compactRawJSONItems(*update.Entries)
		if err != nil {
			return fmt.Errorf("AI 对话条目无效：%v", err)
		}
		merged := make([]json.RawMessage, 0, start+len(tail))
		merged = append(merged, stored.Entries[:start]...)
		merged = append(merged, tail...)
		stored.Entries = merged
	}
	if len(update.Messages) > 0 {
		var messages []json.RawMessage
		if err := json.Unmarshal(update.Messages, &messages); err != nil {
			return fmt.Errorf("AI 对话上下文无效：%v", err)
		}
		if messages == nil {
			messages = []json.RawMessage{}
		}
		compact, err := compactRawJSONItems(messages)
		if err != nil {
			return fmt.Errorf("AI 对话上下文无效：%v", err)
		}
		stored.Messages = compact
	}
	if stored.Title == "" {
		stored.Title = "新对话"
	}
	raw, err := json.Marshal(stored)
	if err != nil {
		return fmt.Errorf("无法编码 AI 对话：%v", err)
	}
	// Read the index before creating the session directory: a missing
	// directory is a valid first conversation, while a present directory
	// without index.json is corruption.
	index, _, err := readAIChatSessionIndex(dir)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("无法创建 AI 对话目录 %s：%v", dir, err)
	}
	sealed, err := sealLocalData(raw)
	if err != nil {
		return fmt.Errorf("无法加密 AI 对话 %s：%v", path, err)
	}
	if err := writeAIAtomic(path, sealed, 0o600); err != nil {
		return fmt.Errorf("无法写入 AI 对话文件 %s：%v", path, err)
	}
	entry := aiChatIndexEntry{
		ID:         cid,
		Title:      stored.Title,
		CreatedAt:  stored.CreatedAt,
		UpdatedAt:  stored.UpdatedAt,
		EntryCount: len(stored.Entries),
	}
	found := false
	for i := range index.Conversations {
		if index.Conversations[i].ID == cid {
			index.Conversations[i] = entry
			found = true
			break
		}
	}
	if !found {
		index.Conversations = append([]aiChatIndexEntry{entry}, index.Conversations...)
	}
	index.Version = aiChatIndexVersion
	return writeAIChatIndex(dir, index)
}

// saveAIChatConversationToDir writes one conversation file and updates its
// index entry without touching any other conversation.
func saveAIChatConversationToDir(root, sid, cid, data string) error {
	if !validAIID(sid) {
		return fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
	}
	if !validAIID(cid) {
		return fmt.Errorf("AI 对话 ID 不是有效的 UUID：%q", cid)
	}
	files, err := splitAIChatsDocument(data)
	if err != nil {
		return err
	}
	var conversation *aiChatFile
	for other, list := range files {
		if other != sid {
			return fmt.Errorf("AI 对话会话 ID 不匹配：%q", other)
		}
		for i := range list {
			if list[i].entry.ID != cid {
				return fmt.Errorf("AI 对话 ID 不匹配：%q", list[i].entry.ID)
			}
			conversation = &list[i]
		}
	}
	if conversation == nil {
		return errors.New("AI 对话数据为空")
	}
	dir := filepath.Join(root, sid)
	index, _, err := readAIChatSessionIndex(dir)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("无法创建 AI 对话目录 %s：%v", dir, err)
	}
	path := filepath.Join(dir, cid+".json")
	needsWrite := true
	if existing, readErr := os.ReadFile(path); readErr == nil && isSealedLocalData(existing) {
		if plain, openErr := openLocalData(existing); openErr == nil && bytes.Equal(bytes.TrimSpace(plain), conversation.raw) {
			needsWrite = false
		}
	}
	if needsWrite {
		sealed, err := sealLocalData(conversation.raw)
		if err != nil {
			return fmt.Errorf("无法加密 AI 对话 %s：%v", path, err)
		}
		if err := writeAIAtomic(path, sealed, 0o600); err != nil {
			return fmt.Errorf("无法写入 AI 对话文件 %s：%v", path, err)
		}
	}
	entry := conversation.entry
	updated := false
	for i := range index.Conversations {
		if index.Conversations[i].ID == cid {
			index.Conversations[i] = entry
			updated = true
			break
		}
	}
	if !updated {
		index.Conversations = append([]aiChatIndexEntry{entry}, index.Conversations...)
	}
	index.Version = aiChatIndexVersion
	return writeAIChatIndex(dir, index)
}

// deleteAIChatConversationFromDir removes one conversation file and its index entry.
func deleteAIChatConversationFromDir(root, sid, cid string) error {
	if !validAIID(sid) {
		return fmt.Errorf("AI 对话所属会话 ID 不是有效的 UUID：%q", sid)
	}
	if !validAIID(cid) {
		return fmt.Errorf("AI 对话 ID 不是有效的 UUID：%q", cid)
	}
	dir := filepath.Join(root, sid)
	index, exists, err := readAIChatSessionIndex(dir)
	if err != nil {
		return err
	}
	if !exists {
		return nil
	}
	if err := os.Remove(filepath.Join(dir, cid+".json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("无法删除 AI 对话文件：%v", err)
	}
	kept := make([]aiChatIndexEntry, 0, len(index.Conversations))
	for _, entry := range index.Conversations {
		if entry.ID != cid {
			kept = append(kept, entry)
		}
	}
	if len(kept) == 0 {
		if err := os.RemoveAll(dir); err != nil {
			return fmt.Errorf("无法清理 AI 对话目录 %s：%v", dir, err)
		}
		return nil
	}
	index.Conversations = kept
	return writeAIChatIndex(dir, index)
}

// loadAIChats reads the per-conversation chat store.
func loadAIChats() (string, error) {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return "", err
	}
	return loadAIChatsFromDir(root)
}

func saveAIChats(data string) error {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return err
	}
	return saveAIChatsToDir(root, data)
}

// loadAIChatSession reads only one saved session's conversations.
func loadAIChatSession(sessionID string) (string, error) {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return "", err
	}
	return loadAIChatSessionFromDir(root, sessionID)
}

// saveAIChatSession replaces only one saved session's conversations.
func saveAIChatSession(sessionID, data string) error {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return err
	}
	return saveAIChatSessionToDir(root, sessionID, data)
}

func loadAIChatIndex(sessionID string) (string, error) {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return "", err
	}
	return loadAIChatSessionIndexFromDir(root, sessionID)
}

func loadAIChatConversation(sessionID, conversationID string) (string, error) {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return "", err
	}
	return loadAIChatConversationFromDir(root, sessionID, conversationID)
}

func saveAIChatConversation(sessionID, conversationID, data string) error {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return err
	}
	return saveAIChatConversationToDir(root, sessionID, conversationID, data)
}

func deleteAIChatConversation(sessionID, conversationID string) error {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return err
	}
	return deleteAIChatConversationFromDir(root, sessionID, conversationID)
}

// loadAIChatWindow reads one bounded slice of a conversation for the visible
// window; before < 0 means the newest entries.
func loadAIChatWindow(sessionID, conversationID string, before, maxEntries, maxBytes int) (string, error) {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return "", err
	}
	return loadAIChatWindowFromDir(root, sessionID, conversationID, before, maxEntries, maxBytes)
}

// loadAIChatMessages reads only the model context used to continue a
// conversation, so the interface does not keep it between turns.
func loadAIChatMessages(sessionID, conversationID string) (string, error) {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return "", err
	}
	return loadAIChatMessagesFromDir(root, sessionID, conversationID)
}

// updateAIChatConversation merges metadata, a bounded entry tail and optional
// model context into one conversation without touching its unloaded prefix.
func updateAIChatConversation(sessionID, conversationID, patch string) error {
	aiChatsMu.Lock()
	defer aiChatsMu.Unlock()
	root, err := aiChatsDir()
	if err != nil {
		return err
	}
	return updateAIChatConversationToDir(root, sessionID, conversationID, patch)
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"loadAIChats":              loadAIChats,
		"saveAIChats":              saveAIChats,
		"loadAIChatSession":        loadAIChatSession,
		"saveAIChatSession":        saveAIChatSession,
		"loadAIChatIndex":          loadAIChatIndex,
		"loadAIChatConversation":   loadAIChatConversation,
		"loadAIChatWindow":         loadAIChatWindow,
		"loadAIChatMessages":       loadAIChatMessages,
		"updateAIChatConversation": updateAIChatConversation,
		"saveAIChatConversation":   saveAIChatConversation,
		"deleteAIChatConversation": deleteAIChatConversation,
		"releaseMemory":            scheduleMemoryRelease,
	})
}
