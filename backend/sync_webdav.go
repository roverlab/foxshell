package backend

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

const webdavPropfindBody = `<?xml version="1.0" encoding="utf-8"?>` +
	`<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>`

// webdavRemote adapts one WebDAV directory to the shared snapshotStore
// interface. It only implements transport and WebDAV XML details (PROPFIND,
// PUT, GET, DELETE); version naming and ordering are shared with S3.
type webdavRemote struct {
	baseURL  *url.URL
	username string
	password string
	client   *http.Client
}

func newWebDAVRemote(cfg SyncConfig) (*webdavRemote, error) {
	raw := strings.TrimSpace(cfg.WebDAVURL)
	if raw == "" {
		return nil, errors.New("请填写 WebDAV 地址。")
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, errors.New("WebDAV 地址无效，请填写以 http:// 或 https:// 开头的目录地址。")
	}
	u.Fragment = ""
	if !strings.HasSuffix(u.Path, "/") {
		u.Path += "/"
	}
	if u.RawPath != "" && !strings.HasSuffix(u.RawPath, "/") {
		u.RawPath += "/"
	}
	return &webdavRemote{
		baseURL:  u,
		username: cfg.WebDAVUsername,
		password: cfg.WebDAVPassword,
		client:   &http.Client{Timeout: 20 * time.Second},
	}, nil
}

func (r *webdavRemote) Label() string { return "WebDAV" }

func (r *webdavRemote) fileURL(name string) string {
	u := *r.baseURL
	u.Path += name
	if u.RawPath != "" {
		u.RawPath += name
	}
	return u.String()
}

func (r *webdavRemote) do(ctx context.Context, method, target string, headers map[string]string, body []byte) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
	if err != nil {
		return 0, nil, fmt.Errorf("WebDAV 请求无效：%v", err)
	}
	if r.username != "" || r.password != "" {
		req.SetBasicAuth(r.username, r.password)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := r.client.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("无法连接 WebDAV 服务：%v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return 0, nil, fmt.Errorf("读取 WebDAV 响应失败：%v", err)
	}
	return resp.StatusCode, data, nil
}

func webdavHTTPError(status int, body []byte) error {
	switch status {
	case http.StatusUnauthorized:
		return errors.New("WebDAV 认证失败：用户名或密码无效，请检查访问凭据。")
	case http.StatusForbidden:
		return errors.New("WebDAV 拒绝访问：账号没有该目录的读写权限。")
	case http.StatusNotFound:
		return errors.New("找不到 WebDAV 目录，请检查地址是否正确。")
	case http.StatusConflict:
		return errors.New("WebDAV 目标目录不存在，请先在服务端创建该目录并确认可写。")
	case http.StatusMethodNotAllowed:
		return errors.New("WebDAV 服务不支持该操作，请确认填写的是可读写的 WebDAV 目录地址。")
	}
	detail := strings.TrimSpace(string(body))
	if len(detail) > 200 {
		detail = detail[:200]
	}
	if detail == "" {
		return fmt.Errorf("WebDAV 服务返回状态码 %d。", status)
	}
	return fmt.Errorf("WebDAV 服务返回 %d：%s", status, detail)
}

type davMultistatus struct {
	Responses []davResponse `xml:"response"`
}

type davResponse struct {
	Href     string        `xml:"href"`
	Propstat []davPropstat `xml:"propstat"`
}

type davPropstat struct {
	Status string  `xml:"status"`
	Prop   davProp `xml:"prop"`
}

type davCollection struct{}

type davProp struct {
	ResourceType struct {
		Collection *davCollection `xml:"collection"`
	} `xml:"resourcetype"`
	GetLastModified string `xml:"getlastmodified"`
	GetContentSize  string `xml:"getcontentlength"`
}

func webdavHrefName(href string) (string, bool) {
	raw := strings.TrimSpace(href)
	if raw == "" {
		return "", false
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", false
	}
	p := u.Path
	if p == "" {
		p = raw
	}
	name := path.Base(strings.TrimRight(p, "/"))
	if decoded, err := url.PathUnescape(name); err == nil {
		name = decoded
	}
	if _, ok := parseSyncSnapshotName(name); !ok {
		return "", false
	}
	return name, true
}

func (r *webdavRemote) Test(ctx context.Context) error {
	status, body, err := r.do(ctx, "PROPFIND", r.baseURL.String(), map[string]string{
		"Depth":        "0",
		"Content-Type": "application/xml; charset=utf-8",
	}, []byte(webdavPropfindBody))
	if err != nil {
		return err
	}
	if status != http.StatusMultiStatus && status != http.StatusOK {
		return webdavHTTPError(status, body)
	}
	return nil
}

func (r *webdavRemote) List(ctx context.Context) ([]snapshotObject, error) {
	headers := map[string]string{
		"Depth":        "1",
		"Content-Type": "application/xml; charset=utf-8",
	}
	status, body, err := r.do(ctx, "PROPFIND", r.baseURL.String(), headers, []byte(webdavPropfindBody))
	if err != nil {
		return nil, err
	}
	if status != http.StatusMultiStatus && status != http.StatusOK {
		return nil, webdavHTTPError(status, body)
	}
	var multi davMultistatus
	if err := xml.Unmarshal(body, &multi); err != nil {
		return nil, errors.New("读取 WebDAV 版本列表失败：服务响应无法解析。")
	}
	seen := map[string]bool{}
	files := make([]snapshotObject, 0, len(multi.Responses))
	for _, resp := range multi.Responses {
		var prop davProp
		for _, ps := range resp.Propstat {
			if ps.Status == "" || strings.Contains(ps.Status, " 200 ") {
				prop = ps.Prop
				break
			}
		}
		if prop.ResourceType.Collection != nil {
			continue
		}
		name, ok := webdavHrefName(resp.Href)
		if !ok || seen[name] {
			continue
		}
		seen[name] = true
		when, _ := parseSyncSnapshotName(name)
		files = append(files, snapshotObject{Name: name, ModTime: when})
	}
	return files, nil
}

func (r *webdavRemote) Get(ctx context.Context, name string) ([]byte, error) {
	status, body, err := r.do(ctx, http.MethodGet, r.fileURL(name), nil, nil)
	if err != nil {
		return nil, err
	}
	if status == http.StatusNotFound {
		return nil, errors.New("找不到对应的 WebDAV 同步版本，可能已被删除，请刷新版本列表。")
	}
	if status < 200 || status >= 300 {
		return nil, webdavHTTPError(status, body)
	}
	return body, nil
}

func (r *webdavRemote) Put(ctx context.Context, name string, data []byte) error {
	status, body, err := r.do(ctx, http.MethodPut, r.fileURL(name), map[string]string{
		"Content-Type": "application/json; charset=utf-8",
	}, data)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return webdavHTTPError(status, body)
	}
	return nil
}

func (r *webdavRemote) Delete(ctx context.Context, name string) error {
	status, body, err := r.do(ctx, http.MethodDelete, r.fileURL(name), nil, nil)
	if err != nil {
		return err
	}
	if status == http.StatusNotFound {
		return errors.New("找不到要删除的版本，可能已被删除，请刷新版本列表。")
	}
	if status < 200 || status >= 300 {
		return webdavHTTPError(status, body)
	}
	return nil
}
