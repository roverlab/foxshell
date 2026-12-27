package backend

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// s3Remote is a small, dependency-free S3-compatible client for the four
// operations snapshot sync needs: ListObjectsV2, GetObject, PutObject and
// DeleteObject. It uses path-style URLs and AWS Signature Version 4, which
// works with AWS S3, MinIO, Cloudflare R2 and other S3-compatible services.
type s3Remote struct {
	endpoint  *url.URL
	basePath  string
	region    string
	bucket    string
	prefix    string
	accessKey string
	secretKey string
	client    *http.Client
	now       func() time.Time
}

func newS3Remote(cfg SyncConfig) (*s3Remote, error) {
	region := strings.TrimSpace(cfg.S3Region)
	if region == "" {
		region = "us-east-1"
	}
	rawEndpoint := strings.TrimSpace(cfg.S3Endpoint)
	if rawEndpoint == "" {
		rawEndpoint = "https://s3." + region + ".amazonaws.com"
	}
	if !strings.Contains(rawEndpoint, "://") {
		rawEndpoint = "https://" + rawEndpoint
	}
	endpoint, err := url.Parse(rawEndpoint)
	if err != nil || endpoint.Host == "" || (endpoint.Scheme != "http" && endpoint.Scheme != "https") {
		return nil, errors.New("S3 Endpoint 无效，请填写以 http:// 或 https:// 开头的服务地址。")
	}
	if endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return nil, errors.New("S3 Endpoint 不应包含查询参数或片段。")
	}
	bucket := strings.Trim(strings.TrimSpace(cfg.S3Bucket), "/")
	if bucket == "" {
		return nil, errors.New("请填写 S3 Bucket 名称。")
	}
	if strings.ContainsAny(bucket, "/?#") {
		return nil, errors.New("S3 Bucket 名称无效，请只填写 Bucket 本身，不要包含路径。")
	}
	accessKey := strings.TrimSpace(cfg.S3AccessKey)
	secretKey := cfg.S3SecretKey
	if accessKey == "" || secretKey == "" {
		return nil, errors.New("请填写 S3 Access Key ID 和 Secret Access Key。")
	}
	prefix := strings.Trim(strings.TrimSpace(cfg.S3Prefix), "/")
	if prefix != "" {
		prefix += "/"
	}
	return &s3Remote{
		endpoint:  endpoint,
		basePath:  strings.TrimRight(endpoint.Path, "/"),
		region:    region,
		bucket:    bucket,
		prefix:    prefix,
		accessKey: accessKey,
		secretKey: secretKey,
		client:    &http.Client{Timeout: 20 * time.Second},
		now:       time.Now,
	}, nil
}

func (s *s3Remote) Label() string { return "S3" }

func (s *s3Remote) objectPath(key string) string {
	p := s.basePath + "/" + s.bucket
	if key != "" {
		p += "/" + key
	}
	return p
}

func (s *s3Remote) objectKey(name string) string {
	return s.prefix + name
}

func s3SHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func s3HMAC(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(data))
	return mac.Sum(nil)
}

// awsURIEncode implements the AWS RFC 3986 encoding rules. Slashes stay
// literal in canonical paths and are escaped everywhere else.
func awsURIEncode(value string, encodeSlash bool) string {
	var b strings.Builder
	const hexDigits = "0123456789ABCDEF"
	for i := 0; i < len(value); i++ {
		c := value[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == '~' || (!encodeSlash && c == '/') {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteByte(hexDigits[c>>4])
		b.WriteByte(hexDigits[c&0x0f])
	}
	return b.String()
}

func awsCanonicalQuery(values url.Values) string {
	if len(values) == 0 {
		return ""
	}
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(values))
	for _, key := range keys {
		vals := append([]string(nil), values[key]...)
		sort.Strings(vals)
		for _, val := range vals {
			parts = append(parts, awsURIEncode(key, true)+"="+awsURIEncode(val, true))
		}
	}
	return strings.Join(parts, "&")
}

// awsV4Authorization computes the Authorization header for the supplied
// canonical request parts. headers contains lowercase header names other than
// host (for example x-amz-content-sha256 and x-amz-date); tests use the same
// function for fixed vectors and independent request verification.
func awsV4Authorization(method, canonicalURI, canonicalQuery, host string, headers map[string]string, payloadHash string, now time.Time, service, region, accessKey, secretKey string) string {
	now = now.UTC()
	amzDate := now.Format("20060102T150405Z")
	shortDate := now.Format("20060102")
	all := make(map[string]string, len(headers)+1)
	for k, v := range headers {
		all[strings.ToLower(k)] = strings.TrimSpace(v)
	}
	all["host"] = strings.TrimSpace(host)
	keys := make([]string, 0, len(all))
	for k := range all {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var canonicalHeaders strings.Builder
	for _, k := range keys {
		canonicalHeaders.WriteString(k)
		canonicalHeaders.WriteByte(':')
		canonicalHeaders.WriteString(all[k])
		canonicalHeaders.WriteByte('\n')
	}
	signedHeaders := strings.Join(keys, ";")
	canonicalRequest := method + "\n" + canonicalURI + "\n" + canonicalQuery + "\n" +
		canonicalHeaders.String() + "\n" + signedHeaders + "\n" + payloadHash
	scope := shortDate + "/" + region + "/" + service + "/aws4_request"
	stringToSign := "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + s3SHA256Hex([]byte(canonicalRequest))
	dateKey := s3HMAC([]byte("AWS4"+secretKey), shortDate)
	regionKey := s3HMAC(dateKey, region)
	serviceKey := s3HMAC(regionKey, service)
	signingKey := s3HMAC(serviceKey, "aws4_request")
	signature := hex.EncodeToString(s3HMAC(signingKey, stringToSign))
	return fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		accessKey, scope, signedHeaders, signature)
}

func (s *s3Remote) do(ctx context.Context, method, decodedPath string, query url.Values, body []byte) (int, []byte, error) {
	now := s.now().UTC()
	amzDate := now.Format("20060102T150405Z")
	payloadHash := s3SHA256Hex(body)
	canonicalURI := awsURIEncode(decodedPath, false)
	if canonicalURI == "" {
		canonicalURI = "/"
	}
	canonicalQuery := awsCanonicalQuery(query)
	headers := map[string]string{
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	authorization := awsV4Authorization(method, canonicalURI, canonicalQuery, s.endpoint.Host, headers, payloadHash, now, "s3", s.region, s.accessKey, s.secretKey)
	target := &url.URL{
		Scheme:   s.endpoint.Scheme,
		Host:     s.endpoint.Host,
		Path:     decodedPath,
		RawPath:  canonicalURI,
		RawQuery: canonicalQuery,
	}
	req, err := http.NewRequestWithContext(ctx, method, target.String(), bytes.NewReader(body))
	if err != nil {
		return 0, nil, fmt.Errorf("S3 请求无效：%v", err)
	}
	req.Host = s.endpoint.Host
	req.Header.Set("x-amz-content-sha256", payloadHash)
	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("Authorization", authorization)
	if body != nil {
		req.Header.Set("Content-Type", "application/json; charset=utf-8")
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("无法连接 S3 服务：%v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return 0, nil, fmt.Errorf("读取 S3 响应失败：%v", err)
	}
	return resp.StatusCode, data, nil
}

type s3ErrorResponse struct {
	Code    string `xml:"Code"`
	Message string `xml:"Message"`
}

func s3HTTPError(status int, body []byte) error {
	var detail s3ErrorResponse
	_ = xml.Unmarshal(body, &detail)
	code := strings.TrimSpace(detail.Code)
	message := strings.TrimSpace(detail.Message)
	switch code {
	case "InvalidAccessKeyId", "SignatureDoesNotMatch":
		return fmt.Errorf("S3 认证失败：Access Key、Secret Key、Region 或系统时间不正确（%s）。", code)
	case "AccessDenied":
		return errors.New("S3 拒绝访问：账号没有该 Bucket 或前缀的读写权限。")
	case "NoSuchBucket":
		return errors.New("找不到 S3 Bucket，请检查 Bucket 名称和 Endpoint。")
	case "NoSuchKey":
		return errors.New("找不到对应的 S3 同步版本，可能已被删除，请刷新版本列表。")
	case "PermanentRedirect", "AuthorizationHeaderMalformed", "IllegalLocationConstraintException":
		return fmt.Errorf("S3 请求被拒绝：请检查 Region 与 Endpoint 是否匹配（%s）。", code)
	}
	if code != "" || message != "" {
		text := strings.TrimSpace(code + " " + message)
		if len(text) > 200 {
			text = text[:200]
		}
		return fmt.Errorf("S3 服务返回 %d：%s", status, text)
	}
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return errors.New("S3 认证失败或权限不足，请检查 Access Key、Secret Key 和 Bucket 权限。")
	}
	raw := strings.TrimSpace(string(body))
	if len(raw) > 200 {
		raw = raw[:200]
	}
	if raw == "" {
		return fmt.Errorf("S3 服务返回状态码 %d。", status)
	}
	return fmt.Errorf("S3 服务返回 %d：%s", status, raw)
}

type s3ListBucketResult struct {
	Contents []struct {
		Key string `xml:"Key"`
	} `xml:"Contents"`
	IsTruncated           bool   `xml:"IsTruncated"`
	NextContinuationToken string `xml:"NextContinuationToken"`
}

func (s *s3Remote) listPage(ctx context.Context, continuation string, maxKeys int) ([]string, string, bool, error) {
	query := url.Values{}
	query.Set("list-type", "2")
	query.Set("prefix", s.prefix)
	if maxKeys > 0 {
		query.Set("max-keys", strconv.Itoa(maxKeys))
	}
	if continuation != "" {
		query.Set("continuation-token", continuation)
	}
	status, body, err := s.do(ctx, http.MethodGet, s.objectPath(""), query, nil)
	if err != nil {
		return nil, "", false, err
	}
	if status < 200 || status >= 300 {
		return nil, "", false, s3HTTPError(status, body)
	}
	var out s3ListBucketResult
	if err := xml.Unmarshal(body, &out); err != nil {
		return nil, "", false, errors.New("读取 S3 对象列表失败：服务响应无法解析。")
	}
	keys := make([]string, 0, len(out.Contents))
	for _, item := range out.Contents {
		if item.Key != "" {
			keys = append(keys, item.Key)
		}
	}
	return keys, out.NextContinuationToken, out.IsTruncated, nil
}

func (s *s3Remote) listAllKeys(ctx context.Context) ([]string, error) {
	var all []string
	continuation := ""
	for page := 0; ; page++ {
		if page >= 1000 {
			return nil, errors.New("S3 对象列表分页过多，已停止读取。")
		}
		keys, next, truncated, err := s.listPage(ctx, continuation, 0)
		if err != nil {
			return nil, err
		}
		all = append(all, keys...)
		if !truncated {
			return all, nil
		}
		if next == "" {
			return nil, errors.New("读取 S3 对象列表失败：分页响应缺少 NextContinuationToken。")
		}
		continuation = next
	}
}

func (s *s3Remote) Test(ctx context.Context) error {
	_, _, _, err := s.listPage(ctx, "", 1)
	return err
}

func (s *s3Remote) List(ctx context.Context) ([]snapshotObject, error) {
	keys, err := s.listAllKeys(ctx)
	if err != nil {
		return nil, err
	}
	files := make([]snapshotObject, 0)
	for _, key := range keys {
		if !strings.HasPrefix(key, s.prefix) {
			continue
		}
		name := strings.TrimPrefix(key, s.prefix)
		if name == "" || strings.Contains(name, "/") {
			continue
		}
		when, ok := parseSyncSnapshotName(name)
		if !ok {
			continue
		}
		files = append(files, snapshotObject{Name: name, ModTime: when})
	}
	return files, nil
}

func (s *s3Remote) Get(ctx context.Context, name string) ([]byte, error) {
	status, body, err := s.do(ctx, http.MethodGet, s.objectPath(s.objectKey(name)), nil, nil)
	if err != nil {
		return nil, err
	}
	if status == http.StatusNotFound {
		return nil, errors.New("找不到对应的 S3 同步版本，可能已被删除，请刷新版本列表。")
	}
	if status < 200 || status >= 300 {
		return nil, s3HTTPError(status, body)
	}
	return body, nil
}

func (s *s3Remote) Put(ctx context.Context, name string, data []byte) error {
	status, body, err := s.do(ctx, http.MethodPut, s.objectPath(s.objectKey(name)), nil, data)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return s3HTTPError(status, body)
	}
	return nil
}

func (s *s3Remote) Delete(ctx context.Context, name string) error {
	status, body, err := s.do(ctx, http.MethodDelete, s.objectPath(s.objectKey(name)), nil, nil)
	if err != nil {
		return err
	}
	if status == http.StatusNotFound {
		return errors.New("找不到要删除的 S3 同步版本，可能已被删除，请刷新版本列表。")
	}
	if status < 200 || status >= 300 {
		return s3HTTPError(status, body)
	}
	return nil
}
