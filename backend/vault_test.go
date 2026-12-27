package backend

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/denisbrodbeck/machineid"
)

func TestLocalVaultKeyUsesMachineID(t *testing.T) {
	key, err := localVaultKey()
	if err != nil {
		t.Skipf("machine id unavailable in this environment: %v", err)
	}
	protected, err := machineid.ProtectedID(localVaultAppID)
	if err != nil {
		t.Skipf("machine id unavailable in this environment: %v", err)
	}
	want := sha256.Sum256([]byte(localVaultAppID + "|aes-256-gcm-v1|" + protected))
	if !bytes.Equal(key, want[:]) {
		t.Fatal("local data key is not derived from machineid.ProtectedID")
	}
}

func TestLocalVaultRoundTripTamperAndRejectsPlaintext(t *testing.T) {
	plain := []byte(`{"password":"s3cret-value","token":"sk-test-token"}`)
	sealed, err := sealLocalData(plain)
	if err != nil {
		t.Fatalf("sealLocalData: %v", err)
	}
	if !isSealedLocalData(sealed) {
		t.Fatalf("sealed data lacks vault prefix: %q", sealed)
	}
	if !bytes.HasPrefix(sealed, []byte("FOXSHELL-VAULT-V1:")) {
		t.Fatalf("sealed data does not use the foxshell vault prefix: %q", sealed)
	}
	if bytes.Contains(sealed, []byte("s3cret-value")) || bytes.Contains(sealed, []byte("sk-test-token")) {
		t.Fatal("sealed data leaks plaintext")
	}
	opened, err := openLocalData(sealed)
	if err != nil || !bytes.Equal(opened, plain) {
		t.Fatalf("openLocalData = %q, %v; want original plaintext", opened, err)
	}

	// Every seal uses a fresh nonce, so identical input yields distinct files.
	again, err := sealLocalData(plain)
	if err != nil {
		t.Fatalf("sealLocalData second time: %v", err)
	}
	if bytes.Equal(sealed, again) {
		t.Fatal("two encryptions of the same plaintext are identical")
	}

	// Tampering with the ciphertext must fail authentication.
	payload, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(strings.TrimSpace(string(sealed)), localVaultPrefix))
	if err != nil || len(payload) == 0 {
		t.Fatalf("decode sealed payload: %v", err)
	}
	payload[len(payload)-1] ^= 0x01
	tampered := append([]byte(localVaultPrefix), base64.StdEncoding.EncodeToString(payload)...)
	tampered = append(tampered, '\n')
	if _, err := openLocalData(tampered); err == nil {
		t.Fatal("tampered vault data was accepted")
	}

	// Unencrypted data is rejected rather than read or converted.
	plaintext := []byte(`[{"id":"plain","password":"plain-secret"}]`)
	if _, err := openLocalData(plaintext); err == nil || !strings.Contains(err.Error(), "不是 FoxShell 加密格式") {
		t.Fatalf("openLocalData(plaintext) err = %v, want unsupported format error", err)
	}
}

func TestStorageFilesEncryptedAtRest(t *testing.T) {
	if _, err := localVaultKey(); err != nil {
		t.Skipf("machine id unavailable in this environment: %v", err)
	}
	dir := t.TempDir()
	assertSealed := func(name, plainMarker string) []byte {
		t.Helper()
		raw, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		if !isSealedLocalData(raw) {
			t.Fatalf("%s is not encrypted: %q", name, raw)
		}
		if strings.Contains(string(raw), plainMarker) {
			t.Fatalf("%s leaks plaintext marker %q", name, plainMarker)
		}
		return raw
	}

	sessFile := filepath.Join(dir, "sessions.json")
	if err := saveSessionsTo(sessFile, []Session{{ID: "s1", Name: "n", Host: "h", Password: "ssh-secret-marker"}}); err != nil {
		t.Fatalf("saveSessionsTo: %v", err)
	}
	assertSealed(sessFile, "ssh-secret-marker")
	if got, err := loadSessionsFrom(sessFile); err != nil || len(got) != 1 || got[0].Password != "ssh-secret-marker" {
		t.Fatalf("loadSessionsFrom after encryption = %+v, %v", got, err)
	}

	keysFile := filepath.Join(dir, "keys.json")
	if err := saveKeysTo(keysFile, []SSHKey{{ID: "k1", Name: "k", PrivateKey: "PRIVATE-KEY-MARKER"}}); err != nil {
		t.Fatalf("saveKeysTo: %v", err)
	}
	assertSealed(keysFile, "PRIVATE-KEY-MARKER")
	if got, err := loadKeysFrom(keysFile); err != nil || len(got) != 1 || got[0].PrivateKey != "PRIVATE-KEY-MARKER" {
		t.Fatalf("loadKeysFrom after encryption = %+v, %v", got, err)
	}

	aiFile := filepath.Join(dir, "ai.json")
	if err := saveAIConfigTo(aiFile, AIConfig{Providers: []AIProvider{{ID: "p1", Name: "P", APIToken: "api-secret-marker"}}}); err != nil {
		t.Fatalf("saveAIConfigTo: %v", err)
	}
	assertSealed(aiFile, "api-secret-marker")
	if got, err := loadAIConfigFrom(aiFile); err != nil || len(got.Providers) != 1 || got.Providers[0].APIToken != "api-secret-marker" {
		t.Fatalf("loadAIConfigFrom after encryption = %+v, %v", got, err)
	}

	chatsDir := filepath.Join(dir, "chats")
	chatSession := "11111111-1111-4111-8111-111111111111"
	chatID := "22222222-2222-4222-8222-222222222222"
	chatsPlain := `{"version":1,"sessions":{"11111111-1111-4111-8111-111111111111":[{"id":"22222222-2222-4222-8222-222222222222","draft":"draft-secret-marker"}]}}`
	if err := saveAIChatsToDir(chatsDir, chatsPlain); err != nil {
		t.Fatalf("saveAIChatsToDir: %v", err)
	}
	assertSealed(filepath.Join(chatsDir, chatSession, chatID+".json"), "draft-secret-marker")
	indexData, err := os.ReadFile(filepath.Join(chatsDir, chatSession, "index.json"))
	if err != nil || isSealedLocalData(indexData) || strings.Contains(string(indexData), "draft-secret-marker") {
		t.Fatalf("chat index.json should be plaintext metadata only: %q, %v", string(indexData), err)
	}
	if got, err := loadAIChatsFromDir(chatsDir); err != nil || got != chatsPlain {
		t.Fatalf("loadAIChatsFromDir after encryption = %q, %v", got, err)
	}

	syncFile := filepath.Join(dir, "sync.json")
	t.Setenv("FOXSHELL_SYNC_FILE", syncFile)
	if err := saveSyncConfig(SyncConfig{Token: "sync-token-marker", GistId: "g1", Password: "sync-password-marker"}); err != nil {
		t.Fatalf("saveSyncConfig: %v", err)
	}
	assertSealed(syncFile, "sync-password-marker")
	if got, err := loadSyncConfig(); err != nil || got.Token != "sync-token-marker" || got.Password != "sync-password-marker" {
		t.Fatalf("loadSyncConfig after encryption = %+v, %v", got, err)
	}
}
