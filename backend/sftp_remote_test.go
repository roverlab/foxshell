package backend

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func openTestSFTP(t *testing.T, root string) SftpConnectResult {
	t.Helper()
	srv := startTestShell(t, "tester", "s3cret")
	srv.mu.Lock()
	srv.root = root
	srv.mu.Unlock()

	res, err := sftpOpen(context.Background(), "127.0.0.1", srv.port(), "tester", "s3cret", "", "")
	if err != nil {
		t.Fatalf("sftpOpen: %v", err)
	}
	t.Cleanup(func() { sftpClose(res.ConnID) })
	return res
}

func TestSFTPReadWriteRemoteText(t *testing.T) {
	remoteRoot := t.TempDir()
	const original = "第一行\nhello world\n"
	writeTestFile(t, filepath.Join(remoteRoot, "notes.txt"), original)
	writeTestFile(t, filepath.Join(remoteRoot, "binary.bin"), string([]byte{0xff, 0xfe, 0x00, 0x41}))
	writeTestFile(t, filepath.Join(remoteRoot, "huge.txt"), strings.Repeat("a", maxRemoteTextBytes+1))
	writeTestFile(t, filepath.Join(remoteRoot, "empty.txt"), "")
	if err := os.MkdirAll(filepath.Join(remoteRoot, "folder"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	res := openTestSFTP(t, remoteRoot)
	ctx := context.Background()
	connID := res.ConnID
	listing, err := sftpList(ctx, connID, "")
	if err != nil {
		t.Fatalf("sftpList: %v", err)
	}
	find := func(name string) FileEntry {
		t.Helper()
		entry, ok := findEntry(listing, name)
		if !ok {
			t.Fatalf("%s missing from listing: %+v", name, listing.Entries)
		}
		return entry
	}

	// Read UTF-8 text, including multi-byte characters and newlines.
	notes := find("notes.txt")
	doc, err := sftpReadText(ctx, connID, notes.Path)
	if err != nil {
		t.Fatalf("sftpReadText: %v", err)
	}
	if doc.Content != original {
		t.Fatalf("content = %q, want %q", doc.Content, original)
	}
	if doc.Path != notes.Path {
		t.Fatalf("path = %q, want %q", doc.Path, notes.Path)
	}

	// Relative paths resolve against the remote home directory.
	rel, err := sftpReadText(ctx, connID, "notes.txt")
	if err != nil {
		t.Fatalf("sftpReadText relative: %v", err)
	}
	if rel.Content != original {
		t.Fatalf("relative content = %q, want %q", rel.Content, original)
	}

	// Empty files are valid editable text.
	empty := find("empty.txt")
	emptyDoc, err := sftpReadText(ctx, connID, empty.Path)
	if err != nil || emptyDoc.Content != "" {
		t.Fatalf("empty file = %+v, %v; want empty content", emptyDoc, err)
	}

	// Save writes the new UTF-8 content back to the remote file.
	const updated = "更新后的内容\nsecond line\n"
	n, err := sftpWriteText(ctx, connID, notes.Path, updated)
	if err != nil {
		t.Fatalf("sftpWriteText: %v", err)
	}
	if n != len(updated) {
		t.Fatalf("written = %d, want %d", n, len(updated))
	}
	if got := readTestFile(t, filepath.Join(remoteRoot, "notes.txt")); got != updated {
		t.Fatalf("on-disk content = %q, want %q", got, updated)
	}
	reloaded, err := sftpReadText(ctx, connID, notes.Path)
	if err != nil || reloaded.Content != updated {
		t.Fatalf("reloaded = %+v, %v; want updated content", reloaded, err)
	}

	// Oversized content is rejected before the file is touched.
	if _, err := sftpWriteText(ctx, connID, notes.Path, strings.Repeat("b", maxRemoteTextBytes+1)); err == nil {
		t.Fatal("saving content over the editor limit should fail")
	}
	if got := readTestFile(t, filepath.Join(remoteRoot, "notes.txt")); got != updated {
		t.Fatalf("oversized save changed the file: %q", got)
	}

	// Binary and oversized files are refused with a clear message.
	if _, err := sftpReadText(ctx, connID, find("binary.bin").Path); err == nil || !strings.Contains(err.Error(), "UTF-8") {
		t.Fatalf("binary read error = %v, want UTF-8 rejection", err)
	}
	if _, err := sftpReadText(ctx, connID, find("huge.txt").Path); err == nil || !strings.Contains(err.Error(), "上限") {
		t.Fatalf("huge read error = %v, want size-limit rejection", err)
	}
	if _, err := sftpReadText(ctx, connID, find("folder").Path); err == nil || !strings.Contains(err.Error(), "目录") {
		t.Fatalf("directory read error = %v, want directory rejection", err)
	}
	if _, err := sftpWriteText(ctx, connID, find("folder").Path, "x"); err == nil || !strings.Contains(err.Error(), "目录") {
		t.Fatalf("directory write error = %v, want directory rejection", err)
	}
	if _, err := sftpReadText(ctx, connID, "missing.txt"); err == nil {
		t.Fatal("reading a missing remote file should fail")
	}
	if _, err := sftpWriteText(ctx, connID, "missing.txt", "x"); err == nil {
		t.Fatal("writing a missing remote file should fail instead of creating it")
	}
}

func TestSFTPDeleteRemoteEntries(t *testing.T) {
	remoteRoot := t.TempDir()
	writeTestFile(t, filepath.Join(remoteRoot, "gone.txt"), "delete me")
	writeTestFile(t, filepath.Join(remoteRoot, "keep.txt"), "keep me")
	writeTestFile(t, filepath.Join(remoteRoot, "tree", "nested", "deep.txt"), "deep")
	if err := os.MkdirAll(filepath.Join(remoteRoot, "empty-folder"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	res := openTestSFTP(t, remoteRoot)
	ctx := context.Background()
	connID := res.ConnID
	listing, err := sftpList(ctx, connID, "")
	if err != nil {
		t.Fatalf("sftpList: %v", err)
	}
	find := func(name string) FileEntry {
		t.Helper()
		entry, ok := findEntry(listing, name)
		if !ok {
			t.Fatalf("%s missing from listing: %+v", name, listing.Entries)
		}
		return entry
	}

	// Delete a single file.
	if err := sftpDelete(ctx, connID, find("gone.txt").Path); err != nil {
		t.Fatalf("delete file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(remoteRoot, "gone.txt")); !os.IsNotExist(err) {
		t.Fatalf("gone.txt still exists after delete (err=%v)", err)
	}

	// Delete an empty directory.
	if err := sftpDelete(ctx, connID, find("empty-folder").Path); err != nil {
		t.Fatalf("delete empty directory: %v", err)
	}
	if _, err := os.Stat(filepath.Join(remoteRoot, "empty-folder")); !os.IsNotExist(err) {
		t.Fatalf("empty-folder still exists after delete (err=%v)", err)
	}

	// Delete a non-empty directory recursively.
	if err := sftpDelete(ctx, connID, find("tree").Path); err != nil {
		t.Fatalf("delete directory tree: %v", err)
	}
	if _, err := os.Stat(filepath.Join(remoteRoot, "tree")); !os.IsNotExist(err) {
		t.Fatalf("tree still exists after delete (err=%v)", err)
	}

	// The refreshed listing reflects the deletions, while unrelated files stay.
	after, err := sftpList(ctx, connID, "")
	if err != nil {
		t.Fatalf("sftpList after delete: %v", err)
	}
	if _, ok := findEntry(after, "keep.txt"); !ok {
		t.Fatalf("keep.txt should not be deleted: %+v", after.Entries)
	}
	for _, removed := range []string{"gone.txt", "empty-folder", "tree"} {
		if _, ok := findEntry(after, removed); ok {
			t.Fatalf("%s still listed after delete: %+v", removed, after.Entries)
		}
	}

	// Missing paths, the remote home, and the root are refused.
	if err := sftpDelete(ctx, connID, "missing.txt"); err == nil {
		t.Fatal("deleting a missing remote path should fail")
	}
	if err := sftpDelete(ctx, connID, res.Home); err == nil || !strings.Contains(err.Error(), "主目录") {
		t.Fatalf("deleting remote home error = %v, want home rejection", err)
	}
	if err := sftpDelete(ctx, connID, "/"); err == nil || !strings.Contains(err.Error(), "根目录") {
		t.Fatalf("deleting remote root error = %v, want root rejection", err)
	}
	if _, err := os.Stat(filepath.Join(remoteRoot, "keep.txt")); err != nil {
		t.Fatalf("keep.txt was affected: %v", err)
	}
}
