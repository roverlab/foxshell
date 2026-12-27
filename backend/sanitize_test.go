package backend

import (
	"path/filepath"
	"testing"
)

func TestSanitizersDropNonUUIDSyncedItems(t *testing.T) {
	const (
		sessionID  = "11111111-1111-4111-8111-111111111111"
		keyID      = "22222222-2222-4222-8222-222222222222"
		providerID = "33333333-3333-4333-8333-333333333333"
	)

	sessions := []Session{
		{ID: sessionID, Name: "有效会话", KeyId: keyID, AuthType: "key"},
		{ID: "旧会话", Name: "非 UUID"},
		{ID: "44444444-4444-4444-8444-444444444444", Name: "引用非 UUID 密钥", KeyId: "fk", AuthType: "key"},
	}
	cleanSessions, changed := sanitizeSessions(sessions)
	if !changed || len(cleanSessions) != 2 {
		t.Fatalf("sanitizeSessions = %+v, changed=%v", cleanSessions, changed)
	}
	if cleanSessions[0].ID != sessionID || cleanSessions[0].KeyId != keyID {
		t.Fatalf("valid session changed: %+v", cleanSessions[0])
	}
	if cleanSessions[1].KeyId != "" || cleanSessions[1].AuthType != "password" {
		t.Fatalf("non-UUID key reference was not cleared: %+v", cleanSessions[1])
	}

	keys := []SSHKey{{ID: keyID, Name: "有效密钥"}, {ID: "fk", Name: "非 UUID"}}
	cleanKeys, changed := sanitizeKeys(keys)
	if !changed || len(cleanKeys) != 1 || cleanKeys[0].ID != keyID {
		t.Fatalf("sanitizeKeys = %+v, changed=%v", cleanKeys, changed)
	}

	ai := AIConfig{
		ChatProvider: "p1",
		ChatModel:    "m1",
		Providers: []AIProvider{
			{ID: "p1", Name: "非 UUID", Models: []AIModel{{ID: "old-model", Name: "old"}}},
			{ID: providerID, Name: "有效供应商", Models: []AIModel{{ID: "bytecat/model-name", Name: "bytecat/model-name"}}},
		},
	}
	cleanAI, changed := sanitizeAIConfig(ai)
	if !changed || len(cleanAI.Providers) != 1 || cleanAI.Providers[0].ID != providerID {
		t.Fatalf("sanitizeAIConfig providers = %+v, changed=%v", cleanAI.Providers, changed)
	}
	// External model ids stay untouched; only the app-generated provider id is
	// validated, and the selection falls back to a surviving provider.
	if len(cleanAI.Providers[0].Models) != 1 || cleanAI.Providers[0].Models[0].ID != "bytecat/model-name" {
		t.Fatalf("external model ids were changed: %+v", cleanAI.Providers[0].Models)
	}
	if cleanAI.ChatProvider != providerID || cleanAI.ChatModel != "bytecat/model-name" {
		t.Fatalf("chat selection = %q/%q, want surviving provider", cleanAI.ChatProvider, cleanAI.ChatModel)
	}
}

func TestStoresDeleteNonUUIDItemsFromDisk(t *testing.T) {
	const (
		sessionID  = "11111111-1111-4111-8111-111111111111"
		keyID      = "22222222-2222-4222-8222-222222222222"
		providerID = "33333333-3333-4333-8333-333333333333"
	)
	dir := t.TempDir()

	sessFile := filepath.Join(dir, "sessions.json")
	t.Setenv("FOXSHELL_SESSIONS_FILE", sessFile)
	rawSessions := []Session{{ID: sessionID, Name: "保留"}, {ID: "新建会话", Name: "删除"}, {ID: "racknerd", Name: "删除"}}
	if err := saveSessionsTo(sessFile, rawSessions); err != nil {
		t.Fatal(err)
	}
	loadedSessions, err := loadSessions()
	if err != nil {
		t.Fatal(err)
	}
	if len(loadedSessions) != 1 || loadedSessions[0].ID != sessionID {
		t.Fatalf("loadSessions = %+v, want only UUID session", loadedSessions)
	}
	persistedSessions, err := loadSessionsFrom(sessFile)
	if err != nil {
		t.Fatal(err)
	}
	if len(persistedSessions) != 1 || persistedSessions[0].ID != sessionID {
		t.Fatalf("sessions file still holds non-UUID entries: %+v", persistedSessions)
	}
	// Saving through the store wrapper also drops non-UUID input.
	if err := saveSessions([]Session{{ID: sessionID, Name: "保留"}, {ID: "aliyun", Name: "删除"}}); err != nil {
		t.Fatal(err)
	}
	persistedSessions, _ = loadSessionsFrom(sessFile)
	if len(persistedSessions) != 1 || persistedSessions[0].ID != sessionID {
		t.Fatalf("saveSessions persisted non-UUID entries: %+v", persistedSessions)
	}

	keysFile := filepath.Join(dir, "keys.json")
	t.Setenv("FOXSHELL_KEYS_FILE", keysFile)
	if err := saveKeysTo(keysFile, []SSHKey{{ID: keyID, Name: "保留", PrivateKey: "A"}, {ID: "fk", Name: "删除", PrivateKey: "B"}}); err != nil {
		t.Fatal(err)
	}
	loadedKeys, err := loadKeys()
	if err != nil {
		t.Fatal(err)
	}
	if len(loadedKeys) != 1 || loadedKeys[0].ID != keyID {
		t.Fatalf("loadKeys = %+v, want only UUID key", loadedKeys)
	}
	persistedKeys, _ := loadKeysFrom(keysFile)
	if len(persistedKeys) != 1 || persistedKeys[0].ID != keyID {
		t.Fatalf("keys file still holds non-UUID entries: %+v", persistedKeys)
	}

	aiFile := filepath.Join(dir, "ai.json")
	t.Setenv("FOXSHELL_AI_CONFIG_FILE", aiFile)
	rawAI := AIConfig{
		ChatProvider: "p1",
		ChatModel:    "model-a",
		Providers: []AIProvider{
			{ID: "p1", Name: "删除", Models: []AIModel{{ID: "model-a", Name: "model-a"}}},
			{ID: providerID, Name: "保留", Models: []AIModel{{ID: "model-b", Name: "model-b"}}},
		},
	}
	if err := saveAIConfigTo(aiFile, rawAI); err != nil {
		t.Fatal(err)
	}
	loadedAI, err := loadAIConfig()
	if err != nil {
		t.Fatal(err)
	}
	if len(loadedAI.Providers) != 1 || loadedAI.Providers[0].ID != providerID {
		t.Fatalf("loadAIConfig providers = %+v, want only UUID provider", loadedAI.Providers)
	}
	if len(loadedAI.Providers[0].Models) != 1 || loadedAI.Providers[0].Models[0].ID != "model-b" {
		t.Fatalf("loadAIConfig models = %+v, want external model ids intact", loadedAI.Providers[0].Models)
	}
	if loadedAI.ChatProvider != providerID || loadedAI.ChatModel != "model-b" {
		t.Fatalf("loadAIConfig selection = %q/%q, want surviving provider/model", loadedAI.ChatProvider, loadedAI.ChatModel)
	}
	persistedAI, _ := loadAIConfigFrom(aiFile)
	if len(persistedAI.Providers) != 1 || persistedAI.Providers[0].ID != providerID {
		t.Fatalf("ai.json still holds non-UUID providers: %+v", persistedAI.Providers)
	}
}
