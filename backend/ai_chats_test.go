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

func TestAIChatWindowAndPartialUpdate(t *testing.T) {
	root := filepath.Join(t.TempDir(), "chats")
	sid := uuid.NewString()
	cid := uuid.NewString()
	entries := make([]map[string]any, 0, 100)
	for i := 0; i < 100; i++ {
		entryID := uuid.NewString()
		switch i % 3 {
		case 0:
			entries = append(entries, map[string]any{
				"id": entryID, "kind": "message", "role": "user", "content": fmt.Sprintf("question-%03d", i),
			})
		case 1:
			entries = append(entries, map[string]any{
				"id": entryID, "kind": "command", "command": fmt.Sprintf("echo %d", i),
				"status": "done", "output": "ok", "exitCode": 0,
			})
		default:
			entries = append(entries, map[string]any{
				"id": entryID, "kind": "message", "role": "assistant", "content": fmt.Sprintf("answer-%03d", i), "modelCall": true,
			})
		}
	}
	conv := map[string]any{
		"id": cid, "title": "windowed", "entries": entries, "draft": "saved-draft",
		"usage":        map[string]any{"totalPrompt": 12, "totalCompletion": 34},
		"chatProvider": "provider", "chatModel": "model", "agentSessionId": "agent-session",
		"messages":  []map[string]any{{"role": "user", "content": "context-only"}, {"role": "assistant", "content": "reply-only"}},
		"createdAt": 100, "updatedAt": 200,
	}
	doc, _ := json.Marshal(map[string]any{"version": 1, "sessions": map[string]any{sid: []any{conv}}})
	if err := saveAIChatsToDir(root, string(doc)); err != nil {
		t.Fatalf("seed: %v", err)
	}

	decodeWindow := func(got string) struct {
		Title   string            `json:"title"`
		Draft   string            `json:"draft"`
		Entries []json.RawMessage `json:"entries"`
		Start   int               `json:"start"`
		End     int               `json:"end"`
		Total   int               `json:"total"`
		Turns   int               `json:"turns"`
		Steps   int               `json:"steps"`
	} {
		var w struct {
			Title   string            `json:"title"`
			Draft   string            `json:"draft"`
			Entries []json.RawMessage `json:"entries"`
			Start   int               `json:"start"`
			End     int               `json:"end"`
			Total   int               `json:"total"`
			Turns   int               `json:"turns"`
			Steps   int               `json:"steps"`
		}
		if err := json.Unmarshal([]byte(got), &w); err != nil {
			t.Fatalf("window json = %s, %v", got, err)
		}
		return w
	}
	contentOf := func(raw json.RawMessage) string {
		var e struct {
			Content string `json:"content"`
		}
		_ = json.Unmarshal(raw, &e)
		return e.Content
	}

	latest := decodeWindow(mustAIChatWindow(t, root, sid, cid, -1, 10, 1<<20))
	if latest.Total != 100 || latest.Start != 90 || latest.End != 100 || len(latest.Entries) != 10 {
		t.Fatalf("latest window = %+v", latest)
	}
	if latest.Turns != 34 || latest.Steps != 33 {
		t.Fatalf("window counters turns=%d steps=%d, want 34/33", latest.Turns, latest.Steps)
	}
	if got := contentOf(latest.Entries[0]); got != "question-090" {
		t.Fatalf("oldest visible entry = %q, want question-090", got)
	}
	if latest.Title != "windowed" || latest.Draft != "saved-draft" {
		t.Fatalf("window metadata = %+v", latest)
	}

	older := decodeWindow(mustAIChatWindow(t, root, sid, cid, 90, 10, 1<<20))
	if older.Start != 80 || older.End != 90 || len(older.Entries) != 10 {
		t.Fatalf("older window = %+v", older)
	}
	earliest := decodeWindow(mustAIChatWindow(t, root, sid, cid, 5, 10, 1<<20))
	if earliest.Start != 0 || earliest.End != 5 || len(earliest.Entries) != 5 {
		t.Fatalf("earliest window = %+v", earliest)
	}
	tinyBudget := decodeWindow(mustAIChatWindow(t, root, sid, cid, 90, 10, 1))
	if tinyBudget.Start != 89 || tinyBudget.End != 90 || len(tinyBudget.Entries) != 1 {
		t.Fatalf("byte budget must still keep the newest entry: %+v", tinyBudget)
	}

	// Model context is loaded separately from the visible window.
	msgsJSON, err := loadAIChatMessagesFromDir(root, sid, cid)
	if err != nil {
		t.Fatalf("load messages: %v", err)
	}
	var msgs []map[string]any
	if err := json.Unmarshal([]byte(msgsJSON), &msgs); err != nil || len(msgs) != 2 || msgs[0]["content"] != "context-only" {
		t.Fatalf("messages = %s, %v", msgsJSON, err)
	}

	// Replace only the tail from entryStart; the unloaded prefix and all other
	// fields remain on disk. Messages supplied in the same patch are replaced.
	newEntryID := uuid.NewString()
	tail := []map[string]any{
		{"id": uuid.NewString(), "kind": "message", "role": "assistant", "content": "edited-095"},
		{"id": newEntryID, "kind": "command", "command": "tail", "status": "done", "output": "tail-output", "exitCode": 0},
	}
	patch, _ := json.Marshal(map[string]any{
		"title": "windowed-2", "draft": "draft-2",
		"usage": map[string]any{"totalPrompt": 99}, "chatProvider": "provider-2", "chatModel": "model-2",
		"agentSessionId": "agent-2", "executionMode": "ask", "updatedAt": 555,
		"entryStart": 95, "entries": tail,
		"messages": []map[string]any{{"role": "user", "content": "new-context"}},
	})
	if err := updateAIChatConversationToDir(root, sid, cid, string(patch)); err != nil {
		t.Fatalf("partial update: %v", err)
	}

	plain := loadStoredConversationForTest(t, root, sid, cid)
	var stored struct {
		Title         string            `json:"title"`
		Draft         string            `json:"draft"`
		ExecutionMode string            `json:"executionMode"`
		Entries       []json.RawMessage `json:"entries"`
		Messages      []json.RawMessage `json:"messages"`
	}
	if err := json.Unmarshal(plain, &stored); err != nil {
		t.Fatalf("stored conversation json: %v", err)
	}
	if stored.Title != "windowed-2" || stored.Draft != "draft-2" || len(stored.Entries) != 97 {
		t.Fatalf("stored after partial update title=%q draft=%q entries=%d", stored.Title, stored.Draft, len(stored.Entries))
	}
	if stored.ExecutionMode != AIExecutionModeAsk {
		t.Fatalf("stored executionMode = %q, want %q", stored.ExecutionMode, AIExecutionModeAsk)
	}
	if got := contentOf(stored.Entries[92]); got != "answer-092" {
		t.Fatalf("unloaded prefix entry 92 = %q, want answer-092", got)
	}
	if !strings.Contains(string(stored.Entries[94]), "echo 94") {
		t.Fatalf("unloaded prefix entry 94 = %s, want the original command", stored.Entries[94])
	}
	if got := contentOf(stored.Entries[95]); got != "edited-095" {
		t.Fatalf("tail entry 95 = %q, want edited-095", got)
	}
	if !strings.Contains(string(stored.Entries[96]), "tail-output") {
		t.Fatalf("tail entry 96 = %s", stored.Entries[96])
	}
	if len(stored.Messages) != 1 || !strings.Contains(string(stored.Messages[0]), "new-context") {
		t.Fatalf("stored messages = %s", stored.Messages)
	}
	indexJSON := mustAIChatIndex(t, root, sid)
	var index aiChatIndex
	if err := json.Unmarshal([]byte(indexJSON), &index); err != nil {
		t.Fatalf("index json: %v", err)
	}
	if len(index.Conversations) != 1 || index.Conversations[0].Title != "windowed-2" ||
		index.Conversations[0].EntryCount != 97 || index.Conversations[0].UpdatedAt != 555 {
		t.Fatalf("index after partial update = %+v", index.Conversations)
	}

	// A messages-only update leaves the entries and metadata alone.
	if err := updateAIChatConversationToDir(root, sid, cid, `{"messages":[{"role":"user","content":"only-msg"}]}`); err != nil {
		t.Fatalf("messages-only update: %v", err)
	}
	plain = loadStoredConversationForTest(t, root, sid, cid)
	var afterMessages struct {
		Title    string            `json:"title"`
		Entries  []json.RawMessage `json:"entries"`
		Messages []json.RawMessage `json:"messages"`
	}
	if err := json.Unmarshal(plain, &afterMessages); err != nil {
		t.Fatalf("stored after messages update: %v", err)
	}
	if afterMessages.Title != "windowed-2" || len(afterMessages.Entries) != 97 || len(afterMessages.Messages) != 1 {
		t.Fatalf("messages-only update changed other fields: title=%q entries=%d messages=%d",
			afterMessages.Title, len(afterMessages.Entries), len(afterMessages.Messages))
	}

	// An out-of-range entryStart is rejected without changing the file.
	if err := updateAIChatConversationToDir(root, sid, cid, `{"title":"must-not-write","entryStart":98,"entries":[]}`); err == nil {
		t.Fatal("out-of-range entryStart was accepted")
	}
	if got := loadStoredConversationForTest(t, root, sid, cid); !strings.Contains(string(got), `"windowed-2"`) {
		t.Fatalf("failed update changed the file: %s", got)
	}

	// The same partial writer creates a brand-new conversation and its index.
	cid2 := uuid.NewString()
	create, _ := json.Marshal(map[string]any{
		"title": "created", "draft": "", "entryStart": 0,
		"entries":   []map[string]any{{"id": uuid.NewString(), "kind": "message", "role": "user", "content": "first"}},
		"createdAt": 600, "updatedAt": 601,
	})
	if err := updateAIChatConversationToDir(root, sid, cid2, string(create)); err != nil {
		t.Fatalf("create through update: %v", err)
	}
	indexJSON = mustAIChatIndex(t, root, sid)
	index = aiChatIndex{}
	if err := json.Unmarshal([]byte(indexJSON), &index); err != nil || len(index.Conversations) != 2 || index.Conversations[0].ID != cid2 {
		t.Fatalf("index after create = %s, %v", indexJSON, err)
	}

	// A brand-new session directory has no index yet; the partial writer must
	// create the first conversation and its index rather than treating the
	// freshly created directory as corrupt.
	freshSID := uuid.NewString()
	freshCID := uuid.NewString()
	firstPatch, _ := json.Marshal(map[string]any{
		"title": "fresh", "draft": "", "entryStart": 0,
		"entries":   []map[string]any{{"id": uuid.NewString(), "kind": "message", "role": "user", "content": "fresh-first"}},
		"messages":  []map[string]any{{"role": "user", "content": "fresh-first"}},
		"createdAt": 700, "updatedAt": 701,
	})
	if err := updateAIChatConversationToDir(root, freshSID, freshCID, string(firstPatch)); err != nil {
		t.Fatalf("create first conversation in fresh session: %v", err)
	}
	freshWindow := decodeWindow(mustAIChatWindow(t, root, freshSID, freshCID, -1, 10, 1<<20))
	if freshWindow.Total != 1 || len(freshWindow.Entries) != 1 || freshWindow.Title != "fresh" {
		t.Fatalf("fresh window = %+v", freshWindow)
	}
	indexJSON = mustAIChatIndex(t, root, freshSID)
	index = aiChatIndex{}
	if err := json.Unmarshal([]byte(indexJSON), &index); err != nil || len(index.Conversations) != 1 || index.Conversations[0].ID != freshCID || index.Conversations[0].EntryCount != 1 {
		t.Fatalf("fresh index = %s, %v", indexJSON, err)
	}
}

func mustAIChatWindow(t *testing.T, root, sid, cid string, before, maxEntries, maxBytes int) string {
	t.Helper()
	out, err := loadAIChatWindowFromDir(root, sid, cid, before, maxEntries, maxBytes)
	if err != nil {
		t.Fatalf("load window: %v", err)
	}
	return out
}

func loadStoredConversationForTest(t *testing.T, root, sid, cid string) []byte {
	t.Helper()
	sealed, err := os.ReadFile(filepath.Join(root, sid, cid+".json"))
	if err != nil {
		t.Fatalf("read conversation: %v", err)
	}
	plain, err := openLocalData(sealed)
	if err != nil {
		t.Fatalf("open conversation: %v", err)
	}
	return plain
}

func mustAIChatIndex(t *testing.T, root, sid string) string {
	t.Helper()
	out, err := loadAIChatSessionIndexFromDir(root, sid)
	if err != nil {
		t.Fatalf("load index: %v", err)
	}
	return out
}
