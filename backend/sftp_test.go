package backend

import (
	"context"
	"net/url"
	"os"
	"path"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"
	"time"
)

func writeTestFile(t *testing.T, p, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatalf("mkdir for %s: %v", p, err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", p, err)
	}
}

func readTestFile(t *testing.T, p string) string {
	t.Helper()
	data, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("read %s: %v", p, err)
	}
	return string(data)
}

func findEntry(listing DirListing, name string) (FileEntry, bool) {
	for _, e := range listing.Entries {
		if e.Name == name {
			return e, true
		}
	}
	return FileEntry{}, false
}

func TestSFTPReconnectOnOperation(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "docs", "a.txt"), "old")
	srv := startTestShell(t, "tester", "s3cret")
	srv.mu.Lock()
	srv.root = root
	srv.mu.Unlock()
	ctx := context.Background()
	res, err := sftpOpen(ctx, "127.0.0.1", srv.port(), "tester", "s3cret", "", "")
	if err != nil {
		t.Fatal(err)
	}
	id := res.ConnID
	defer sftpClose(id)
	drop := func() {
		t.Helper()
		s, err := lookupSftp(id)
		if err != nil {
			t.Fatal(err)
		}
		_ = s.client.Close()
		_ = s.sc.Wait()
		if current, _ := lookupSftp(id); current != s {
			t.Fatal("unexpected idle reconnect")
		}
	}
	drop()
	list, err := sftpList(ctx, id, "docs")
	if err != nil || len(list.Entries) != 1 {
		t.Fatalf("list: %+v %v", list, err)
	}
	file := list.Entries[0].Path
	drop()
	if _, err := sftpWriteText(ctx, id, file, "new"); err != nil {
		t.Fatal(err)
	}
	drop()
	if text, err := sftpReadText(ctx, id, file); err != nil || text.Content != "new" {
		t.Fatalf("read: %+v %v", text, err)
	}
	drop()
	local := t.TempDir()
	if _, err := sftpDownload(ctx, id, file, local); err != nil {
		t.Fatal(err)
	}
	drop()
	if err := sftpDelete(ctx, id, file); err != nil {
		t.Fatal(err)
	}
	drop()
	if _, err := sftpUpload(ctx, id, filepath.Join(local, "a.txt"), list.Path); err != nil {
		t.Fatal(err)
	}
	before, _ := lookupSftp(id)
	if _, err := sftpList(ctx, id, "missing"); err == nil {
		t.Fatal("missing directory succeeded")
	}
	if after, _ := lookupSftp(id); after != before {
		t.Fatal("reconnected on ordinary file error")
	}
}

func TestSFTPBrowseUploadDownload(t *testing.T) {
	remoteRoot := t.TempDir()
	writeTestFile(t, filepath.Join(remoteRoot, "hello.txt"), "hello sftp")
	writeTestFile(t, filepath.Join(remoteRoot, "docs", "a.txt"), "aaa")
	if err := os.MkdirAll(filepath.Join(remoteRoot, "empty"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	srv := startTestShell(t, "tester", "s3cret")
	srv.mu.Lock()
	srv.root = remoteRoot
	srv.mu.Unlock()

	ctx := context.Background()
	res, err := sftpOpen(ctx, "127.0.0.1", srv.port(), "tester", "s3cret", "", "")
	if err != nil {
		t.Fatalf("sftpOpen: %v", err)
	}
	connID := res.ConnID
	defer sftpClose(connID)
	if !strings.HasSuffix(filepath.ToSlash(res.Home), filepath.Base(filepath.ToSlash(remoteRoot))) {
		t.Logf("remote home = %q (server root %q)", res.Home, remoteRoot)
	}
	if len(res.Listing.Entries) != 3 {
		t.Fatalf("initial entries = %+v, want docs, empty, hello.txt", res.Listing.Entries)
	}
	wantOrder := []string{"docs", "empty", "hello.txt"}
	for i, want := range wantOrder {
		if res.Listing.Entries[i].Name != want {
			t.Fatalf("entry %d = %q, want %q (order: dirs first, then names)", i, res.Listing.Entries[i].Name, want)
		}
	}
	hello, _ := findEntry(res.Listing, "hello.txt")
	if hello.IsDir || hello.Size != int64(len("hello sftp")) || hello.Modified == "" {
		t.Fatalf("hello.txt entry = %+v", hello)
	}

	// Navigate into a subdirectory and back to the parent.
	docs, _ := findEntry(res.Listing, "docs")
	sub, err := sftpList(ctx, connID, docs.Path)
	if err != nil {
		t.Fatalf("list docs: %v", err)
	}
	if sub.Path != docs.Path || len(sub.Entries) != 1 || sub.Entries[0].Name != "a.txt" {
		t.Fatalf("docs listing = %+v", sub)
	}
	if sub.Parent != res.Listing.Path {
		t.Fatalf("docs parent = %q, want %q", sub.Parent, res.Listing.Path)
	}
	if _, err := sftpList(ctx, connID, path.Join(res.Listing.Path, "missing")); err == nil {
		t.Fatal("listing a missing remote directory should fail")
	}

	// Local listing.
	localRoot := t.TempDir()
	writeTestFile(t, filepath.Join(localRoot, "local.txt"), "local file")
	lst, err := localList(localRoot)
	if err != nil {
		t.Fatalf("localList: %v", err)
	}
	if len(lst.Entries) != 1 || lst.Entries[0].Name != "local.txt" || lst.Entries[0].IsDir {
		t.Fatalf("local listing = %+v", lst)
	}
	if _, err := localList(filepath.Join(localRoot, "nope")); err == nil {
		t.Fatal("listing a missing local directory should fail")
	}

	// Upload a single file.
	up := filepath.Join(localRoot, "up.txt")
	writeTestFile(t, up, "uploaded content")
	upRes, err := sftpUpload(ctx, connID, up, res.Listing.Path)
	if err != nil {
		t.Fatalf("sftpUpload file: %v", err)
	}
	if upRes.Files != 1 || upRes.Size != int64(len("uploaded content")) {
		t.Fatalf("upload result = %+v", upRes)
	}
	if got := readTestFile(t, filepath.Join(remoteRoot, "up.txt")); got != "uploaded content" {
		t.Fatalf("uploaded file = %q", got)
	}

	// Upload a folder recursively.
	upDir := filepath.Join(localRoot, "bundle")
	writeTestFile(t, filepath.Join(upDir, "one.txt"), "1")
	writeTestFile(t, filepath.Join(upDir, "nested", "two.txt"), "22")
	dirRes, err := sftpUpload(ctx, connID, upDir, res.Listing.Path)
	if err != nil {
		t.Fatalf("sftpUpload dir: %v", err)
	}
	if dirRes.Files != 2 || dirRes.Size != 3 {
		t.Fatalf("upload dir result = %+v", dirRes)
	}
	if got := readTestFile(t, filepath.Join(remoteRoot, "bundle", "nested", "two.txt")); got != "22" {
		t.Fatalf("uploaded nested file = %q", got)
	}

	// The new entries appear in a fresh listing.
	after, err := sftpList(ctx, connID, res.Listing.Path)
	if err != nil {
		t.Fatalf("list after upload: %v", err)
	}
	if _, ok := findEntry(after, "up.txt"); !ok {
		t.Fatalf("up.txt missing from listing: %+v", after.Entries)
	}
	if b, ok := findEntry(after, "bundle"); !ok || !b.IsDir {
		t.Fatalf("bundle dir missing from listing: %+v", after.Entries)
	}

	// Download a single file to the local directory.
	dlDir := t.TempDir()
	remoteUp, _ := findEntry(after, "up.txt")
	dlRes, err := sftpDownload(ctx, connID, remoteUp.Path, dlDir)
	if err != nil {
		t.Fatalf("sftpDownload file: %v", err)
	}
	if dlRes.Files != 1 || dlRes.Size != int64(len("uploaded content")) {
		t.Fatalf("download result = %+v", dlRes)
	}
	if got := readTestFile(t, filepath.Join(dlDir, "up.txt")); got != "uploaded content" {
		t.Fatalf("downloaded file = %q", got)
	}

	// Download a remote folder recursively.
	remoteBundle, _ := findEntry(after, "bundle")
	dlDirRes, err := sftpDownload(ctx, connID, remoteBundle.Path, dlDir)
	if err != nil {
		t.Fatalf("sftpDownload dir: %v", err)
	}
	if dlDirRes.Files != 2 || dlDirRes.Size != 3 {
		t.Fatalf("download dir result = %+v", dlDirRes)
	}
	if got := readTestFile(t, filepath.Join(dlDir, "bundle", "nested", "two.txt")); got != "22" {
		t.Fatalf("downloaded nested file = %q", got)
	}

	// Closing the connection ends its handle.
	sftpClose(connID)
	if _, err := sftpList(ctx, connID, res.Listing.Path); err == nil {
		t.Fatal("sftpList should fail after sftpClose")
	}
}

func TestSFTPWrongPassword(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")
	srv.mu.Lock()
	srv.root = t.TempDir()
	srv.mu.Unlock()

	_, err := sftpOpen(context.Background(), "127.0.0.1", srv.port(), "tester", "wrong", "", "")
	if err == nil {
		t.Fatal("sftpOpen succeeded with a wrong password")
	}
	if !strings.Contains(err.Error(), "凭据被拒绝") {
		t.Fatalf("sftpOpen error = %q", err.Error())
	}
}

func TestSFTPUploadMissingLocal(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")
	srv.mu.Lock()
	srv.root = t.TempDir()
	srv.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	res, err := sftpOpen(ctx, "127.0.0.1", srv.port(), "tester", "s3cret", "", "")
	if err != nil {
		t.Fatalf("sftpOpen: %v", err)
	}
	defer sftpClose(res.ConnID)

	if _, err := sftpUpload(ctx, res.ConnID, filepath.Join(t.TempDir(), "missing.txt"), res.Listing.Path); err == nil {
		t.Fatal("uploading a missing local file should fail")
	}
	if _, err := sftpDownload(ctx, res.ConnID, path.Join(res.Listing.Path, "missing.txt"), t.TempDir()); err == nil {
		t.Fatal("downloading a missing remote file should fail")
	}
}

func TestLocalFilePathFromURL(t *testing.T) {
	cases := []struct {
		raw     string
		windows bool
		want    string
		wantErr bool
	}{
		{"file:///tmp/a%20b.txt", false, "/tmp/a b.txt", false},
		{"file:///C:/Users/me/a%20b.txt", true, `C:\Users\me\a b.txt`, false},
		{"file://localhost/C:/x.txt", true, `C:\x.txt`, false},
		{"file://host/share/x.txt", true, `\\host\share\x.txt`, false},
		{"file://host/tmp/x", false, "", true},
		{"https://example.com/x", false, "", true},
		{"file://REL/x", true, `\\REL\x`, false},
		{"file:///relative", true, `\relative`, false},
	}
	for _, c := range cases {
		got, err := localFilePathFromURL(c.raw, c.windows)
		if c.wantErr {
			if err == nil {
				t.Fatalf("localFilePathFromURL(%q) = %q, want error", c.raw, got)
			}
			continue
		}
		if err != nil {
			t.Fatalf("localFilePathFromURL(%q): %v", c.raw, err)
		}
		if got != c.want {
			t.Fatalf("localFilePathFromURL(%q) = %q, want %q", c.raw, got, c.want)
		}
	}
}

func TestLocalDroppedFilesResolvesFilesAndFolders(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "hello 世界.txt")
	writeTestFile(t, file, "hi")
	folder := filepath.Join(dir, "sub")
	if err := os.MkdirAll(folder, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	rawFor := func(p string) string {
		slash := filepath.ToSlash(p)
		if goruntime.GOOS == "windows" && !strings.HasPrefix(slash, "/") {
			slash = "/" + slash
		}
		return (&url.URL{Scheme: "file", Path: slash}).String()
	}
	got := localDroppedFiles([]string{rawFor(file), rawFor(folder), "https://example.com/bad"})
	if len(got) != 3 {
		t.Fatalf("localDroppedFiles returned %d entries, want 3", len(got))
	}
	if got[0].Error != "" || got[0].IsDir || got[0].Name != "hello 世界.txt" || got[0].Path != file || got[0].Size != 2 {
		t.Fatalf("file entry = %+v", got[0])
	}
	if got[1].Error != "" || !got[1].IsDir || got[1].Name != "sub" {
		t.Fatalf("folder entry = %+v", got[1])
	}
	if got[2].Error == "" {
		t.Fatalf("unsupported URL should carry an error: %+v", got[2])
	}
}
