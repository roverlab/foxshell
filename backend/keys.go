package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
	"golang.org/x/crypto/ssh"
)

// SSHKey is one saved private key used for public-key authentication. The
// private key's raw text (PEM / OpenSSH format) is stored inline so keys
// survive restarts and sync between machines without touching the file
// system; an optional passphrase decrypts encrypted keys.
type SSHKey struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	PrivateKey string `json:"privateKey"`
	Passphrase string `json:"passphrase,omitempty"`
	// Fingerprint of the key, captured when the key was validated; purely
	// informational and stored so the manager can display it after restarts.
	Fingerprint string `json:"fingerprint,omitempty"`
}

var (
	keysMu sync.Mutex

	testKeysOnce sync.Once
	testKeysDir  string
	testKeysErr  error
)

// testKeysFile gives test binaries a throwaway directory so tests never read
// or write the user's real keys.
func testKeysFile() (string, error) {
	testKeysOnce.Do(func() {
		dir, err := os.MkdirTemp("", "foxshell-test-keys-")
		if err != nil {
			testKeysErr = err
			return
		}
		testKeysDir = dir
	})
	if testKeysErr != nil {
		return "", testKeysErr
	}
	return filepath.Join(testKeysDir, "keys.json"), nil
}

// keysFile mirrors sessionsFile: FOXSHELL_KEYS_FILE overrides the location and
// test binaries get an isolated temporary path.
func keysFile() (string, error) {
	return localFilePath("FOXSHELL_KEYS_FILE", "keys.json", testKeysFile)
}

func loadKeysFrom(file string) ([]SSHKey, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []SSHKey{}, nil
		}
		return nil, fmt.Errorf("无法读取密钥文件 %s：%v", file, err)
	}
	data, err = openLocalData(data)
	if err != nil {
		return nil, fmt.Errorf("密钥文件 %s：%v", file, err)
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return []SSHKey{}, nil
	}
	var keys []SSHKey
	if err := json.Unmarshal(data, &keys); err != nil {
		return nil, fmt.Errorf("密钥文件 %s 格式错误：%v", file, err)
	}
	if keys == nil {
		keys = []SSHKey{}
	}
	return keys, nil
}

func saveKeysTo(file string, keys []SSHKey) error {
	if keys == nil {
		keys = []SSHKey{}
	}
	data, err := json.MarshalIndent(keys, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	data, err = sealLocalData(data)
	if err != nil {
		return fmt.Errorf("无法加密密钥文件 %s：%v", file, err)
	}
	dir := filepath.Dir(file)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("无法创建密钥目录 %s：%v", dir, err)
	}
	tmp, err := os.CreateTemp(dir, ".keys-*.tmp")
	if err != nil {
		return fmt.Errorf("无法写入密钥文件 %s：%v", file, err)
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("无法写入密钥文件 %s：%v", file, err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("无法写入密钥文件 %s：%v", file, err)
	}
	_ = os.Chmod(tmpName, 0o600)
	if err := os.Rename(tmpName, file); err != nil {
		return fmt.Errorf("无法写入密钥文件 %s：%v", file, err)
	}
	return nil
}

func loadKeys() ([]SSHKey, error) {
	keysMu.Lock()
	defer keysMu.Unlock()
	file, err := keysFile()
	if err != nil {
		return nil, err
	}
	list, err := loadKeysFrom(file)
	if err != nil {
		return nil, err
	}
	clean, changed := sanitizeKeys(list)
	if changed {
		_ = saveKeysTo(file, clean)
	}
	return clean, nil
}

func saveKeys(keys []SSHKey) error {
	keysMu.Lock()
	defer keysMu.Unlock()
	file, err := keysFile()
	if err != nil {
		return err
	}
	clean, _ := sanitizeKeys(keys)
	return saveKeysTo(file, clean)
}

// KeyCheckResult reports what validateKeyData found out about a private key.
type KeyCheckResult struct {
	OK          bool   `json:"ok"`
	Fingerprint string `json:"fingerprint"`
	Encrypted   bool   `json:"encrypted"`
	Error       string `json:"error"`
}

// validateKeyData parses a private key from its raw text and returns its
// fingerprint. When the key is encrypted and no passphrase is given, OK is
// false and Encrypted is true so the caller can ask for a passphrase and
// retry.
func validateKeyData(content, passphrase string) KeyCheckResult {
	if strings.TrimSpace(content) == "" {
		return KeyCheckResult{Error: "请粘贴私钥内容，或读入一个私钥文件。"}
	}
	signer, err := parsePrivateKey([]byte(content), []byte(passphrase))
	if err != nil {
		if _, ok := err.(*ssh.PassphraseMissingError); ok {
			return KeyCheckResult{Encrypted: true, Error: "该私钥已加密，请填写密钥口令。"}
		}
		return KeyCheckResult{Error: describeKeyError(err)}
	}
	return KeyCheckResult{
		OK:          true,
		Fingerprint: ssh.FingerprintSHA256(signer.PublicKey()),
	}
}

// localReadTextFile reads a local text file (used to pull a private key's
// content into the manager without storing its path). Files above 1 MiB are
// rejected: real keys are a few KiB.
func localReadTextFile(path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", errors.New("请填写私钥文件路径。")
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("无法读取文件：%v", err)
	}
	if info.IsDir() {
		return "", errors.New("该路径是一个目录，请选择私钥文件。")
	}
	if info.Size() > 1<<20 {
		return "", errors.New("文件超过 1 MB，不像是私钥文件。")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("无法读取文件：%v", err)
	}
	return string(data), nil
}

// localPickTextFile shows the system "open file" dialog and returns the
// chosen path ("" when the user cancels). The context argument makes the
// binding async (a promise in TSX) so the UI never blocks while the dialog
// is open; its cancellation is deliberately ignored.
func localPickTextFile(ctx context.Context) (string, error) {
	return platformPickTextFile()
}

// parsePrivateKey parses PEM private-key data, decrypting it with passphrase
// when one is given.
func parsePrivateKey(data, passphrase []byte) (ssh.Signer, error) {
	if len(passphrase) > 0 {
		return ssh.ParsePrivateKeyWithPassphrase(data, passphrase)
	}
	return ssh.ParsePrivateKey(data)
}

// describeKeyError turns private-key parse failures into an actionable line.
func describeKeyError(err error) string {
	msg := err.Error()
	switch {
	case strings.Contains(msg, "passphrase"):
		return "私钥需要口令解密，请填写密钥口令后重试。"
	case strings.Contains(msg, "no key found"), strings.Contains(msg, "invalid key"):
		return "内容不是有效的 SSH 私钥（支持 OpenSSH / PEM 格式）。"
	default:
		return "私钥解析失败：" + msg
	}
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"loadKeys":          loadKeys,
		"saveKeys":          saveKeys,
		"validateKeyData":   validateKeyData,
		"localReadTextFile": localReadTextFile,
		"localPickTextFile": localPickTextFile,
	})
}
