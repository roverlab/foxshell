package backend

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"
)

// Snapshot-based sync targets (WebDAV and S3) store every push as a new
// immutable, UTC-timestamp-named encrypted file. All naming, ordering,
// collision handling and version conversion live here so a new object store
// only has to implement snapshotStore.
const (
	syncSnapshotPrefix = "foxshell-sync-"
	syncSnapshotSuffix = ".json"
	syncSnapshotStamp  = "20060102-150405.000"
	syncSnapshotLayout = syncSnapshotStamp + "Z" + syncSnapshotSuffix
)

// syncSnapshotName makes one UTC timestamp-named snapshot filename, for
// example foxshell-sync-20261225-093045.123Z.json.
func syncSnapshotName(t time.Time) string {
	return syncSnapshotPrefix + t.UTC().Format(syncSnapshotStamp) + "Z" + syncSnapshotSuffix
}

func parseSyncSnapshotName(name string) (time.Time, bool) {
	if !strings.HasPrefix(name, syncSnapshotPrefix) || !strings.HasSuffix(name, "Z"+syncSnapshotSuffix) {
		return time.Time{}, false
	}
	stamp := strings.TrimSuffix(strings.TrimPrefix(name, syncSnapshotPrefix), "Z"+syncSnapshotSuffix)
	t, err := time.Parse(syncSnapshotStamp, stamp)
	if err != nil {
		return time.Time{}, false
	}
	return t.UTC(), true
}

func syncSnapshotShortID(name string) string {
	return strings.TrimSuffix(strings.TrimPrefix(name, syncSnapshotPrefix), syncSnapshotSuffix)
}

type snapshotObject struct {
	Name    string
	ModTime time.Time
}

// snapshotStore is the minimal backend-specific surface needed by snapshot
// sync. Names are always bare filenames validated by parseSyncSnapshotName;
// implementations map them onto their own namespace (WebDAV path segment or
// S3 object key prefix).
type snapshotStore interface {
	Label() string
	Test(ctx context.Context) error
	List(ctx context.Context) ([]snapshotObject, error)
	Get(ctx context.Context, name string) ([]byte, error)
	Put(ctx context.Context, name string, data []byte) error
	Delete(ctx context.Context, name string) error
}

func sortSnapshotObjects(files []snapshotObject) {
	sort.Slice(files, func(i, j int) bool {
		if files[i].ModTime.Equal(files[j].ModTime) {
			return files[i].Name > files[j].Name
		}
		return files[i].ModTime.After(files[j].ModTime)
	})
}

func snapshotVersion(file snapshotObject) SyncVersion {
	return SyncVersion{
		ID:        file.Name,
		ShortID:   syncSnapshotShortID(file.Name),
		CreatedAt: file.ModTime.Format(time.RFC3339),
		Title:     "同步快照",
	}
}

func snapshotVersions(ctx context.Context, store snapshotStore) ([]SyncVersion, error) {
	files, err := store.List(ctx)
	if err != nil {
		return nil, err
	}
	sortSnapshotObjects(files)
	out := make([]SyncVersion, 0, len(files))
	for _, file := range files {
		out = append(out, snapshotVersion(file))
	}
	return out, nil
}

// snapshotVersionsPage slices the newest-first listing using the full name of
// the last returned snapshot as the cursor. Names embed a fixed-width UTC
// timestamp, so string comparison is chronological and stays stable when new
// snapshots are pushed or the cursor snapshot itself is deleted between pages.
func snapshotVersionsPage(ctx context.Context, store snapshotStore, cursor string, limit int) (SyncVersionPage, error) {
	cursor = strings.TrimSpace(cursor)
	if cursor != "" {
		if _, ok := parseSyncSnapshotName(cursor); !ok {
			return SyncVersionPage{}, fmt.Errorf("%s 历史版本游标无效，请刷新版本列表。", store.Label())
		}
	}
	limit = normalizeSyncVersionLimit(limit)
	files, err := store.List(ctx)
	if err != nil {
		return SyncVersionPage{}, err
	}
	sortSnapshotObjects(files)
	page := SyncVersionPage{Versions: make([]SyncVersion, 0, min(limit, len(files)))}
	for _, file := range files {
		if cursor != "" && file.Name >= cursor {
			continue
		}
		if len(page.Versions) == limit {
			page.NextCursor = page.Versions[len(page.Versions)-1].ID
			break
		}
		page.Versions = append(page.Versions, snapshotVersion(file))
	}
	return page, nil
}

func snapshotReadLatest(ctx context.Context, store snapshotStore) (string, []byte, error) {
	files, err := store.List(ctx)
	if err != nil {
		return "", nil, err
	}
	if len(files) == 0 {
		return "", nil, nil
	}
	sortSnapshotObjects(files)
	name := files[0].Name
	data, err := snapshotRead(ctx, store, name)
	if err != nil {
		return "", nil, err
	}
	return name, data, nil
}

func snapshotPut(ctx context.Context, store snapshotStore, data []byte) (string, error) {
	files, err := store.List(ctx)
	if err != nil {
		return "", err
	}
	existing := make(map[string]bool, len(files))
	for _, file := range files {
		existing[file.Name] = true
	}
	now := time.Now().UTC()
	name := syncSnapshotName(now)
	for existing[name] {
		now = now.Add(time.Millisecond)
		name = syncSnapshotName(now)
	}
	if err := store.Put(ctx, name, data); err != nil {
		return "", err
	}
	return name, nil
}

func snapshotRead(ctx context.Context, store snapshotStore, name string) ([]byte, error) {
	name = strings.TrimSpace(name)
	if _, ok := parseSyncSnapshotName(name); !ok {
		return nil, fmt.Errorf("%s 历史版本无效。", store.Label())
	}
	return store.Get(ctx, name)
}

func snapshotDelete(ctx context.Context, store snapshotStore, name string) error {
	name = strings.TrimSpace(name)
	if _, ok := parseSyncSnapshotName(name); !ok {
		return fmt.Errorf("%s 历史版本无效。", store.Label())
	}
	return store.Delete(ctx, name)
}
