package backend

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"
)

// memorySnapshotStore is a tiny in-memory snapshotStore double. It shows that
// timestamp-file sync behavior can be tested without HTTP, XML or SigV4.
type memorySnapshotStore struct {
	mu       sync.Mutex
	objects  map[string][]byte
	listErr  error
	putErr   error
	getErr   error
	delErr   error
	testErr  error
	testHits int
}

func newMemorySnapshotStore() *memorySnapshotStore {
	return &memorySnapshotStore{objects: map[string][]byte{}}
}

func (m *memorySnapshotStore) Label() string { return "MemoryStore" }

func (m *memorySnapshotStore) Test(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.testHits++
	return m.testErr
}

func (m *memorySnapshotStore) List(ctx context.Context) ([]snapshotObject, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.listErr != nil {
		return nil, m.listErr
	}
	out := make([]snapshotObject, 0, len(m.objects))
	for name := range m.objects {
		if when, ok := parseSyncSnapshotName(name); ok {
			out = append(out, snapshotObject{Name: name, ModTime: when})
		}
	}
	return out, nil
}

func (m *memorySnapshotStore) Get(ctx context.Context, name string) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.getErr != nil {
		return nil, m.getErr
	}
	value, ok := m.objects[name]
	if !ok {
		return nil, fmt.Errorf("%s object %q not found", m.Label(), name)
	}
	return append([]byte(nil), value...), nil
}

func (m *memorySnapshotStore) Put(ctx context.Context, name string, data []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.putErr != nil {
		return m.putErr
	}
	m.objects[name] = append([]byte(nil), data...)
	return nil
}

func (m *memorySnapshotStore) Delete(ctx context.Context, name string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.delErr != nil {
		return m.delErr
	}
	if _, ok := m.objects[name]; !ok {
		return fmt.Errorf("%s object %q not found", m.Label(), name)
	}
	delete(m.objects, name)
	return nil
}

func TestSnapshotStoreSharedOperationsWithMemoryDouble(t *testing.T) {
	ctx := context.Background()
	store := newMemorySnapshotStore()
	store.objects["not-a-sync-file.txt"] = []byte("ignored")

	if err := store.Test(ctx); err != nil || store.testHits != 1 {
		t.Fatalf("memory store Test = %v, hits %d", err, store.testHits)
	}
	if versions, err := snapshotVersions(ctx, store); err != nil || len(versions) != 0 {
		t.Fatalf("versions on empty store = %+v, %v", versions, err)
	}
	if name, data, err := snapshotReadLatest(ctx, store); err != nil || name != "" || data != nil {
		t.Fatalf("latest on empty store = %q %q %v", name, data, err)
	}

	first, err := snapshotPut(ctx, store, []byte("ciphertext-v1"))
	if err != nil {
		t.Fatalf("put first: %v", err)
	}
	time.Sleep(3 * time.Millisecond)
	second, err := snapshotPut(ctx, store, []byte("ciphertext-v2"))
	if err != nil {
		t.Fatalf("put second: %v", err)
	}
	if first == second {
		t.Fatalf("snapshotPut reused %q", first)
	}

	versions, err := snapshotVersions(ctx, store)
	if err != nil {
		t.Fatalf("list versions: %v", err)
	}
	if len(versions) != 2 || versions[0].ID != second || versions[1].ID != first {
		t.Fatalf("versions = %+v, want newest-first %q then %q", versions, second, first)
	}
	if versions[0].ShortID != syncSnapshotShortID(second) || versions[0].CreatedAt == "" {
		t.Fatalf("version metadata = %+v", versions[0])
	}
	if _, err := time.Parse(time.RFC3339, versions[0].CreatedAt); err != nil {
		t.Fatalf("CreatedAt %q is not RFC3339: %v", versions[0].CreatedAt, err)
	}

	latestName, latestData, err := snapshotReadLatest(ctx, store)
	if err != nil || latestName != second || string(latestData) != "ciphertext-v2" {
		t.Fatalf("latest = %q %q %v, want %q", latestName, latestData, err, second)
	}
	firstData, err := snapshotRead(ctx, store, first)
	if err != nil || string(firstData) != "ciphertext-v1" {
		t.Fatalf("read first = %q %v", firstData, err)
	}
	if _, err := snapshotRead(ctx, store, "../"+first); err == nil {
		t.Fatal("path traversal version name accepted")
	}
	if err := snapshotDelete(ctx, store, first); err != nil {
		t.Fatalf("delete first: %v", err)
	}
	if versions, err = snapshotVersions(ctx, store); err != nil || len(versions) != 1 || versions[0].ID != second {
		t.Fatalf("versions after delete = %+v, %v", versions, err)
	}
	if err := snapshotDelete(ctx, store, "../"+first); err == nil {
		t.Fatal("path traversal delete accepted")
	}

	boom := errors.New("boom")
	store.listErr = boom
	if _, err := snapshotVersions(ctx, store); !errors.Is(err, boom) {
		t.Fatalf("list error = %v, want wrapped/propagated boom", err)
	}
	store.listErr = nil
	store.putErr = boom
	if _, err := snapshotPut(ctx, store, []byte("x")); !errors.Is(err, boom) {
		t.Fatalf("put error = %v, want boom", err)
	}
}

func TestSnapshotVersionsPage(t *testing.T) {
	ctx := context.Background()
	store := newMemorySnapshotStore()
	base := time.Date(2026, 12, 25, 8, 0, 0, 0, time.UTC)
	names := make([]string, 5)
	for i := range names {
		names[i] = syncSnapshotName(base.Add(time.Duration(i) * time.Second))
		store.objects[names[i]] = []byte(fmt.Sprintf("payload-%d", i))
	}

	first, err := snapshotVersionsPage(ctx, store, "", 2)
	if err != nil {
		t.Fatalf("page 1: %v", err)
	}
	if len(first.Versions) != 2 || first.NextCursor != names[3] {
		t.Fatalf("page 1 = %+v, want %q,%q and cursor %q", first.Versions, names[4], names[3], names[3])
	}
	// A new snapshot pushed between page loads must not shift or duplicate the
	// already-returned pages.
	newer := syncSnapshotName(base.Add(time.Minute))
	store.objects[newer] = []byte("newer")
	second, err := snapshotVersionsPage(ctx, store, first.NextCursor, 2)
	if err != nil {
		t.Fatalf("page 2: %v", err)
	}
	if len(second.Versions) != 2 || second.Versions[0].ID != names[2] || second.NextCursor != names[1] {
		t.Fatalf("page 2 = %+v cursor %q, want %q,%q and cursor %q", second.Versions, second.NextCursor, names[2], names[1], names[1])
	}
	// Deleting the cursor snapshot itself still resumes at the next older one.
	delete(store.objects, names[1])
	last, err := snapshotVersionsPage(ctx, store, second.NextCursor, 2)
	if err != nil {
		t.Fatalf("page 3: %v", err)
	}
	if len(last.Versions) != 1 || last.Versions[0].ID != names[0] || last.NextCursor != "" {
		t.Fatalf("page 3 = %+v cursor %q, want only %q and no cursor", last.Versions, last.NextCursor, names[0])
	}
	if _, err := snapshotVersionsPage(ctx, store, "../bad", 2); err == nil {
		t.Fatal("invalid snapshot cursor was accepted")
	}
}
