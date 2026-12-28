package backend

import (
	"bytes"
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

func TestAIChatSessionScopedLoadAndSave(t *testing.T) {
	root := filepath.Join(t.TempDir(), "chats")
	sid1, sid2, missing := uuid.NewString(), uuid.NewString(), uuid.NewString()
	c1, c2 := uuid.NewString(), uuid.NewString()
	e1, e2 := uuid.NewString(), uuid.NewString()
	entry1 := fmt.Sprintf(`{"id":%q,"title":"one","entries":[{"id":%q,"kind":"message","content":"session-one"}],"draft":""}`, c1, e1)
	entry2 := fmt.Sprintf(`{"id":%q,"title":"two","entries":[{"id":%q,"kind":"message","content":"session-two"}],"draft":""}`, c2, e2)
	combined := fmt.Sprintf(`{"version":1,"sessions":{%q:[%s],%q:[%s]}}`, sid1, entry1, sid2, entry2)
	want1 := fmt.Sprintf(`{"version":1,"sessions":{%q:[%s]}}`, sid1, entry1)
	want2 := fmt.Sprintf(`{"version":1,"sessions":{%q:[%s]}}`, sid2, entry2)
	if err := saveAIChatsToDir(root, combined); err != nil {
		t.Fatalf("save seed: %v", err)
	}
	if got, err := loadAIChatSessionFromDir(root, sid1); err != nil || got != want1 {
		t.Fatalf("load session 1 = %q, %v; want %q", got, err, want1)
	}
	if got, err := loadAIChatSessionFromDir(root, sid2); err != nil || got != want2 {
		t.Fatalf("load session 2 = %q, %v; want %q", got, err, want2)
	}
	if got, err := loadAIChatSessionFromDir(root, missing); err != nil || got != "" {
		t.Fatalf("missing session = %q, %v; want empty", got, err)
	}
	sid2ConvBefore, err := os.ReadFile(filepath.Join(root, sid2, c2+".json"))
	if err != nil {
		t.Fatalf("read session 2 conversation: %v", err)
	}
	sid2IndexBefore, err := os.ReadFile(filepath.Join(root, sid2, aiChatIndexFileName))
	if err != nil {
		t.Fatalf("read session 2 index: %v", err)
	}

	entry1b := fmt.Sprintf(`{"id":%q,"title":"one-updated","entries":[{"id":%q,"kind":"message","content":"session-one-v2"}],"draft":""}`, c1, uuid.NewString())
	updated1 := fmt.Sprintf(`{"version":1,"sessions":{%q:[%s]}}`, sid1, entry1b)
	if err := saveAIChatSessionToDir(root, sid1, updated1); err != nil {
		t.Fatalf("save session 1: %v", err)
	}
	if got, err := loadAIChatSessionFromDir(root, sid1); err != nil || got != updated1 {
		t.Fatalf("load updated session 1 = %q, %v; want %q", got, err, updated1)
	}
	if got, err := loadAIChatSessionFromDir(root, sid2); err != nil || got != want2 {
		t.Fatalf("session 2 changed after saving session 1: %q, %v", got, err)
	}
	sid2ConvAfter, _ := os.ReadFile(filepath.Join(root, sid2, c2+".json"))
	sid2IndexAfter, _ := os.ReadFile(filepath.Join(root, sid2, aiChatIndexFileName))
	if !bytes.Equal(sid2ConvBefore, sid2ConvAfter) || !bytes.Equal(sid2IndexBefore, sid2IndexAfter) {
		t.Fatal("saving session 1 rewrote session 2's files")
	}

	if err := saveAIChatSessionToDir(root, sid2, want1); err == nil {
		t.Fatal("saving a document for another session was accepted")
	}
	if _, err := loadAIChatSessionFromDir(root, "../escape"); err == nil {
		t.Fatal("non-UUID session id was accepted")
	}
	if err := saveAIChatSessionToDir(root, sid1, `{"version":1,"sessions":{}}`); err != nil {
		t.Fatalf("clear session 1: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, sid1)); !os.IsNotExist(err) {
		t.Fatalf("cleared session folder still exists: %v", err)
	}
	if got, err := loadAIChatSessionFromDir(root, sid2); err != nil || got != want2 {
		t.Fatalf("session 2 changed after clearing session 1: %q, %v", got, err)
	}
}

func TestAIChatConversationLazyStore(t *testing.T) {
	root := filepath.Join(t.TempDir(), "chats")
	sid := uuid.NewString()
	c1, c2 := uuid.NewString(), uuid.NewString()
	conv1 := fmt.Sprintf(`{"id":%q,"title":"first","createdAt":10,"updatedAt":20,"entries":[{"id":%q,"kind":"message","role":"user","content":"one"}],"draft":"draft-one"}`, c1, uuid.NewString())
	conv2 := fmt.Sprintf(`{"id":%q,"title":"second","createdAt":30,"updatedAt":40,"entries":[{"id":%q,"kind":"message","role":"user","content":"two"},{"id":%q,"kind":"command","command":"uname","output":"Linux","status":"done","exitCode":0}],"draft":""}`, c2, uuid.NewString(), uuid.NewString())
	seed := fmt.Sprintf(`{"version":1,"sessions":{%q:[%s,%s]}}`, sid, conv1, conv2)
	if err := saveAIChatsToDir(root, seed); err != nil {
		t.Fatalf("seed: %v", err)
	}
	indexJSON, err := loadAIChatSessionIndexFromDir(root, sid)
	if err != nil {
		t.Fatalf("load index: %v", err)
	}
	var index aiChatIndex
	if err := json.Unmarshal([]byte(indexJSON), &index); err != nil || index.Version != 1 || len(index.Conversations) != 2 {
		t.Fatalf("index = %s, %v", indexJSON, err)
	}
	if index.Conversations[0].ID != c1 || index.Conversations[1].ID != c2 || index.Conversations[1].EntryCount != 2 {
		t.Fatalf("index entries = %+v", index.Conversations)
	}
	only1, err := loadAIChatConversationFromDir(root, sid, c1)
	wantOnly1 := fmt.Sprintf(`{"version":1,"sessions":{%q:[%s]}}`, sid, conv1)
	if err != nil || only1 != wantOnly1 {
		t.Fatalf("load conversation 1 = %q, %v; want %q", only1, err, wantOnly1)
	}
	c2File := filepath.Join(root, sid, c2+".json")
	c2Before, err := os.ReadFile(c2File)
	if err != nil {
		t.Fatalf("read conversation 2: %v", err)
	}

	updated1 := fmt.Sprintf(`{"id":%q,"title":"first-updated","createdAt":10,"updatedAt":50,"entries":[{"id":%q,"kind":"message","role":"user","content":"one changed"}],"draft":""}`, c1, uuid.NewString())
	doc1 := fmt.Sprintf(`{"version":1,"sessions":{%q:[%s]}}`, sid, updated1)
	if err := saveAIChatConversationToDir(root, sid, c1, doc1); err != nil {
		t.Fatalf("save conversation 1: %v", err)
	}
	if got, err := loadAIChatConversationFromDir(root, sid, c1); err != nil || got != doc1 {
		t.Fatalf("reload conversation 1 = %q, %v; want %q", got, err, doc1)
	}
	if got, err := loadAIChatConversationFromDir(root, sid, c2); err != nil || got == "" {
		t.Fatalf("conversation 2 missing after saving 1: %v", err)
	}
	c2After, _ := os.ReadFile(c2File)
	if !bytes.Equal(c2Before, c2After) {
		t.Fatal("saving conversation 1 rewrote conversation 2's file")
	}
	indexJSON, _ = loadAIChatSessionIndexFromDir(root, sid)
	index = aiChatIndex{}
	if err := json.Unmarshal([]byte(indexJSON), &index); err != nil || len(index.Conversations) != 2 {
		t.Fatalf("index after save = %s, %v", indexJSON, err)
	}
	if index.Conversations[0].ID != c1 || index.Conversations[0].Title != "first-updated" || index.Conversations[0].UpdatedAt != 50 || index.Conversations[1].ID != c2 {
		t.Fatalf("index after save = %+v", index.Conversations)
	}
	if err := saveAIChatConversationToDir(root, sid, c2, doc1); err == nil {
		t.Fatal("saving conversation data under another id was accepted")
	}

	if err := deleteAIChatConversationFromDir(root, sid, c1); err != nil {
		t.Fatalf("delete conversation 1: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, sid, c1+".json")); !os.IsNotExist(err) {
		t.Fatalf("conversation 1 file still exists: %v", err)
	}
	if got, err := loadAIChatConversationFromDir(root, sid, c2); err != nil || got == "" {
		t.Fatalf("conversation 2 missing after deleting 1: %v", err)
	}
	if err := deleteAIChatConversationFromDir(root, sid, c2); err != nil {
		t.Fatalf("delete conversation 2: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, sid)); !os.IsNotExist(err) {
		t.Fatalf("empty session folder still exists: %v", err)
	}
	if indexJSON, err := loadAIChatSessionIndexFromDir(root, sid); err != nil || indexJSON != "" {
		t.Fatalf("index after clearing = %q, %v; want empty", indexJSON, err)
	}
}
