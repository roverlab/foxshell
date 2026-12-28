// The Sync settings page: carry sessions, keys and AI providers between
// machines through a GitHub Gist, a WebDAV directory or an S3-compatible
// bucket. Everything in the cloud copy is AES-256-GCM encrypted under a scrypt
// key derived from the sync password. GitHub keeps one Gist; WebDAV and S3
// create one timestamp-named file/object per push, and version history is the
// remote listing itself.
import { signal, Text, View } from "nsgo";
import { Input } from "nsgo/base";
import { Checkbox } from "nsgo/ui";
import {
  loadSyncConfig,
  saveSyncConfig,
  type SyncConfig,
  syncPull,
  syncPush,
  syncTestConnection,
} from "xshell";
import { C, FIELD_H, FS, FONT_MONO, FONT_UI } from "../theme";
import { FieldBox, INPUT_TEXT, PasswordField, SECTION_CAPTION, SectionLabel, Segmented, Switch, UiButton } from "../ui";
import { toast } from "../toast";
import { syncConfigReady, syncProviderOf, syncSnapshotProviderLabel, type SyncProviderId } from "../syncConfig";
import { FULL_SYNC_SCOPE, normalizeSyncScope, SYNC_SCOPE_ITEMS, type SyncScope } from "../syncScope";
import { Card, PageHeader, Row } from "./cards";
import { Icon } from "../icons";
import { syncStatus } from "../syncStatus";
import { VersionManager } from "./VersionManager";

/**
 * Bumped after a pull has rewritten the local stores, so the app root can
 * reload its session and key signals from disk.
 */
export const syncDataChanged = signal(0);

// loadSyncConfig throws when the local file is broken; treat it as unset.
function emptyConfig(): SyncConfig {
  return {
    provider: "github",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: "",
    webDAVUsername: "",
    webDAVPassword: "",
    s3Endpoint: "",
    s3Region: "",
    s3Bucket: "",
    s3Prefix: "",
    s3AccessKey: "",
    s3SecretKey: "",
    password: "",
    skipMerge: false,
  };
}

function readConfig(): SyncConfig {
  try {
    return loadSyncConfig() ?? emptyConfig();
  } catch {
    return emptyConfig();
  }
}

function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

function MaskedInput(props: {
  testID: string;
  value: () => string;
  onChange: (v: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  width?: number;
}) {
  const show = signal(false);
  return (
    <PasswordField
      // Keep the field shell and its editable input distinguishable so tests
      // and accessibility queries address the textbox exactly once.
      testID={`${props.testID}-field`}
      inputTestID={props.testID}
      toggleTestID={`${props.testID}-eye`}
      label={props.placeholder ?? "密码"}
      value={props.value()}
      placeholder={props.placeholder}
      visible={show}
      onToggle={() => show.set(!show())}
      onChange={props.onChange}
      onSubmit={props.onSubmit}
      style={props.width ? { width: props.width, flexGrow: 0 } : undefined}
    />
  );
}

export function SyncPage(props: { registerSave?: (save: () => boolean) => void }) {
  const init = readConfig();
  const provider = signal<SyncProviderId>(syncProviderOf(init));
  const token = signal(init.token ?? "");
  const gistId = signal(init.gistId ?? "");
  const baseUrl = signal(init.baseURL ?? "");
  const webdavUrl = signal(init.webDAVURL ?? "");
  const webDAVUsername = signal(init.webDAVUsername ?? "");
  const webDAVPassword = signal(init.webDAVPassword ?? "");
  const s3Endpoint = signal(init.s3Endpoint ?? "");
  const s3Region = signal(init.s3Region ?? "");
  const s3Bucket = signal(init.s3Bucket ?? "");
  const s3Prefix = signal(init.s3Prefix ?? "");
  const s3AccessKey = signal(init.s3AccessKey ?? "");
  const s3SecretKey = signal(init.s3SecretKey ?? "");
  const password = signal(init.password ?? "");
  const skipMerge = signal(!!init.skipMerge);
  const scope = signal<SyncScope>(normalizeSyncScope(init.scope));
  const busy = signal(""); // "" | "test" | "push" | "pull"
  const versionRefresh = signal(0);

  const isWebDAV = () => provider() === "webdav";
  const isS3 = () => provider() === "s3";
  const isSnapshot = () => isWebDAV() || isS3();

  const currentConfig = (): SyncConfig => ({
    provider: provider(),
    token: token(),
    gistId: gistId(),
    baseURL: baseUrl(),
    webDAVURL: webdavUrl(),
    webDAVUsername: webDAVUsername(),
    webDAVPassword: webDAVPassword(),
    s3Endpoint: s3Endpoint(),
    s3Region: s3Region(),
    s3Bucket: s3Bucket(),
    s3Prefix: s3Prefix(),
    s3AccessKey: s3AccessKey(),
    s3SecretKey: s3SecretKey(),
    password: password(),
    skipMerge: skipMerge(),
    scope: scope(),
  });

  const persistConfig = (nextGistId?: string): boolean => {
    const cfg: SyncConfig = {
      ...currentConfig(),
      gistId: nextGistId ?? gistId(),
    };
    try {
      saveSyncConfig(cfg);
      if (nextGistId !== undefined) gistId.set(nextGistId);
      if (nextGistId === undefined) syncStatus.refresh();
      return true;
    } catch (e) {
      toast.show(`保存同步配置失败：${errText(e)}`, "error");
      return false;
    }
  };

  // The settings dialog owns the single footer 「保存」 button. On the sync
  // page it calls this commit instead of showing a second save button inside
  // the page. Pushing to the cloud persists the config directly as before.
  if (props.registerSave) {
    props.registerSave(() => {
      if (!persistConfig()) return false;
      toast.show("同步配置已保存");
      return true;
    });
  }

  const missingTargetMessage = (): string => {
    if (isWebDAV()) return "请先填写 WebDAV 地址。";
    if (isS3()) return "请先填写 S3 Bucket、Access Key ID 与 Secret Access Key。";
    return "请先填写访问令牌。";
  };

  const guard = (): boolean => {
    if (!syncConfigReady(currentConfig())) {
      toast.show(missingTargetMessage(), "info");
      return false;
    }
    if (!password()) {
      toast.show("请先填写同步密码。", "info");
      return false;
    }
    return true;
  };

  const doTest = async () => {
    if (!syncConfigReady(currentConfig())) {
      toast.show(missingTargetMessage(), "info");
      return;
    }
    busy.set("test");
    try {
      await syncTestConnection(currentConfig());
      toast.show(
        isWebDAV()
          ? "WebDAV 连接成功，目录可访问。"
          : isS3()
            ? "S3 连接成功，Bucket 可访问。"
            : "GitHub 连接成功，令牌有效。",
        "success",
      );
    } catch (e) {
      toast.show(`连接失败：${errText(e)}`, "error");
    } finally {
      busy.set("");
    }
  };

  const doPush = async () => {
    if (!guard()) return;
    busy.set("push");
    try {
      let merged = false;
      if (!skipMerge()) {
        if (isSnapshot()) {
          // An empty WebDAV directory / S3 prefix returns an empty result so
          // the first push can proceed while still merging prior snapshots.
          const pulled = await syncPull(currentConfig());
          if (pulled.versionId) {
            syncDataChanged.set(syncDataChanged() + 1);
            merged = true;
          }
        } else if (gistId().trim() !== "") {
          await syncPull(currentConfig());
          syncDataChanged.set(syncDataChanged() + 1);
          merged = true;
        }
      }
      const res = await syncPush(currentConfig());
      if (isSnapshot()) {
        persistConfig();
      } else {
        persistConfig(res.gistId || undefined);
      }
      versionRefresh.set(versionRefresh() + 1);
      syncStatus.succeed();
      const parts = [`${res.sessions} 个连接`, `${res.keys} 个密钥`, `${res.providers} 个 AI 供应商`];
      const target = isSnapshot()
        ? res.versionId
          ? `（版本 ${res.versionId}）`
          : ""
        : res.gistId
          ? `（Gist ${res.gistId}）`
          : "";
      toast.show(
        `${merged ? "已合并云端更改并推送" : "已直接推送"}：${parts.join("、")}${target}`,
        "success",
      );
    } catch (e) {
      syncStatus.fail();
      toast.show(`上传失败：${errText(e)}`, "error");
    } finally {
      busy.set("");
    }
  };

  const doPull = async () => {
    if (!guard()) return;
    if (!isSnapshot() && !gistId()) {
      toast.show("还没有同步目标：请先上传一次，或填写已有的 Gist ID。", "info");
      return;
    }
    busy.set("pull");
    try {
      const res = await syncPull(currentConfig());
      if (isSnapshot() && !res.versionId) {
        toast.show(isS3() ? "S3 存储中还没有可下载的同步版本。" : "WebDAV 目录中还没有可下载的同步版本。", "info");
        return;
      }
      syncDataChanged.set(syncDataChanged() + 1);
      syncStatus.succeed();
      const parts: string[] = [];
      if (res.sessionsNew + res.sessionsUpdated > 0) {
        parts.push(`连接 新增 ${res.sessionsNew}、更新 ${res.sessionsUpdated}`);
      }
      if (res.keysNew + res.keysUpdated > 0) {
        parts.push(`密钥 新增 ${res.keysNew}、更新 ${res.keysUpdated}`);
      }
      if (res.providersNew + res.providersUpdated > 0) {
        parts.push(`AI 供应商 新增 ${res.providersNew}、更新 ${res.providersUpdated}`);
      }
      toast.show(parts.length > 0 ? `已下载合并：${parts.join("；")}` : "云端与本地一致，没有需要合并的更改。", "success");
    } catch (e) {
      syncStatus.fail();
      toast.show(`下载失败：${errText(e)}`, "error");
    } finally {
      busy.set("");
    }
  };

  return (
    <View testID="sync-page" style={{ paddingBottom: 28, flexDirection: "column" }}>
      <PageHeader title="同步" subtitle="通过 GitHub Gist、WebDAV 或 S3 在多台设备间同步连接、密钥和 AI 供应商配置。" />

      <SectionLabel label="同步目标" style={SECTION_CAPTION} />
      <Card>
        <Row label="同步方式" desc="WebDAV / S3 每次上传都会新建一个以时间命名的同步文件或对象，历史版本不会被覆盖。" testID="sync-provider-row">
          <Segmented
            value={() => provider()}
            onChange={(v) => provider.set(v as SyncProviderId)}
            items={[
              { value: "github", label: "GitHub Gist", testID: "sync-provider-github", checkTestID: "sync-provider-github-check" },
              { value: "webdav", label: "WebDAV", testID: "sync-provider-webdav", checkTestID: "sync-provider-webdav-check" },
              { value: "s3", label: "S3", testID: "sync-provider-s3", checkTestID: "sync-provider-s3-check" },
            ]}
          />
        </Row>
        {isWebDAV() ? (
          <>
            <Row
              label="WebDAV 地址"
              desc="填写已有目标目录的完整 URL（http/https），例如 https://dav.example.com/foxshell/。"
              alignTop
              testID="sync-webdav-url-row"
            >
              <FieldBox height={FIELD_H} width={280}>
                <Input
                  testID="sync-webdav-url"
                  value={webdavUrl()}
                  placeholder="https://dav.example.com/foxshell/"
                  onChange={(e) => webdavUrl.set(e.value.trim())}
                  style={{ ...INPUT_TEXT(), fontFamily: FONT_MONO }}
                />
              </FieldBox>
            </Row>
            <Row label="用户名" desc="WebDAV HTTP Basic 认证用户名；仅保存在本机。" alignTop testID="sync-webdav-username-row">
              <FieldBox height={FIELD_H} width={280}>
                <Input
                  testID="sync-webdav-username"
                  value={webDAVUsername()}
                  placeholder="WebDAV 用户名"
                  onChange={(e) => webDAVUsername.set(e.value)}
                  style={INPUT_TEXT()}
                />
              </FieldBox>
            </Row>
            <Row label="WebDAV 密码" desc="WebDAV 密码或应用专用密码；仅保存在本机。" alignTop last testID="sync-webdav-password-row">
              <MaskedInput
                testID="sync-webdav-password"
                value={() => webDAVPassword()}
                onChange={(v) => webDAVPassword.set(v)}
                width={280}
                placeholder="密码或应用专用密码"
              />
            </Row>
          </>
        ) : isS3() ? (
          <>
            <Row
              label="Endpoint"
              desc="S3 兼容 API 地址（按 path-style 访问）；留空使用 AWS 默认地址 https://s3.<Region>.amazonaws.com。"
              alignTop
              testID="sync-s3-endpoint-row"
            >
              <FieldBox height={FIELD_H} width={280}>
                <Input
                  testID="sync-s3-endpoint"
                  value={s3Endpoint()}
                  placeholder="https://s3.us-east-1.amazonaws.com"
                  onChange={(e) => s3Endpoint.set(e.value.trim())}
                  style={{ ...INPUT_TEXT(), fontFamily: FONT_MONO }}
                />
              </FieldBox>
            </Row>
            <Row label="Region" desc="签名区域；AWS 按 Bucket 所在区域填写，其他兼容服务常用 us-east-1 或 auto；留空默认 us-east-1。" alignTop testID="sync-s3-region-row">
              <FieldBox height={FIELD_H} width={280}>
                <Input
                  testID="sync-s3-region"
                  value={s3Region()}
                  placeholder="us-east-1"
                  onChange={(e) => s3Region.set(e.value.trim())}
                  style={{ ...INPUT_TEXT(), fontFamily: FONT_MONO }}
                />
              </FieldBox>
            </Row>
            <Row label="Bucket" desc="已存在的 Bucket 名称，不会自动创建。" alignTop testID="sync-s3-bucket-row">
              <FieldBox height={FIELD_H} width={280}>
                <Input
                  testID="sync-s3-bucket"
                  value={s3Bucket()}
                  placeholder="my-bucket"
                  onChange={(e) => s3Bucket.set(e.value.trim())}
                  style={{ ...INPUT_TEXT(), fontFamily: FONT_MONO }}
                />
              </FieldBox>
            </Row>
            <Row label="前缀" desc="可选的对象键前缀（目录），例如 foxshell/；留空表示 Bucket 根目录。" alignTop testID="sync-s3-prefix-row">
              <FieldBox height={FIELD_H} width={280}>
                <Input
                  testID="sync-s3-prefix"
                  value={s3Prefix()}
                  placeholder="foxshell/（可选）"
                  onChange={(e) => s3Prefix.set(e.value.trim())}
                  style={{ ...INPUT_TEXT(), fontFamily: FONT_MONO }}
                />
              </FieldBox>
            </Row>
            <Row label="Access Key ID" desc="S3 访问密钥 ID；仅保存在本机。" alignTop testID="sync-s3-access-key-row">
              <FieldBox height={FIELD_H} width={280}>
                <Input
                  testID="sync-s3-access-key"
                  value={s3AccessKey()}
                  placeholder="Access Key ID"
                  onChange={(e) => s3AccessKey.set(e.value.trim())}
                  style={{ ...INPUT_TEXT(), fontFamily: FONT_MONO }}
                />
              </FieldBox>
            </Row>
            <Row label="Secret Access Key" desc="S3 访问密钥；仅保存在本机，不会上传。" alignTop last testID="sync-s3-secret-key-row">
              <MaskedInput
                testID="sync-s3-secret-key"
                value={() => s3SecretKey()}
                onChange={(v) => s3SecretKey.set(v)}
                width={280}
                placeholder="Secret Access Key"
              />
            </Row>
          </>
        ) : (
          <>
            <Row label="访问令牌" desc="需要 GitHub 的 gist 权限；仅保存在本机。" alignTop testID="sync-token-row">
              <MaskedInput testID="sync-token" value={() => token()} onChange={(v) => token.set(v.trim())} width={280} placeholder="personal access token" />
            </Row>
            <Row
              label="Gist ID"
              desc="首次上传自动创建并保存；也可以填已有 ID 接管它。"
              alignTop
              last
              testID="sync-gistid-row"
            >
              <FieldBox height={FIELD_H} width={280}>
                <Input
                  testID="sync-gist-id"
                  value={gistId()}
                  placeholder="留空，首次上传时自动创建"
                  onChange={(e) => gistId.set(e.value.trim())}
                  style={{ ...INPUT_TEXT(), fontFamily: FONT_MONO }}
                />
              </FieldBox>
            </Row>
          </>
        )}
      </Card>

      <SectionLabel label="加密与同步" style={SECTION_CAPTION} />
      <Card>
        <View testID="sync-scope-row" style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 16, paddingBottom: 14, flexDirection: "column", gap: 8, borderBottomWidth: 1, borderBottomColor: C.borderSoft }}>
          <View style={{ flexDirection: "column", gap: 2 }}>
            <Text style={{ fontFamily: FONT_UI, fontSize: FS.lg, fontWeight: 600, lineHeight: 20, color: C.text }}>
              同步范围
            </Text>
            <Text style={{ fontFamily: FONT_UI, fontSize: FS.md, lineHeight: 19, color: C.textMuted }}>
              选择参与同步的内容；默认全选。恢复历史版本时可在弹窗中单独选择覆盖范围。
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 22 }}>
            {SYNC_SCOPE_ITEMS.map((item) => (
              <View testID={`sync-scope-item-${item.key}`} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Checkbox
                  testID={item.getTestID}
                  text={item.label}
                  checked={scope()[item.key]}
                  onChange={({ checked }) => scope.set({ ...scope(), [item.key]: checked })}
                />
              </View>
            ))}
          </View>
        </View>
        <Row
          label="同步密码"
          desc="用于 AES-256-GCM 加密同步内容；保存后加密保存在本机，顶栏立即同步不再弹窗。清空并保存即可取消保存；密码丢失后云端数据无法解密。"
          alignTop
          testID="sync-password-row"
        >
          <MaskedInput testID="sync-password" value={() => password()} onChange={(v) => password.set(v)} width={280} placeholder="加密同步数据" />
        </Row>
        <Row
          label="不合并直接推送"
          desc={
            isSnapshot()
              ? "默认推送前先拉取云端最新版本并在本地合并；开启后跳过合并，直接上传为新的时间命名版本。"
              : "默认推送前先拉取云端并在本地合并；开启后跳过合并，直接用最新本地版本覆盖云端。"
          }
          testID="sync-skip-merge-row"
        >
          <Switch testID="sync-skip-merge" on={() => skipMerge()} onToggle={() => skipMerge.set(!skipMerge())} />
        </Row>
        <Row
          label="推送到云端"
          desc={
            isSnapshot()
              ? `加密最新的本地配置，并在 ${syncSnapshotProviderLabel(provider())} 中新建一个以时间命名的${isS3() ? "对象" : "文件"}；不会覆盖旧版本。`
              : "加密最新的本地连接、密钥与 AI 供应商配置并推送。"
          }
          testID="sync-push-row"
        >
          <UiButton testID="sync-push" label="立即上传" size="sm" variant="secondary" icon="upload" onPress={doPush} />
        </Row>
        <Row
          label="从云端下载"
          desc={
            isSnapshot()
              ? `读取 ${syncSnapshotProviderLabel(provider())} 中时间最新的同步${isS3() ? "对象" : "文件"}，解密并合并到本机。`
              : "解密云端数据并合并到本机（按 ID 合并，远端覆盖同名项）。"
          }
          last
          testID="sync-pull-row"
        >
          <UiButton testID="sync-pull" label="立即下载" size="sm" variant="secondary" icon="download" onPress={doPull} />
        </Row>
      </Card>

      <VersionManager provider={provider} config={currentConfig} refreshKey={versionRefresh} />

      <View style={{ marginTop: 16, flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ width: 12, height: 12 }}>
          <Icon name="check" size={12} color={C.accent} />
        </View>
        <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
          同步内容全程加密后上传，云端存储只能看到密文。
        </Text>
      </View>
      {busy() !== "" ? (
        <View style={{ marginTop: 10, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="refresh-cw" size={12} color={C.accent} />
          <Text testID="sync-busy" style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            {busy() === "test" ? "正在测试连接…" : busy() === "push" ? "正在加密并上传…" : "正在下载并解密…"}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
