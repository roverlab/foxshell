package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// githubSyncTarget adapts the older mutable-Gist API to syncTarget. A push
// updates the configured Gist (or creates one), while history comes from the
// Gist revisions REST endpoint.
type githubSyncTarget struct {
	cfg SyncConfig
}

func (g *githubSyncTarget) Test(ctx context.Context) error {
	return syncTestToken(g.cfg.BaseURL, g.cfg.Token)
}

func (g *githubSyncTarget) PutSnapshot(ctx context.Context, content []byte) (syncPutRef, error) {
	id, err := gistWrite(g.cfg.BaseURL, g.cfg.Token, g.cfg.GistId, string(content))
	if err != nil {
		return syncPutRef{}, err
	}
	return syncPutRef{GistId: id}, nil
}

func (g *githubSyncTarget) ReadLatest(ctx context.Context) (syncPullSource, error) {
	raw, err := gistRead(g.cfg.BaseURL, g.cfg.Token, g.cfg.GistId)
	if err != nil {
		return syncPullSource{}, err
	}
	return syncPullSource{GistId: g.cfg.GistId, Data: raw}, nil
}

func (g *githubSyncTarget) Versions(ctx context.Context) ([]SyncVersion, error) {
	page, err := g.VersionPage(ctx, "", syncVersionPageMaxLimit)
	if err != nil {
		return nil, err
	}
	return page.Versions, nil
}

// VersionPage lists Gist revisions with GitHub's page/per_page query
// parameters. A full page advertises the following page; an empty trailing
// page simply returns no items and no cursor.
func (g *githubSyncTarget) VersionPage(ctx context.Context, cursor string, limit int) (SyncVersionPage, error) {
	gistID := g.cfg.GistId
	if gistID == "" {
		return SyncVersionPage{}, errors.New("还没有同步目标：请先推送一次，或填写已有的 Gist ID。")
	}
	cursor = strings.TrimSpace(cursor)
	page := 1
	if cursor != "" {
		parsed, err := strconv.Atoi(cursor)
		if err != nil || parsed < 1 {
			return SyncVersionPage{}, errors.New("版本历史游标无效，请刷新版本列表。")
		}
		page = parsed
	}
	limit = normalizeSyncVersionLimit(limit)
	base, err := syncAPIBase(g.cfg.BaseURL)
	if err != nil {
		return SyncVersionPage{}, err
	}
	headers, err := syncAuthHeaders(g.cfg.Token)
	if err != nil {
		return SyncVersionPage{}, err
	}
	url := fmt.Sprintf("%s/gists/%s/commits?per_page=%d&page=%d",
		base, url.PathEscape(gistID), limit, page)
	data, err := syncDo("GET", url, headers, nil)
	if err != nil {
		return SyncVersionPage{}, err
	}
	var raw []struct {
		Version     string `json:"version"`
		CommittedAt string `json:"committed_at"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return SyncVersionPage{}, errors.New("读取版本历史失败：服务响应无法解析。")
	}
	out := make([]SyncVersion, 0, len(raw))
	for _, item := range raw {
		id := strings.TrimSpace(item.Version)
		if id == "" {
			continue
		}
		out = append(out, SyncVersion{
			ID:        id,
			ShortID:   shortSyncVersion(id),
			CreatedAt: syncVersionTime(item.CommittedAt),
			Title:     "同步快照",
		})
	}
	nextCursor := ""
	if len(out) >= limit {
		nextCursor = strconv.Itoa(page + 1)
	}
	return SyncVersionPage{Versions: out, NextCursor: nextCursor}, nil
}

func (g *githubSyncTarget) ReadVersion(ctx context.Context, version string) ([]byte, error) {
	gistID := g.cfg.GistId
	version = strings.TrimSpace(version)
	if gistID == "" {
		return nil, errors.New("还没有同步目标：请先推送一次，或填写已有的 Gist ID。")
	}
	if !validSyncVersionID(version) {
		return nil, errors.New("历史版本号无效。")
	}
	base, err := syncAPIBase(g.cfg.BaseURL)
	if err != nil {
		return nil, err
	}
	headers, err := syncAuthHeaders(g.cfg.Token)
	if err != nil {
		return nil, err
	}
	data, err := syncDo("GET", base+"/gists/"+url.PathEscape(gistID)+"/"+url.PathEscape(version), headers, nil)
	if err != nil {
		return nil, err
	}
	var out gistResponse
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, errors.New("读取历史版本失败：服务响应无法解析。")
	}
	f, ok := out.Files[syncFileName]
	if !ok {
		return nil, fmt.Errorf("历史版本中没有 %s 文件。", syncFileName)
	}
	if f.Truncated || out.Truncated {
		return nil, errors.New("历史版本内容过大被截断，无法回撤。")
	}
	return []byte(f.Content), nil
}

func (g *githubSyncTarget) DeleteVersion(ctx context.Context, version string) error {
	return errors.New("只有 WebDAV / S3 对象存储的同步版本可以删除；GitHub Gist 的历史修订不支持删除。")
}

func (g *githubSyncTarget) ShortVersionID(version string) string {
	return shortSyncVersion(version)
}
