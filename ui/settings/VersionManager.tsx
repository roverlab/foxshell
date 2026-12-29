// Version management embedded in the Sync settings page. GitHub Gist history
// comes from REST revisions; WebDAV and S3 history is each backend's listing of
// timestamp-named snapshot files/objects. Rolling back restores a snapshot to
// the local machine only (no cloud merge or push); snapshot versions can also
// be deleted.
import { effect, signal, Text, untracked, View } from "nsgo";
import { Checkbox } from "nsgo/ui";
import { syncDeleteVersion, syncRollbackVersion, syncVersionsPage, type SyncConfig, type SyncVersion } from "xshell";
import { C, FS, FONT_MONO, FONT_UI, R, shadowMenu } from "../theme";
import { Badge, IconTile, SECTION_CAPTION, SectionLabel, UiButton } from "../ui";
import { ConfirmDialog } from "../components/Dialog";
import { Icon } from "../icons";
import { toast } from "../toast";
import { syncConfigReady, syncSnapshotProviderLabel, type SyncProviderId } from "../syncConfig";
import { FULL_SYNC_SCOPE, SYNC_SCOPE_ITEMS, type SyncScope } from "../syncScope";
import { Card, Row } from "./cards";
import { syncDataChanged } from "./SyncPage";

const VERSION_PAGE_SIZE = 10;

function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

function formatVersionTime(raw: string): string {
  if (!raw) return "时间未知";
  const t = new Date(raw);
  if (Number.isNaN(t.getTime())) return raw;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
}

/**
 * Version history, rollback and deletion for the Sync page's current (possibly
 * unsaved) provider settings.
 */
export function VersionManager(props: {
  provider: () => SyncProviderId;
  config: () => SyncConfig;
  refreshKey: () => number;
}) {
  const versions = signal<SyncVersion[]>([]);
  const nextCursor = signal("");
  const busy = signal(""); // "" | "rollback" | "delete"
  const loading = signal(false);
  const loadingMore = signal(false);
  const loadError = signal("");
  const rollbackTarget = signal<SyncVersion | null>(null);
  const restoreScope = signal<SyncScope>(FULL_SYNC_SCOPE);
  const deleteTarget = signal<SyncVersion | null>(null);
  let loadSeq = 0;

  const isS3 = () => props.provider() === "s3";
  const isSnapshot = () => props.provider() !== "github";
  const providerLabel = () => syncSnapshotProviderLabel(props.provider());
  const canList = () => {
    const cfg = props.config();
    if (!syncConfigReady(cfg)) return false;
    if (props.provider() === "github") return String(cfg.gistId ?? "").trim() !== "";
    return true;
  };
  const hasPassword = () => String(props.config().password ?? "").trim() !== "";
  const anyBusy = () => busy() !== "" || loading() || loadingMore();

  const loadPage = async (cursor: string, append: boolean, notify: boolean, limit = VERSION_PAGE_SIZE) => {
    const cfg = props.config();
    const snapshot = props.provider() !== "github";
    if (!canList()) {
      loadSeq += 1;
      versions.set([]);
      nextCursor.set("");
      loadError.set("");
      loading.set(false);
      loadingMore.set(false);
      return;
    }
    const seq = ++loadSeq;
    if (append) {
      loadingMore.set(true);
    } else {
      loading.set(true);
      loadingMore.set(false);
      versions.set([]);
      nextCursor.set("");
      loadError.set("");
    }
    try {
      const page = await syncVersionsPage(cfg, cursor, limit);
      if (seq !== loadSeq) return;
      const items = Array.isArray(page?.versions) ? page.versions : [];
      if (append) {
        const seen = new Set(versions().map((v) => v.id ?? ""));
        versions.set(versions().concat(items.filter((v) => !seen.has(v.id ?? ""))));
      } else {
        versions.set(items);
      }
      nextCursor.set(page?.nextCursor ?? "");
      loadError.set("");
    } catch (e) {
      if (seq !== loadSeq) return;
      const msg = errText(e);
      if (append) {
        toast.show(`加载更多版本失败：${msg}`, "error");
      } else {
        loadError.set(msg);
        if (notify) toast.show(`读取${snapshot ? `${providerLabel()} 文件列表` : "版本历史"}失败：${msg}`, "error");
      }
    } finally {
      if (seq === loadSeq) {
        loading.set(false);
        loadingMore.set(false);
      }
    }
  };

  const loadMore = async () => {
    const cursor = nextCursor();
    if (!cursor || anyBusy() || !canList()) return;
    await loadPage(cursor, true, false);
  };

  // Refresh the history list on mount, when switching provider, and whenever
  // the parent successfully pushes a new version.
  effect(() => {
    props.refreshKey();
    props.provider();
    untracked(() => {
      void loadPage("", false, false);
    });
  });

  const doRollback = async () => {
    const target = rollbackTarget();
    if (!target) return;
    rollbackTarget.set(null);
    const cfg = props.config();
    if (!canList()) {
      toast.show("请先配置同步目标并推送一个版本。", "info");
      return;
    }
    if (!String(cfg.password ?? "").trim()) {
      toast.show("请先填写同步密码。", "info");
      return;
    }
    if (anyBusy()) return;
    busy.set("rollback");
    try {
      const restored = await syncRollbackVersion(cfg, target.id ?? "", restoreScope());
      syncDataChanged.set(syncDataChanged() + 1);
      const parts: string[] = [];
      if (restoreScope().sessions) parts.push(`${restored.sessions} 个连接`);
      if (restoreScope().keys) parts.push(`${restored.keys} 个密钥`);
      if (restoreScope().models) parts.push(`${restored.providers} 个 AI 供应商`);
      toast.show(
        `已恢复到本地版本 ${restored.shortID || target.shortID || ""}：${parts.join("、") || "未选择覆盖范围"}（未推送到云端）`,
        "success",
      );
    } catch (e) {
      toast.show(`恢复历史版本失败：${errText(e)}`, "error");
    } finally {
      busy.set("");
    }
  };

  const doDelete = async () => {
    const target = deleteTarget();
    if (!target) return;
    deleteTarget.set(null);
    if (!isSnapshot()) return;
    if (anyBusy()) return;
    const keepCount = Math.max(VERSION_PAGE_SIZE, versions().length);
    busy.set("delete");
    try {
      await syncDeleteVersion(props.config(), target.id ?? "");
      busy.set("");
      toast.show(`已删除版本 ${target.shortID || target.id || ""}`, "success");
      // Keep the pages already loaded visible after deleting one version.
      await loadPage("", false, false, Math.min(keepCount, 100));
    } catch (e) {
      toast.show(`删除版本失败：${errText(e)}`, "error");
    } finally {
      busy.set("");
    }
  };

  return (
    <View testID="version-manager" style={{ flexDirection: "column" }}>
      <SectionLabel label="版本管理" style={SECTION_CAPTION} />
      <Text style={{ marginBottom: 10, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted }}>
        {isSnapshot()
          ? `每次推送都会在 ${providerLabel()} 中新建一个以时间命名的同步${isS3() ? "对象" : "文件"}；版本列表直接来自云端列表，可恢复到任意本地版本，也可删除不再需要的版本。`
          : "云端同步目标保留每次推送的版本快照，可恢复到任意历史版本。恢复只替换本机数据，不会合并或推送到云端。"}
      </Text>
      <Card>
        <Row
          label="历史版本"
          desc={!syncConfigReady(props.config())
            ? isSnapshot()
              ? isS3()
                ? "请先填写 S3 Bucket、Access Key ID 与 Secret Access Key，首次推送会创建第一个时间命名版本。"
                : "请先填写 WebDAV 目录地址，首次推送会创建第一个时间命名版本。"
              : "请先填写访问令牌并保存，然后推送一次。"
            : props.provider() === "github" && String(props.config().gistId ?? "").trim() === ""
              ? "首次推送会自动创建同步目标与初始版本。"
              : !hasPassword()
                ? "填写同步密码后才能恢复历史版本。"
                : isSnapshot()
                  ? `版本直接列出 ${providerLabel()} 中的时间命名同步${isS3() ? "对象" : "文件"}；可恢复到本地或删除任意版本。`
                  : "选择任意历史版本可将其对应的连接、密钥与 AI 供应商配置恢复到本机。"}
          last={versions().length === 0 && loadError() === ""}
          descTestID="version-config-hint"
        >
          <UiButton
            testID="version-refresh"
            label="刷新版本"
            size="sm"
            variant="secondary"
            icon="refresh-cw"
            disabled={anyBusy() || !canList()}
            onPress={() => void loadPage("", false, true)}
          />
        </Row>
        {loadError() !== "" ? (
          <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 14, paddingBottom: 14, flexDirection: "column", gap: 3 }}>
            <Text testID="version-error" style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 18, color: C.danger }}>
              {isSnapshot() ? `读取 ${providerLabel()} 文件列表失败` : "读取版本历史失败"}
            </Text>
            <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 17, color: C.textMuted }}>{loadError()}</Text>
          </View>
        ) : versions().length === 0 ? (
          <View testID="version-empty" style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 14, paddingBottom: 16, flexDirection: "column", gap: 3 }}>
            <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 18, color: C.textSecondary }}>
              {loading() ? (isSnapshot() ? `正在读取 ${providerLabel()} 文件列表…` : "正在读取版本历史…") : "暂无历史版本"}
            </Text>
            <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 17, color: C.textMuted }}>
              {isS3()
                ? "推送一次后，S3 Bucket 同步前缀下的时间命名对象会显示在这里。"
                : props.provider() === "webdav"
                  ? "推送一次后，WebDAV 目录中的时间命名同步文件会显示在这里。"
                  : "推送一次后，这里会显示可恢复的版本记录。"}
            </Text>
          </View>
        ) : (
          <Each of={versions()} key={(v) => v.id ?? ""}>
            {(item, index) => {
              const v = () => item();
              return (
                <View
                  testID={`version-row-${v().shortID ?? ""}`}
                  style={{
                    paddingLeft: 20,
                    paddingRight: 20,
                    paddingTop: 14,
                    paddingBottom: 14,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    borderBottomWidth: index() === versions().length - 1 ? 0 : 1,
                    borderBottomColor: C.borderSoft,
                  }}
                >
                  <IconTile icon="git-commit-horizontal" size={28} iconSize={14} tone="neutral" />
                  <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text
                        testID={`version-hash-${v().shortID ?? ""}`}
                        style={{ fontFamily: FONT_MONO, fontSize: 12, fontWeight: 600, lineHeight: 17, color: C.text }}
                      >
                        {v().shortID}
                      </Text>
                      {index() === 0 ? <Badge label="最新" tone="accent" /> : null}
                    </View>
                    <Text style={{ numberOfLines: 1, textOverflow: "ellipsis", fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textMuted }}>
                      {`${formatVersionTime(v().createdAt ?? "")} · ${v().title || "同步快照"}`}
                    </Text>
                  </View>
                  <UiButton
                    testID={`version-rollback-${v().shortID ?? ""}`}
                    label="恢复"
                    size="sm"
                    variant="secondary"
                    icon="rotate-ccw"
                    disabled={anyBusy()}
                    onPress={() => {
                      restoreScope.set(FULL_SYNC_SCOPE);
                      rollbackTarget.set(v());
                    }}
                  />
                  {isSnapshot() ? (
                    <UiButton
                      testID={`version-delete-${v().shortID ?? ""}`}
                      label="删除"
                      size="sm"
                      variant="ghost"
                      icon="trash"
                      disabled={anyBusy()}
                      onPress={() => deleteTarget.set(v())}
                    />
                  ) : null}
                </View>
              );
            }}
          </Each>
        )}
        {nextCursor() !== "" ? (
          <View
            testID="version-load-more-row"
            style={{
              paddingLeft: 20,
              paddingRight: 20,
              paddingTop: 12,
              paddingBottom: 14,
              borderTopWidth: 1,
              borderTopColor: C.borderSoft,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <UiButton
              testID="version-load-more"
              label={loadingMore() ? "正在加载…" : "加载更多"}
              size="sm"
              variant="secondary"
              icon="chevron-down"
              disabled={anyBusy() || !canList()}
              onPress={() => void loadMore()}
            />
          </View>
        ) : null}
      </Card>

      {anyBusy() ? (
        <View testID="version-busy" style={{ marginTop: 10, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="refresh-cw" size={12} color={C.accent} />
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            {busy() === "rollback"
              ? "正在恢复到本机…"
              : busy() === "delete"
                ? "正在删除版本…"
                : loadingMore()
                  ? "正在加载更多版本…"
                  : isSnapshot()
                    ? `正在读取 ${providerLabel()} 文件列表…`
                    : "正在读取版本历史…"}
          </Text>
        </View>
      ) : null}

      {rollbackTarget() ? (
        <View testID="restore-scope-picker" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 120, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.45)" }}>
          <View style={{ width: 380, borderRadius: R.xl, borderWidth: 1, borderColor: C.border, backgroundColor: C.bgOverlay, boxShadow: shadowMenu(), padding: 18, flexDirection: "column", gap: 12 }}>
            <Text style={{ fontFamily: FONT_UI, fontSize: 15, fontWeight: 600, lineHeight: 22, color: C.text }}>
              恢复到历史版本
            </Text>
            <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted }}>
              {`版本 ${rollbackTarget()!.shortID ?? ""}（${formatVersionTime(rollbackTarget()!.createdAt ?? "")}）：选择要覆盖的本机内容，默认全选；与同步范围相互独立，仅恢复到本地、不会推送到云端。`}
            </Text>
            <View style={{ flexDirection: "column", gap: 8 }}>
              {SYNC_SCOPE_ITEMS.map((item) => (
                <View testID={`restore-scope-item-${item.key}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Checkbox
                    testID={`restore-scope-${item.key}`}
                    text={item.label}
                    checked={restoreScope()[item.key]}
                    onChange={({ checked }) => restoreScope.set({ ...restoreScope(), [item.key]: checked })}
                  />
                </View>
              ))}
            </View>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <UiButton testID="restore-scope-cancel" label="取消" size="sm" variant="secondary" onPress={() => rollbackTarget.set(null)} />
              <UiButton
                testID="restore-scope-confirm"
                label="恢复到本机"
                size="sm"
                variant="primary"
                onPress={() => void doRollback()}
              />
            </View>
          </View>
        </View>
      ) : null}

      {deleteTarget() ? (
        <ConfirmDialog
          title="删除历史版本"
          message={`将从 ${isS3() ? "S3 存储" : "WebDAV 目录"}永久删除版本 ${deleteTarget()!.shortID ?? ""}（${formatVersionTime(deleteTarget()!.createdAt ?? "")}）对应的同步${isS3() ? "对象" : "文件"}。本机当前数据不受影响，删除后无法恢复该云端版本。`}
          confirmLabel="删除版本"
          danger
          onConfirm={() => void doDelete()}
          onCancel={() => deleteTarget.set(null)}
        />
      ) : null}
    </View>
  );
}
