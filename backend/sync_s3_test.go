package backend

import (
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestAWSV4AuthorizationReferenceVector(t *testing.T) {
	// Official AWS Signature Version 4 get-vanilla test vector from the AWS
	// documentation. Keeping this pinned ensures the canonical request and
	// signing-key implementation stays compatible beyond our own S3 fake.
	const want = "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"
	now := time.Date(2015, 8, 30, 12, 36, 0, 0, time.UTC)
	got := awsV4Authorization(
		http.MethodGet,
		"/",
		"",
		"example.amazonaws.com",
		map[string]string{"x-amz-date": "20150830T123600Z"},
		s3SHA256Hex(nil),
		now,
		"service",
		"us-east-1",
		"AKIDEXAMPLE",
		"wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
	)
	if got != want {
		t.Fatalf("SigV4 authorization mismatch:\n got %s\nwant %s", got, want)
	}
}

// fakeS3 is an in-memory path-style S3-compatible server for tests. It
// verifies SigV4 signatures, paginates ListObjectsV2 in tiny pages to exercise
// continuation tokens, and stores objects by full key.
type fakeS3 struct {
	mu          sync.Mutex
	srv         *httptest.Server
	objects     map[string][]byte
	bucket      string
	region      string
	accessKey   string
	secretKey   string
	pageSize    int
	lastListReq string
}

func newFakeS3(t *testing.T) *fakeS3 {
	t.Helper()
	f := &fakeS3{
		objects:   map[string][]byte{},
		bucket:    "test-bucket",
		region:    "us-east-1",
		accessKey: "TESTACCESSKEY",
		secretKey: "test-secret-access-key",
		pageSize:  2,
	}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serveHTTP))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeS3) putRaw(key, content string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.objects[key] = []byte(content)
}

func (f *fakeS3) getRaw(key string) ([]byte, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	value, ok := f.objects[key]
	return append([]byte(nil), value...), ok
}

func (f *fakeS3) writeXMLError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, "<Error><Code>%s</Code><Message>%s</Message></Error>", code, message)
}

func (f *fakeS3) serveHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	payloadHash := r.Header.Get("X-Amz-Content-Sha256")
	if payloadHash != s3SHA256Hex(body) {
		f.writeXMLError(w, http.StatusForbidden, "SignatureDoesNotMatch", "payload hash mismatch")
		return
	}
	amzDate := r.Header.Get("X-Amz-Date")
	signedAt, err := time.Parse("20060102T150405Z", amzDate)
	if err != nil {
		f.writeXMLError(w, http.StatusForbidden, "AccessDenied", "missing signing time")
		return
	}
	headers := map[string]string{
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	wantAuth := awsV4Authorization(
		r.Method,
		r.URL.EscapedPath(),
		awsCanonicalQuery(r.URL.Query()),
		r.Host,
		headers,
		payloadHash,
		signedAt,
		"s3",
		f.region,
		f.accessKey,
		f.secretKey,
	)
	if r.Header.Get("Authorization") != wantAuth {
		f.writeXMLError(w, http.StatusForbidden, "SignatureDoesNotMatch", "signature mismatch")
		return
	}

	bucketPath := "/" + f.bucket
	if r.URL.Path != bucketPath && !strings.HasPrefix(r.URL.Path, bucketPath+"/") {
		f.writeXMLError(w, http.StatusNotFound, "NoSuchBucket", "bucket not found")
		return
	}
	key := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, bucketPath), "/")

	switch r.Method {
	case http.MethodGet:
		if key == "" && r.URL.Query().Get("list-type") == "2" {
			f.listObjects(w, r)
			return
		}
		f.mu.Lock()
		value, ok := f.objects[key]
		f.mu.Unlock()
		if !ok {
			f.writeXMLError(w, http.StatusNotFound, "NoSuchKey", "key not found")
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(value)
	case http.MethodPut:
		if key == "" {
			f.writeXMLError(w, http.StatusBadRequest, "InvalidRequest", "missing key")
			return
		}
		f.mu.Lock()
		f.objects[key] = append([]byte(nil), body...)
		f.mu.Unlock()
		w.Header().Set("ETag", `"fake-etag"`)
		w.WriteHeader(http.StatusOK)
	case http.MethodDelete:
		if key == "" {
			f.writeXMLError(w, http.StatusBadRequest, "InvalidRequest", "missing key")
			return
		}
		f.mu.Lock()
		delete(f.objects, key)
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	default:
		f.writeXMLError(w, http.StatusMethodNotAllowed, "MethodNotAllowed", "unsupported method")
	}
}

type fakeS3ListResult struct {
	XMLName               xml.Name        `xml:"ListBucketResult"`
	Xmlns                 string          `xml:"xmlns,attr"`
	Name                  string          `xml:"Name"`
	Prefix                string          `xml:"Prefix"`
	KeyCount              int             `xml:"KeyCount"`
	MaxKeys               int             `xml:"MaxKeys"`
	IsTruncated           bool            `xml:"IsTruncated"`
	NextContinuationToken string          `xml:"NextContinuationToken,omitempty"`
	Contents              []fakeS3Content `xml:"Contents"`
}

type fakeS3Content struct {
	Key  string `xml:"Key"`
	Size int    `xml:"Size"`
}

func (f *fakeS3) listObjects(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	prefix := query.Get("prefix")
	f.mu.Lock()
	f.lastListReq = r.URL.RawQuery
	keys := make([]string, 0, len(f.objects))
	for key := range f.objects {
		if strings.HasPrefix(key, prefix) {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	f.mu.Unlock()
	offset := 0
	if token := query.Get("continuation-token"); token != "" {
		parsed, err := strconv.Atoi(token)
		if err != nil || parsed < 0 || parsed > len(keys) {
			f.writeXMLError(w, http.StatusBadRequest, "InvalidArgument", "bad continuation token")
			return
		}
		offset = parsed
	}
	limit := f.pageSize
	if rawLimit := query.Get("max-keys"); rawLimit != "" {
		parsed, err := strconv.Atoi(rawLimit)
		if err != nil || parsed < 0 {
			f.writeXMLError(w, http.StatusBadRequest, "InvalidArgument", "bad max-keys")
			return
		}
		if parsed < limit {
			limit = parsed
		}
	}
	end := offset + limit
	if end > len(keys) {
		end = len(keys)
	}
	pageKeys := keys[offset:end]
	result := fakeS3ListResult{
		Xmlns:       "http://s3.amazonaws.com/doc/2006-03-01/",
		Name:        f.bucket,
		Prefix:      prefix,
		KeyCount:    len(pageKeys),
		MaxKeys:     limit,
		IsTruncated: end < len(keys),
	}
	if result.IsTruncated {
		result.NextContinuationToken = strconv.Itoa(end)
	}
	f.mu.Lock()
	for _, key := range pageKeys {
		result.Contents = append(result.Contents, fakeS3Content{Key: key, Size: len(f.objects[key])})
	}
	f.mu.Unlock()
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(xml.Header))
	_ = xml.NewEncoder(w).Encode(result)
}

func s3TestConfig(baseURL string) SyncConfig {
	return SyncConfig{
		Provider:    SyncS3,
		S3Endpoint:  baseURL,
		S3Region:    "us-east-1",
		S3Bucket:    "test-bucket",
		S3Prefix:    "/sync-prefix/",
		S3AccessKey: "TESTACCESSKEY",
		S3SecretKey: "test-secret-access-key",
		Password:    "sync-encryption-password",
	}
}

func TestS3SyncPushListPullRollbackDelete(t *testing.T) {
	fake := newFakeS3(t)
	ctx := context.Background()
	cfg := s3TestConfig(fake.srv.URL)

	// Objects outside the configured prefix, nested objects and unrelated names
	// inside it must never be listed as sync versions.
	fake.putRaw("root/foxshell-sync-20240101-000000.000Z.json", "root")
	fake.putRaw("other-prefix/foxshell-sync-20240102-000000.000Z.json", "other")
	fake.putRaw("sync-prefix/notes.txt", "notes")
	fake.putRaw("sync-prefix/nested/foxshell-sync-20240103-000000.000Z.json", "nested")

	if err := syncTestConnection(ctx, cfg); err != nil {
		t.Fatalf("S3 connection with valid credentials: %v", err)
	}
	badAuth := cfg
	badAuth.S3SecretKey = "wrong-secret"
	if err := syncTestConnection(ctx, badAuth); err == nil || !strings.Contains(err.Error(), "S3 认证失败") {
		t.Fatalf("S3 wrong credentials error = %v", err)
	}

	versions, err := syncVersions(ctx, cfg)
	if err != nil || len(versions) != 0 {
		t.Fatalf("empty S3 versions = %+v, %v", versions, err)
	}
	emptyPull, err := syncPull(ctx, cfg)
	if err != nil || emptyPull.VersionId != "" || emptyPull.SessionsNew != 0 {
		t.Fatalf("pull on empty S3 prefix = %+v, %v", emptyPull, err)
	}

	const (
		v1SessionID  = "11111111-1111-4111-8111-111111111111"
		v1KeyID      = "22222222-2222-4222-8222-222222222222"
		v1ProviderID = "33333333-3333-4333-8333-333333333333"
		v2SessionID  = "44444444-4444-4444-8444-444444444444"
		v2KeyID      = "55555555-5555-4555-8555-555555555555"
	)
	if err := saveSessions([]Session{{ID: v1SessionID, Name: "第一版", Host: "10.0.0.1", Port: 22, Protocol: "SSH", Username: "root", Password: "plain-session-secret"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveKeys([]SSHKey{{ID: v1KeyID, Name: "旧密钥", PrivateKey: "KEY-V1"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveAIConfig(AIConfig{Providers: []AIProvider{{ID: v1ProviderID, Name: "Old Provider", BaseURL: "https://old.example/v1", Models: []AIModel{{ID: "m1", Name: "m1"}}}}, ChatProvider: v1ProviderID, ChatModel: "m1", MaxSteps: 20}); err != nil {
		t.Fatal(err)
	}
	first, err := syncPush(ctx, cfg)
	if err != nil {
		t.Fatalf("first S3 push: %v", err)
	}
	if first.GistId != "" || !strings.HasPrefix(first.VersionId, syncSnapshotPrefix) || !strings.HasSuffix(first.VersionId, "Z"+syncSnapshotSuffix) {
		t.Fatalf("first S3 push result = %+v", first)
	}
	if _, ok := parseSyncSnapshotName(first.VersionId); !ok {
		t.Fatalf("first S3 version id is not time-named: %q", first.VersionId)
	}
	firstKey := "sync-prefix/" + first.VersionId
	sealed, ok := fake.getRaw(firstKey)
	if !ok {
		t.Fatalf("first S3 snapshot not stored under normalized prefix key %q", firstKey)
	}
	if strings.Contains(string(sealed), "plain-session-secret") || strings.Contains(string(sealed), cfg.S3SecretKey) || strings.Contains(string(sealed), cfg.Password) {
		t.Fatal("S3 snapshot leaked plaintext secrets")
	}

	time.Sleep(3 * time.Millisecond)
	if err := saveSessions([]Session{{ID: v2SessionID, Name: "第二版", Host: "10.0.0.2", Port: 22, Protocol: "SSH", Username: "root"}}); err != nil {
		t.Fatal(err)
	}
	if err := saveKeys([]SSHKey{{ID: v2KeyID, Name: "新密钥", PrivateKey: "KEY-V2"}}); err != nil {
		t.Fatal(err)
	}
	second, err := syncPush(ctx, cfg)
	if err != nil {
		t.Fatalf("second S3 push: %v", err)
	}
	if second.VersionId == first.VersionId {
		t.Fatalf("second push reused version file %q", second.VersionId)
	}

	versions, err = syncVersions(ctx, cfg)
	if err != nil {
		t.Fatalf("list S3 versions: %v", err)
	}
	if len(versions) != 2 || versions[0].ID != second.VersionId || versions[1].ID != first.VersionId {
		t.Fatalf("S3 versions = %+v, want two newest-first files", versions)
	}
	if versions[0].ShortID != syncSnapshotShortID(second.VersionId) || versions[0].CreatedAt == "" || versions[0].Title == "" {
		t.Fatalf("S3 version metadata incomplete: %+v", versions[0])
	}
	if _, err := time.Parse(time.RFC3339, versions[0].CreatedAt); err != nil {
		t.Fatalf("S3 version time %q is not RFC3339: %v", versions[0].CreatedAt, err)
	}

	if err := saveSessions([]Session{}); err != nil {
		t.Fatal(err)
	}
	pulled, err := syncPull(ctx, cfg)
	if err != nil {
		t.Fatalf("S3 pull: %v", err)
	}
	if pulled.GistId != "" || pulled.VersionId != second.VersionId || pulled.SessionsNew != 1 {
		t.Fatalf("S3 pull result = %+v, want newest %q", pulled, second.VersionId)
	}
	sessions, _ := loadSessions()
	if len(sessions) != 1 || sessions[0].ID != v2SessionID {
		t.Fatalf("sessions after S3 pull = %+v, want v2", sessions)
	}
	wrongSyncPassword := cfg
	wrongSyncPassword.Password = "wrong-sync-password"
	if _, err := syncPull(ctx, wrongSyncPassword); err == nil || !strings.Contains(err.Error(), "同步密码错误") {
		t.Fatalf("S3 wrong sync password error = %v", err)
	}

	restored, err := syncRollbackVersion(ctx, cfg, first.VersionId, nil)
	if err != nil {
		t.Fatalf("S3 rollback: %v", err)
	}
	if restored.Version != first.VersionId || restored.ShortID != syncSnapshotShortID(first.VersionId) || restored.Sessions != 1 || restored.Keys != 1 || restored.Providers != 1 {
		t.Fatalf("S3 rollback result = %+v", restored)
	}
	time.Sleep(3 * time.Millisecond)
	third, err := syncPush(ctx, cfg)
	if err != nil {
		t.Fatalf("S3 push after rollback: %v", err)
	}
	versions, err = syncVersions(ctx, cfg)
	if err != nil || len(versions) != 3 || versions[0].ID != third.VersionId {
		t.Fatalf("S3 versions after rollback push (with pagination) = %+v, %v", versions, err)
	}

	if err := syncDeleteVersion(ctx, cfg, first.VersionId); err != nil {
		t.Fatalf("delete S3 version: %v", err)
	}
	if _, ok := fake.getRaw(firstKey); ok {
		t.Fatalf("deleted S3 object %q still exists", firstKey)
	}
	versions, err = syncVersions(ctx, cfg)
	if err != nil || len(versions) != 2 {
		t.Fatalf("S3 versions after delete = %+v, %v", versions, err)
	}
	for _, v := range versions {
		if v.ID == first.VersionId {
			t.Fatalf("deleted S3 version still listed: %+v", v)
		}
	}
	if err := syncDeleteVersion(ctx, cfg, "../"+first.VersionId); err == nil || !strings.Contains(err.Error(), "无效") {
		t.Fatalf("invalid S3 version delete error = %v", err)
	}
	if _, ok := fake.getRaw("sync-prefix/nested/foxshell-sync-20240103-000000.000Z.json"); !ok {
		t.Fatal("S3 sync touched a nested object outside its flat snapshot namespace")
	}
}

func TestS3SyncConfigRoundTrip(t *testing.T) {
	cfg := SyncConfig{
		Provider:    SyncS3,
		S3Endpoint:  "https://s3.us-east-1.amazonaws.com",
		S3Region:    "us-east-1",
		S3Bucket:    "my-bucket",
		S3Prefix:    "foxshell/backups",
		S3AccessKey: "ACCESS",
		S3SecretKey: "secret value with spaces",
		Password:    "remembered-sync-password",
		SkipMerge:   true,
	}
	if err := saveSyncConfig(cfg); err != nil {
		t.Fatalf("saveSyncConfig S3: %v", err)
	}
	got, err := loadSyncConfig()
	if err != nil {
		t.Fatalf("loadSyncConfig S3: %v", err)
	}
	if got != cfg {
		t.Fatalf("S3 config round trip = %+v, want %+v", got, cfg)
	}
	if err := saveSyncConfig(SyncConfig{}); err != nil {
		t.Fatal(err)
	}
}
