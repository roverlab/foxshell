package backend

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// startTestShellPubkey starts a test SSH server that only accepts public-key
// auth for user with the authorized key; it also returns the matching
// private key's PEM text (keys are stored as text, not paths).
func startTestShellPubkey(t *testing.T, user string) (*testShell, string) {
	t.Helper()
	_, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate client key: %v", err)
	}
	clientSigner, err := ssh.NewSignerFromKey(clientPriv)
	if err != nil {
		t.Fatalf("client signer: %v", err)
	}
	block, err := ssh.MarshalPrivateKey(clientPriv, "test key")
	if err != nil {
		t.Fatalf("marshal private key: %v", err)
	}
	keyPEM := string(pem.EncodeToMemory(block))

	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate host key: %v", err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPriv)
	if err != nil {
		t.Fatalf("host signer: %v", err)
	}
	cfg := &ssh.ServerConfig{
		PublicKeyCallback: func(c ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if c.User() == user && bytes.Equal(key.Marshal(), clientSigner.PublicKey().Marshal()) {
				return nil, nil
			}
			return nil, errors.New("unauthorized key")
		},
	}
	cfg.AddHostKey(hostSigner)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	s := &testShell{user: user, ln: ln}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			go s.serveConn(nc, cfg)
		}
	}()
	return s, keyPEM
}

func TestDialSSHWithKey(t *testing.T) {
	srv, keyPEM := startTestShellPubkey(t, "tester")

	// The matching key logs in.
	conn, err := dialSSH("127.0.0.1", srv.port(), "tester", "", keyPEM, "", 5*time.Second)
	if err != nil {
		t.Fatalf("dialSSH with key: %v", err)
	}
	_ = conn.Close()

	// An unrelated key is rejected.
	_, otherPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate other key: %v", err)
	}
	otherBlock, err := ssh.MarshalPrivateKey(otherPriv, "")
	if err != nil {
		t.Fatalf("marshal other key: %v", err)
	}
	otherPEM := string(pem.EncodeToMemory(otherBlock))
	if _, err := dialSSH("127.0.0.1", srv.port(), "tester", "", otherPEM, "", 5*time.Second); err == nil {
		t.Fatal("dialSSH succeeded with an unauthorized key")
	}
}

func TestDialSSHKeyModeIgnoresPassword(t *testing.T) {
	// A password-auth server: even with the correct password supplied, a
	// configured key is the only credential tried, so login must fail rather
	// than silently fall back to the password.
	srv := startTestShell(t, "tester", "s3cret")
	_, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	block, err := ssh.MarshalPrivateKey(clientPriv, "")
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	keyPEM := string(pem.EncodeToMemory(block))
	if _, err := dialSSH("127.0.0.1", srv.port(), "tester", "s3cret", keyPEM, "", 5*time.Second); err == nil {
		t.Fatal("dialSSH fell back to password auth while a key was configured")
	}
	// And the same server logs in fine in password mode (no key configured).
	conn, err := dialSSH("127.0.0.1", srv.port(), "tester", "s3cret", "", "", 5*time.Second)
	if err != nil {
		t.Fatalf("dialSSH with password: %v", err)
	}
	_ = conn.Close()
}

func TestValidateKeyData(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}

	block, err := ssh.MarshalPrivateKey(priv, "")
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	plainPEM := string(pem.EncodeToMemory(block))
	res := validateKeyData(plainPEM, "")
	if !res.OK {
		t.Fatalf("validateKeyData(plain) not ok: %s", res.Error)
	}
	if !strings.HasPrefix(res.Fingerprint, "SHA256:") {
		t.Fatalf("fingerprint = %q, want SHA256: prefix", res.Fingerprint)
	}
	if res.Encrypted {
		t.Fatal("plain key reported as encrypted")
	}

	encBlock, err := ssh.MarshalPrivateKeyWithPassphrase(priv, "", []byte("s3cret"))
	if err != nil {
		t.Fatalf("marshal encrypted key: %v", err)
	}
	encPEM := string(pem.EncodeToMemory(encBlock))
	res = validateKeyData(encPEM, "")
	if res.OK || !res.Encrypted {
		t.Fatalf("validateKeyData(encrypted, no pass) = %+v, want encrypted prompt", res)
	}
	res = validateKeyData(encPEM, "s3cret")
	if !res.OK {
		t.Fatalf("validateKeyData(encrypted, pass) not ok: %s", res.Error)
	}

	res = validateKeyData("", "")
	if res.OK || res.Error == "" {
		t.Fatal("empty content validated ok")
	}
	res = validateKeyData("not a key\n", "")
	if res.OK {
		t.Fatal("garbage content validated ok")
	}
}

func TestKeysRoundTrip(t *testing.T) {
	keys := []SSHKey{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "默认", PrivateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\naaa\n-----END OPENSSH PRIVATE KEY-----\n", Passphrase: "", Fingerprint: "SHA256:abc"},
		{ID: "22222222-2222-4222-8222-222222222222", Name: "加密", PrivateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nbbb\n-----END OPENSSH PRIVATE KEY-----\n", Passphrase: "pw", Fingerprint: ""},
	}
	if err := saveKeys(keys); err != nil {
		t.Fatalf("saveKeys: %v", err)
	}
	got, err := loadKeys()
	if err != nil {
		t.Fatalf("loadKeys: %v", err)
	}
	if len(got) != 2 || got[0].ID != keys[0].ID || got[1].Passphrase != "pw" || got[0].PrivateKey == "" {
		t.Fatalf("round trip mismatch: %+v", got)
	}
}

func TestLocalReadTextFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "id_test")
	if err := os.WriteFile(p, []byte("-----BEGIN-----\n"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	got, err := localReadTextFile(p)
	if err != nil || got != "-----BEGIN-----\n" {
		t.Fatalf("localReadTextFile = %q, %v", got, err)
	}
	if _, err := localReadTextFile(dir); err == nil || !strings.Contains(err.Error(), "目录") {
		t.Fatalf("directory error = %v", err)
	}
	if _, err := localReadTextFile(filepath.Join(dir, "missing")); err == nil {
		t.Fatal("missing file accepted")
	}
	if _, err := localReadTextFile(""); err == nil {
		t.Fatal("empty path accepted")
	}
}
