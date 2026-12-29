package backend

import (
	"context"
	"fmt"
)

// syncTarget is the provider-neutral sync surface used by the high-level
// entry points. GitHub maps it onto a mutable Gist with revisions; WebDAV and
// S3 share snapshotSyncTarget, which layers the same immutable timestamp-file
// semantics over the smaller snapshotStore transport interface.
type syncTarget interface {
	Test(ctx context.Context) error
	PutSnapshot(ctx context.Context, content []byte) (syncPutRef, error)
	ReadLatest(ctx context.Context) (syncPullSource, error)
	Versions(ctx context.Context) ([]SyncVersion, error)
	VersionPage(ctx context.Context, cursor string, limit int) (SyncVersionPage, error)
	ReadVersion(ctx context.Context, version string) ([]byte, error)
	DeleteVersion(ctx context.Context, version string) error
	ShortVersionID(version string) string
}

type syncPutRef struct {
	GistId    string
	VersionId string
}

type syncPullSource struct {
	GistId    string
	VersionId string
	Data      []byte
	Empty     bool
}

func newSyncTarget(cfg SyncConfig) (syncTarget, error) {
	switch cfg.Provider {
	case SyncGitHub:
		return &githubSyncTarget{cfg: cfg}, nil
	case SyncWebDAV, SyncS3:
		store, err := newSnapshotStore(cfg)
		if err != nil {
			return nil, err
		}
		return &snapshotSyncTarget{store: store}, nil
	default:
		return nil, fmt.Errorf("不支持的同步方式：%s。", cfg.Provider)
	}
}

func newSnapshotStore(cfg SyncConfig) (snapshotStore, error) {
	switch cfg.Provider {
	case SyncWebDAV:
		return newWebDAVRemote(cfg)
	case SyncS3:
		return newS3Remote(cfg)
	default:
		return nil, fmt.Errorf("不支持的同步方式：%s。", cfg.Provider)
	}
}

// snapshotSyncTarget is the single reusable implementation for every
// timestamp-file store. Adding another S3-compatible provider only requires a
// snapshotStore.
type snapshotSyncTarget struct {
	store snapshotStore
}

func (t *snapshotSyncTarget) Test(ctx context.Context) error {
	return t.store.Test(ctx)
}

func (t *snapshotSyncTarget) PutSnapshot(ctx context.Context, content []byte) (syncPutRef, error) {
	name, err := snapshotPut(ctx, t.store, content)
	if err != nil {
		return syncPutRef{}, err
	}
	return syncPutRef{VersionId: name}, nil
}

func (t *snapshotSyncTarget) ReadLatest(ctx context.Context) (syncPullSource, error) {
	name, data, err := snapshotReadLatest(ctx, t.store)
	if err != nil {
		return syncPullSource{}, err
	}
	if name == "" {
		return syncPullSource{Empty: true}, nil
	}
	return syncPullSource{VersionId: name, Data: data}, nil
}

func (t *snapshotSyncTarget) Versions(ctx context.Context) ([]SyncVersion, error) {
	return snapshotVersions(ctx, t.store)
}

func (t *snapshotSyncTarget) VersionPage(ctx context.Context, cursor string, limit int) (SyncVersionPage, error) {
	return snapshotVersionsPage(ctx, t.store, cursor, limit)
}

func (t *snapshotSyncTarget) ReadVersion(ctx context.Context, version string) ([]byte, error) {
	return snapshotRead(ctx, t.store, version)
}

func (t *snapshotSyncTarget) DeleteVersion(ctx context.Context, version string) error {
	return snapshotDelete(ctx, t.store, version)
}

func (t *snapshotSyncTarget) ShortVersionID(version string) string {
	return syncSnapshotShortID(version)
}
