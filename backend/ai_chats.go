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
	desired := map[string]map[string]bool{}
	for sid, conversations := range files {
		if len(conversations) == 0 {
			continue
		}
		dir := filepath.Join(root, sid)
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
		desired[sid] = want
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
	}

	// Drop stale conversation files and whole folders for sessions that no
	// longer have any persisted conversation. Only UUID-named folders below
	// our own root are touched.
	rootEntries, err := os.ReadDir(root)
	if err != nil {
		return fmt.Errorf("无法读取 AI 对话目录 %s：%v", root, err)
	}
	for _, folder := range rootEntries {
		sid := folder.Name()
		if !folder.IsDir() || !validAIID(sid) {
			continue
		}
		dir := filepath.Join(root, sid)
		want, keep := desired[sid]
		if !keep {
			if err := os.RemoveAll(dir); err != nil {
				return fmt.Errorf("无法清理 AI 对话目录 %s：%v", dir, err)
			}
			continue
		}
		items, err := os.ReadDir(dir)
		if err != nil {
			return fmt.Errorf("无法读取 AI 对话目录 %s：%v", dir, err)
		}
		for _, item := range items {
			name := item.Name()
			if item.IsDir() {
				continue
			}
			if name == aiChatIndexFileName {
				continue
			}
			isConversation := strings.HasSuffix(name, ".json") && validAIID(strings.TrimSuffix(name, ".json"))
			if (isConversation && !want[strings.TrimSuffix(name, ".json")]) || strings.HasPrefix(name, ".ai-chat-") {
				if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
					return fmt.Errorf("无法清理旧 AI 对话文件 %s：%v", filepath.Join(dir, name), err)
				}
			}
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

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"loadAIChats": loadAIChats,
		"saveAIChats": saveAIChats,
	})
}
