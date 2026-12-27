package backend

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestAIChatsRoundTripAndValidation(t *testing.T) {
	root := filepath.Join(t.TempDir(), "nested", "chats")
	got, err := loadAIChatsFromDir(root)
	if err != nil || got != "" {
		t.Fatalf("missing directory = %q, %v; want empty", got, err)
	}

	sid := uuid.NewString()
	c1 := uuid.NewString()
	c2 := uuid.NewString()
	entryID := uuid.NewString()
	want := fmt.Sprintf(
		`{"version":1,"sessions":{%q:[{"id":%q,"title":"检查磁盘","createdAt":101,"updatedAt":202,"entries":[{"id":%q,"kind":"message","role":"user","content":"secret chat content"}],"draft":"draft-marker"},{"id":%q,"title":"第二段","createdAt":303,"updatedAt":404,"entries":[],"draft":""}]}}`,
		sid, c1, entryID, c2,
	)
	if err := saveAIChatsToDir(root, want); err != nil {
		t.Fatalf("save: %v", err)
	}

	// Conversation content is encrypted and lives in its own file.
	convFile := filepath.Join(root, sid, c1+".json")
	sealed, err := os.ReadFile(convFile)
	if err != nil {
		t.Fatalf("read conversation file: %v", err)
	}
	if !isSealedLocalData(sealed) {
		t.Fatal("conversation file is not encrypted")
	}
	if strings.Contains(string(sealed), "secret chat content") || strings.Contains(string(sealed), "draft-marker") {
		t.Fatal("conversation file leaks plaintext content")
	}

	// index.json is plaintext metadata only: no entries, drafts or message text.
	indexData, err := os.ReadFile(filepath.Join(root, sid, "index.json"))
	if err != nil {
		t.Fatalf("read index: %v", err)
	}
	if isSealedLocalData(indexData) {
		t.Fatal("index.json must stay plaintext")
	}
	for _, leak := range []string{"secret chat content", "draft-marker"} {
		if strings.Contains(string(indexData), leak) {
			t.Fatalf("index.json leaks %q", leak)
		}
	}
	var index aiChatIndex
	if err := json.Unmarshal(indexData, &index); err != nil {
		t.Fatalf("index.json is not valid JSON: %v", err)
	}
	if index.Version != 1 || len(index.Conversations) != 2 {
		t.Fatalf("index = %+v, want version 1 with 2 conversations", index)
	}
	first := index.Conversations[0]
	if first.ID != c1 || first.Title != "检查磁盘" || first.CreatedAt != 101 || first.UpdatedAt != 202 || first.EntryCount != 1 {
		t.Fatalf("first index entry = %+v", first)
	}
	if index.Conversations[1].ID != c2 || index.Conversations[1].EntryCount != 0 {
		t.Fatalf("second index entry = %+v", index.Conversations[1])
	}

	got, err = loadAIChatsFromDir(root)
	if err != nil || got != want {
		t.Fatalf("load = %q, %v; want %q", got, err, want)
	}

	// Invalid JSON is rejected and leaves the previous files untouched.
	if err := saveAIChatsToDir(root, "not json"); err == nil {
		t.Fatal("invalid JSON was accepted")
	}
	got, _ = loadAIChatsFromDir(root)
	if got != want {
		t.Fatalf("files changed after rejected save: %q", got)
	}
	// Non-UUID ids are rejected instead of becoming file paths.
	if err := saveAIChatsToDir(root, strings.Replace(want, c1, "../../escape", 1)); err == nil {
		t.Fatal("non-UUID conversation id was accepted")
	}

	// Saving a shorter document removes stale conversation files and indexes.
	onlySecond := fmt.Sprintf(`{"version":1,"sessions":{%q:[{"id":%q,"title":"only","entries":[]}]}}`, sid, c2)
	if err := saveAIChatsToDir(root, onlySecond); err != nil {
		t.Fatalf("save shorter document: %v", err)
	}
	if _, err := os.Stat(convFile); !os.IsNotExist(err) {
		t.Fatalf("stale conversation file still exists: %v", err)
	}
	got, err = loadAIChatsFromDir(root)
	if err != nil || got != onlySecond {
		t.Fatalf("load after prune = %q, %v; want %q", got, err, onlySecond)
	}
	indexData, err = os.ReadFile(filepath.Join(root, sid, "index.json"))
	if err != nil || !json.Valid(indexData) {
		t.Fatalf("index after prune: %v", err)
	}
	if err := json.Unmarshal(indexData, &index); err != nil || len(index.Conversations) != 1 || index.Conversations[0].ID != c2 {
		t.Fatalf("index after prune = %+v, %v", index, err)
	}

	// Clearing every session removes its whole folder.
	if err := saveAIChatsToDir(root, `{"version":1,"sessions":{}}`); err != nil {
		t.Fatalf("clear: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, sid)); !os.IsNotExist(err) {
		t.Fatalf("empty session folder was not removed: %v", err)
	}
	got, err = loadAIChatsFromDir(root)
	if err != nil || got != `{"version":1,"sessions":{}}` {
		t.Fatalf("load after clear = %q, %v", got, err)
	}
}

func TestAIChatsEnvOverride(t *testing.T) {
	root := filepath.Join(t.TempDir(), "custom", "chats")
	t.Setenv("FOXSHELL_AI_CHATS_DIR", root)
	sid := uuid.NewString()
	cid := uuid.NewString()
	doc := fmt.Sprintf(`{"version":1,"sessions":{%q:[{"id":%q,"title":"env","entries":[{"id":%q,"kind":"message","content":"env-marker"}],"draft":"draft-marker"}]}}`, sid, cid, uuid.NewString())
	if err := saveAIChats(doc); err != nil {
		t.Fatalf("saveAIChats: %v", err)
	}
	if got, err := loadAIChats(); err != nil || got != doc {
		t.Fatalf("loadAIChats = %q, %v; want %q", got, err, doc)
	}
	indexData, err := os.ReadFile(filepath.Join(root, sid, "index.json"))
	if err != nil || isSealedLocalData(indexData) || strings.Contains(string(indexData), "env-marker") {
		t.Fatalf("custom index.json = %q, %v", string(indexData), err)
	}
	convData, err := os.ReadFile(filepath.Join(root, sid, cid+".json"))
	if err != nil || !isSealedLocalData(convData) || strings.Contains(string(convData), "env-marker") {
		t.Fatalf("custom conversation file is not encrypted: %v", err)
	}
}
