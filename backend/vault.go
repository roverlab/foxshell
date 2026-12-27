package backend

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"

	"github.com/denisbrodbeck/machineid"
)

// Local data files (sessions, keys, AI config, AI chats, sync config) are
// encrypted at rest with AES-256-GCM. The key is derived from this machine's
// OS machine ID through github.com/denisbrodbeck/machineid's ProtectedID:
// the raw OS ID never leaves the library, and copying a data file to another
// machine makes it unreadable.
const (
	localVaultPrefix = "FOXSHELL-VAULT-V1:"
	// App-specific identifier fed to ProtectedID so the derived value cannot
	// be correlated with other applications using the raw machine ID.
	localVaultAppID = "dev.nsgo.foxshell.local-data-vault"
)

var localVault = struct {
	sync.Once
	key []byte
	err error
}{}

func deriveLocalVaultKey(appID string) ([]byte, error) {
	protected, err := machineid.ProtectedID(appID)
	if err != nil {
		return nil, fmt.Errorf("无法读取机器 ID：%v", err)
	}
	if strings.TrimSpace(protected) == "" {
		return nil, errors.New("机器 ID 为空")
	}
	sum := sha256.Sum256([]byte(appID + "|aes-256-gcm-v1|" + protected))
	return sum[:], nil
}

func localVaultKey() ([]byte, error) {
	localVault.Do(func() {
		localVault.key, localVault.err = deriveLocalVaultKey(localVaultAppID)
	})
	return localVault.key, localVault.err
}

func isSealedLocalData(data []byte) bool {
	return bytes.HasPrefix(data, []byte(localVaultPrefix))
}

// sealLocalData encrypts plaintext into the self-describing vault envelope.
func sealLocalData(plain []byte) ([]byte, error) {
	key, err := localVaultKey()
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("无法初始化本机数据加密：%v", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("无法初始化本机数据加密：%v", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, fmt.Errorf("无法生成加密随机数：%v", err)
	}
	sealed := gcm.Seal(nil, nonce, plain, []byte(localVaultPrefix))
	payload := append(nonce, sealed...)
	out := make([]byte, 0, len(localVaultPrefix)+base64.StdEncoding.EncodedLen(len(payload))+1)
	out = append(out, localVaultPrefix...)
	out = base64.StdEncoding.AppendEncode(out, payload)
	out = append(out, '\n')
	return out, nil
}

// openLocalData decrypts a foxshell vault envelope.
func openLocalData(data []byte) ([]byte, error) {
	if !isSealedLocalData(data) {
		return nil, errors.New("本机数据不是 FoxShell 加密格式")
	}
	key, err := localVaultKey()
	if err != nil {
		return nil, err
	}
	text := strings.TrimSpace(string(data))
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(text, localVaultPrefix))
	if err != nil || len(raw) < 12 {
		return nil, errors.New("本机数据已损坏，无法解密")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("无法初始化解密：%v", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("无法初始化解密：%v", err)
	}
	nonceSize := gcm.NonceSize()
	if len(raw) < nonceSize+gcm.Overhead() {
		return nil, errors.New("本机数据已损坏，无法解密")
	}
	nonce, ciphertext := raw[:nonceSize], raw[nonceSize:]
	plain, err := gcm.Open(nil, nonce, ciphertext, []byte(localVaultPrefix))
	if err != nil {
		return nil, errors.New("无法解密本机数据：机器 ID 不匹配或文件已损坏")
	}
	return plain, nil
}
