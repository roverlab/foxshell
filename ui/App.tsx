import { effect, mount, Storage, signal, untracked, View, Text } from "nsgo";
import {
  loadKeys,
  loadSessions,
  loadSyncConfig,
  newUUID,
  saveKeys,
  saveSessions,
  saveSyncConfig,
  localPickSyncFile,
  localReadSyncFile,
  localExportSyncFile,
  localImportSyncFile,
  setShellTheme,
  setTerminalAppearance,
  relayoutTerminals,
  LiveResizeShell,
  installQuitGuard,
  setOpenTabCount,
  resolveQuitRequest,
  syncPull,
  syncPushIfChanged,
  type SyncConfig,
} from "xshell";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { SyncPasswordDialog } from "./components/SyncPasswordDialog";
import { type MinimizedTab, TabBar, TerminalPane } from "./terminal/Terminal";
import { initTerminalAppearance, terminalAppearance, terminalSchemeToWire } from "./terminal/appearance";
import { SftpWindow } from "./sftp/Sftp";
import {
  ConfirmDialog,
  GroupDialog,
  PasswordDialog,
  SessionDialog,
  type SessionSpec,
} from "./components/Dialog";
import { KeyListDialog } from "./components/KeyListDialog";
import { KeyEditorDialog } from "./components/KeyEditorDialog";
import { AIPanel } from "./ai/AIPanel";
import { createAIController } from "./ai/controller";
import { SettingsDialog } from "./settings/SettingsDialog";
import { syncDataChanged } from "./settings/SyncPage";
import { syncStatus } from "./syncStatus";
import { syncConfigMissingMessage, syncConfigReady, syncProviderOf } from "./syncConfig";
import { normalizeSyncScope } from "./syncScope";
import {
  ROOT_ORDER_KEY,
  effectiveRootOrder,
  groupNameFromToken,
  groupToken,
  namedGroupOrder,
  normalizeRootOrder,
} from "./sidebarOrder";
import { Icon } from "./icons";
import { C, FIELD_H, FONT_UI, HIGHLIGHT, initAppearance, LAYOUT_LIMITS, layout, M, R, shadowMenu } from "./theme";
import { ToastHost } from "./components/ToastHost";
import { toast } from "./toast";
import {
  AUTH_KEY,
  normalizeAuthType,
  uiKey,
  type Session,
  type SSHKey,
  type Tab,
} from "./data";

// Tab numbers count up within one run of the app; tabs themselves are never
// restored on a cold start (only the saved sessions are).
let tabSeq = 0;
let debugTrace = "";

function makeSessionId(existing: Session[]): string {
  let id = newUUID();
  while (existing.some((s) => s.id === id)) id = newUUID();
  return id;
}

function normalizeSession(s: Partial<Session>): Session {
  const port = Number(s.port);
  return {
    id: String(s.id ?? ""),
    name: String(s.name ?? ""),
    group: String(s.group ?? "").trim(),
    host: String(s.host ?? ""),
    port: port > 0 ? Math.min(65535, Math.round(port)) : 22,
    protocol: String(s.protocol ?? "").trim() || "SSH",
    username: String(s.username ?? "").trim() || "root",
    password: String(s.password ?? ""),
    authType: normalizeAuthType(s.authType),
    keyId: String(s.keyId ?? ""),
  };
}

function readStoredKeys(): SSHKey[] {
  try {
    const raw = loadKeys() as unknown as Partial<SSHKey>[];
    const list = Array.isArray(raw) ? raw : [];
    return list.map((k) => ({
      id: String(k.id ?? ""),
      name: String(k.name ?? ""),
      privateKey: String(k.privateKey ?? ""),
      passphrase: String(k.passphrase ?? ""),
      fingerprint: String(k.fingerprint ?? ""),
    }));
  } catch (e) {
    return [];
  }
}

// readStoredSessions loads the locally saved sessions at startup. A missing
// file is an empty tree; a broken file is reported instead of silently lost.
function readStoredSessions(): { list: Session[]; error: string } {
  try {
    const raw = loadSessions() as unknown as Partial<Session>[];
    const list = Array.isArray(raw) ? raw : [];
    return {
      list: list.map(normalizeSession).filter((s) => s.id !== "" && s.name !== ""),
      error: "",
    };
  } catch (e) {
      return { list: [], error: `读取本地连接失败：${String(e)}` };
  }
}

function normalizeExtraGroups(list: string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const name = raw.trim();
    if (name === "" || out.indexOf(name) >= 0) continue;
    out.push(name);
  }
  return out;
}

function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

// A quiet notice that floats over the workspace instead of taking part in the
// column layout, so showing a message never changes the workspace height.
function NoticeBar(props: { text: string; onClose: () => void }) {
  const hover = signal(false);
  return (
    <View
      testID="infobar"
      style={{
        position: "absolute",
        top: M.titleH + 8,
        left: 10,
        right: 10,
        zIndex: 300,
        height: M.infoH + 4,
        backgroundColor: C.bgElevated,
        borderWidth: 1,
        borderColor: C.border,
        borderRadius: R.md,
        boxShadow: shadowMenu(),
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 12,
        paddingRight: 4,
      }}
    >
      <View style={{ width: 14, height: 14 }}>
        <Icon name="info" size={14} />
      </View>
      <Text
        testID="info-text"
        style={{
          marginLeft: 8,
          flexGrow: 1,
          fontFamily: FONT_UI,
          fontSize: 12,
          lineHeight: 16,
          color: C.textSecondary,
        }}
      >
        {props.text}
      </Text>
      <View
        testID="info-close"
        accessibilityLabel="关闭提示"
        onPress={props.onClose}
        onMouseEnter={() => hover.set(true)}
        onMouseLeave={() => hover.set(false)}
        style={{
          width: 22,
          height: 22,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: R.sm,
          backgroundColor: hover() ? C.bgHoverStrong : "transparent",
        }}
      >
        <Icon name="x" size={12} />
      </View>
    </View>
  );
}

function App() {
  initAppearance();
  initTerminalAppearance();
  syncStatus.init();

  // The shell keeps its own ANSI palette per light/dark appearance. The fixed
  // monochrome highlight only styles app-drawn placeholder buttons, so push
  // that pair without touching the terminal palette or cursor.
  effect(() => {
    setShellTheme(HIGHLIGHT.dark, HIGHLIGHT.light);
  });

  // Push the resolved dark/light schemes selected in Settings → 终端外观.
  // Editing a custom scheme updates this signal-driven effect immediately, so
  // mounted terminals repaint in place without reconnecting SSH.
  effect(() => {
    const dark = terminalAppearance.darkScheme();
    const light = terminalAppearance.lightScheme();
    try {
      void Promise.resolve(
        setTerminalAppearance(terminalSchemeToWire(dark), terminalSchemeToWire(light)),
      ).catch(() => {});
    } catch {
      // Leave the backend's last valid scheme active if a push is rejected.
    }
  });

  const stored = readStoredSessions();
  const tabs = signal<Tab[]>([]);
  const activeId = signal("");
  const sessions = signal<Session[]>(stored.list);
  const keys = signal<SSHKey[]>(readStoredKeys());
  // A cold start has no open tab and nothing selected; only the saved sessions
  // are restored into the tree. A session opens a tab only when the user asks.
  const selectedSession = signal("");
  // Sidebar groups are selectable too; selecting one clears the session
  // selection (AI context then follows the active tab, as with no selection).
  const selectedGroup = signal("");
  const notice = signal(stored.error);
  const infoVisible = signal(true);
  const dialog = signal<{ mode: "new" | "edit"; sessionId?: string } | null>(null);
  const sftpSessionId = signal<string | null>(null);
  // Minimizing only hides the SFTP overlay; the mounted window keeps its
  // connection, directory state and running transfers until it is closed.
  const sftpMinimized = signal(false);
  const passwordPrompt = signal<{ tabId: string; sessionId: string; forSftp?: boolean } | null>(null);
  const confirmDelete = signal<Session | null>(null);
  const groupDialog = signal<{ mode: "rename"; group: string } | { mode: "new" } | null>(null);
  const confirmDeleteGroup = signal<string | null>(null);
  // 关闭程序前的确认：仍有标签页时由 Go 退出守卫回调打开。
  const quitPromptOpen = signal(false);
  const quitPromptTabs = signal(0);
  const keyManagerOpen = signal(false);
  const keyEditor = signal<{ mode: "add" | "edit"; keyId?: string } | null>(null);
  const syncPromptOpen = signal(false);
  const settingsStartTab = signal<"providers" | "exec" | "appearance" | "terminal" | "sync" | "about">("appearance");
  // Empty named groups (created from the sidebar context menu) are kept
  // separately from sessions, so a group can exist before it has any session.
  const extraGroups = signal<string[]>([]);
  // Root sidebar order: ungrouped sessions and named groups interleaved. Stored
  // as opaque tokens in a local UI preference; effectiveRootOrder reconciles
  // them against the current sessions/groups on every read.
  const rootOrder = signal<string[]>([]);

  const selectSession = (id: string) => {
    selectedGroup.set("");
    selectedSession.set(id);
  };

  const selectGroup = (group: string) => {
    selectedSession.set("");
    selectedGroup.set(group);
  };

  effect(() => {
    try {
      void Storage.getItem("foxshell.groups")
        .then((raw) => {
          if (!raw) return;
          try {
            const parsed = JSON.parse(raw) as unknown;
            if (!Array.isArray(parsed)) return;
            extraGroups.set(normalizeExtraGroups(parsed.map((x) => String(x))));
          } catch {
            // Ignore corrupt folder preferences.
          }
        })
        .catch(() => {});
    } catch {
      // Storage may be disabled in sandboxes.
    }
  });

  effect(() => {
    try {
      void Storage.getItem(ROOT_ORDER_KEY)
        .then((raw) => {
          if (!raw) return;
          try {
            rootOrder.set(normalizeRootOrder(JSON.parse(raw)));
          } catch {
            // Ignore corrupt root-order preferences.
          }
        })
        .catch(() => {});
    } catch {
      // Storage may be disabled in sandboxes.
    }
  });

  const showNotice = (msg: string) => {
    notice.set(msg);
    infoVisible.set(true);
  };

  const persist = (list: Session[]) => {
    try {
      saveSessions(list);
    } catch (e) {
      showNotice(`保存本地连接失败：${String(e)}`);
    }
  };

  const persistKeys = (list: SSHKey[]) => {
    keys.set(list);
    try {
      saveKeys(list);
    } catch (e) {
      showNotice(`保存密钥失败：${String(e)}`);
    }
  };

  // A cloud sync pull rewrites the local stores on disk; reload both signals
  // so the session tree and key manager reflect the merged data at once.
  effect(() => {
    syncDataChanged();
    const reloaded = readStoredSessions();
    if (reloaded.error === "") sessions.set(reloaded.list);
    keys.set(readStoredKeys());
  });

  // Saving the key list without a removed key would leave sessions pointing
  // at a dangling id: fall back to password auth for them.
  const saveKeysAndFixSessions = (list: SSHKey[]) => {
    const alive = new Set(list.map((k) => k.id));
    const dangling = sessions().some((s) => s.authType === AUTH_KEY && s.keyId !== "" && !alive.has(s.keyId));
    persistKeys(list);
    if (dangling) {
      const next = sessions().map((s) =>
        s.authType === AUTH_KEY && s.keyId !== "" && !alive.has(s.keyId) ? { ...s, authType: "password", keyId: "" } : s,
      );
      sessions.set(next);
      persist(next);
    }
  };

  const resolve = (id: string): Session | null => sessions().find((s) => s.id === id) ?? null;

  const currentTab = (): Tab | null => {
    const list = tabs();
    const id = activeId();
    return list.find((t) => t.id === id) ?? (list.length > 0 ? list[0] : null);
  };
  const currentSession = (): Session | null => {
    const t = currentTab();
    return t ? resolve(t.sessionId) : null;
  };
  const selected = (): Session | null => sessions().find((s) => s.id === selectedSession()) ?? null;

  // The AI panel follows only the active terminal tab. A single click on a
  // sidebar connection only selects that row; switching tabs (or opening a tab)
  // is what changes the visible conversation.
  const aiSessionId = (): string => {
    const t = currentTab();
    return t ? t.sessionId : "";
  };
  const aiViewId = (): string => {
    const t = currentTab();
    return t ? t.id : "";
  };
  const aiExecTabId = (sid: string): string => {
    const active = currentTab();
    if (active && active.sessionId === sid) return active.id;
    const matching = tabs().filter((t) => t.sessionId === sid);
    if (matching.length === 0) return "";
    const online = matching.find((t) => t.connected);
    return (online ?? matching[0]).id;
  };
  const ai = createAIController({ sessionId: aiSessionId, viewId: aiViewId, execTabId: aiExecTabId });

  // Showing or hiding the AI panel resizes the terminal column by layout
  // alone. Nudge mounted terminals to redraw at their new width so their grid,
  // PTY winsize and status-bar size stay in sync without reconnecting SSH.
  let lastPanelOpen = ai.panelOpen();
  effect(() => {
    const open = ai.panelOpen();
    if (open === lastPanelOpen) return;
    lastPanelOpen = open;
    relayoutTerminals();
  });

  effect(() => {
    syncDataChanged();
    ai.reloadConfig();
  });

  effect(() => {
    if (!ai.configOpen()) settingsStartTab.set("appearance");
  });

  // 关闭窗口 / 退出程序时，Go 侧的退出守卫按当前标签页数量决定：没有标签页
  // 直接关闭；仍有标签页则暂停退出，回调这里显示确认对话框，用户选择后再
  // 告诉守卫继续退出或取消。
  effect(() => {
    setOpenTabCount(tabs().length);
  });
  effect(() => {
    installQuitGuard((count) => {
      quitPromptTabs.set(count);
      quitPromptOpen.set(true);
    });
  });

  const openSettings = (tab: "providers" | "exec" | "appearance" | "terminal" | "sync" | "about" = "appearance") => {
    settingsStartTab.set(tab);
    ai.openConfig();
  };

  // 文件菜单的导入/导出复用同步的加密快照格式（foxshell-sync.json）：
  // 导出用同步密码加密当前本机配置，导入解密后替换本机连接、密钥与 AI 供应商。
  const importConfig = () => {
    const password = String(loadSyncConfig()?.password ?? "");
    if (password.trim() === "") {
      toast.show("请先在「设置 → 同步」中填写并保存同步密码，再导入配置。", "info");
      openSettings("sync");
      return;
    }
    void Promise.resolve(localPickSyncFile())
      .then((path) => {
        const picked = typeof path === "string" ? path.trim() : "";
        if (picked === "") return; // cancelled
        const raw = localReadSyncFile(picked);
        const res = localImportSyncFile(raw, password, normalizeSyncScope(loadSyncConfig()?.scope));
        syncDataChanged.set(syncDataChanged() + 1);
        toast.show(
          `已导入配置：${res.sessions} 个连接、${res.keys} 个密钥、${res.providers} 个 AI 供应商（仅本机，未同步到云端）`,
          "success",
        );
      })
      .catch((e) => toast.show(`导入配置失败：${errText(e)}`, "error"));
  };

  const exportConfig = () => {
    const password = String(loadSyncConfig()?.password ?? "");
    if (password.trim() === "") {
      toast.show("请先在「设置 → 同步」中填写并保存同步密码，再导出配置。", "info");
      openSettings("sync");
      return;
    }
    void Promise.resolve(localExportSyncFile("foxshell-sync.json", password))
      .then((path) => {
        if (typeof path === "string" && path.trim() !== "") toast.show("已导出配置文件（foxshell-sync.json）", "success");
      })
      .catch((e) => toast.show(`导出配置失败：${errText(e)}`, "error"));
  };

  // 顶栏同步按钮执行真实同步：设置了已保存的同步密码时直接开始，否则弹窗
  // 收集（可勾选保存到本机 sync.json）；未配置令牌时直接报错。已有目标时先
  // 拉取合并云端内容，再对合并后的同步配置做条件上传：与云端最新版本一致
  // 时不上传（快照目标不新建文件/对象），只有确有变化才推送；首次同步直接
  // 上传并创建目标。
  // 任何一步失败都会在顶部中央 toast 显示具体原因，并把顶栏状态置为红色
  // 「同步失败」，不再假装成功；同步失败时不会保存新输入的密码。
  const startQuickSync = () => {
    if (syncStatus.tone() === "busy") return;
    let cfg: SyncConfig;
    try {
      cfg = loadSyncConfig() ?? {};
    } catch (e) {
      const msg = errText(e);
      syncStatus.fail();
      toast.show(`同步失败：${msg}`, "error");
      return;
    }
    const provider = syncProviderOf(cfg);
    if (!syncConfigReady(cfg)) {
      syncStatus.refresh();
      toast.show(`同步失败：${syncConfigMissingMessage(provider)}`, "error");
      return;
    }
    const savedPassword = String(cfg.password ?? "");
    if (savedPassword.trim() !== "") {
      void runQuickSync(savedPassword, false);
      return;
    }
    syncPromptOpen.set(true);
  };

  const runQuickSync = async (password: string, remember: boolean) => {
    syncPromptOpen.set(false);
    syncStatus.setBusy("同步中…");
    let cfg: SyncConfig;
    try {
      cfg = loadSyncConfig() ?? {};
    } catch (e) {
      syncStatus.fail();
      toast.show(`同步失败：${errText(e)}`, "error");
      return;
    }
    const provider = syncProviderOf(cfg);
    const snapshot = provider !== "github";
    if (!syncConfigReady(cfg)) {
      syncStatus.refresh();
      toast.show(`同步失败：${syncConfigMissingMessage(provider)}`, "error");
      return;
    }
    const skipMerge = !!cfg.skipMerge;
    const activeCfg: SyncConfig = { ...cfg, password };
    let gistId = String(cfg.gistId ?? "").trim();
    let merged = false;
    try {
      if (!skipMerge) {
        if (snapshot) {
          const pulled = await syncPull(activeCfg);
          if (pulled.versionId) {
            syncDataChanged.set(syncDataChanged() + 1);
            merged = true;
          }
        } else if (gistId !== "") {
          const pulled = await syncPull(activeCfg);
          const returned = String(pulled.gistId ?? "").trim();
          if (returned !== "") gistId = returned;
          syncDataChanged.set(syncDataChanged() + 1);
          merged = true;
        }
      }
      if (!snapshot && gistId !== "") activeCfg.gistId = gistId;
      const pushed = await syncPushIfChanged(activeCfg);
      const nextTarget = snapshot ? "" : String(pushed.gistId ?? "").trim();
      const targetChanged = !snapshot && nextTarget !== "" && nextTarget !== String(cfg.gistId ?? "").trim();
      if (remember || targetChanged) {
        const nextCfg: SyncConfig = {
          ...cfg,
          gistId: !snapshot && nextTarget !== "" ? nextTarget : cfg.gistId,
        };
        if (remember) nextCfg.password = password;
        saveSyncConfig(nextCfg);
      }
      syncStatus.succeed();
      if (pushed.unchanged) {
        toast.show(
          snapshot ? "同步完成：与云端配置一致，未上传新版本" : "同步完成：与云端配置一致，无需上传",
          "success",
        );
        return;
      }
      if (snapshot) {
        const version = String(pushed.versionId ?? "").trim();
        const suffix = version !== "" ? `（${version}）` : "";
        toast.show(merged ? `同步完成：已合并云端更改并上传新版本${suffix}` : `同步完成：已上传新版本${suffix}`);
      } else {
        toast.show(
          gistId === ""
            ? "同步完成：已创建同步目标并上传本地配置"
            : skipMerge
              ? "同步完成：已直接用最新本地版本覆盖云端"
              : "同步完成：已合并云端更改并上传本地配置",
        );
      }
    } catch (e) {
      const msg = errText(e);
      syncStatus.fail();
      toast.show(`同步失败：${msg}`, "error");
    }
  };

  // Every open action creates a fresh tab with its own terminal connection:
  // double-clicking a session or copying a tab starts a new SSH login and a
  // clean terminal, never reusing a previous tab's screen or shell state.
  const newTab = (s: Session): Tab => {
    tabSeq += 1;
    const list = tabs();
    const used = new Set(list.map((t) => t.id));
    const base = uiKey(s.name, "session");
    let id = base;
    let suffix = 2;
    while (used.has(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
    return {
      id,
      num: tabSeq,
      title: s.name,
      sessionId: s.id,
      connId: id,
      connected: false,
      connectKey: 0,
    };
  };

  const onConnectionChange = (id: string, connected: boolean) => {
    tabs.set(tabs().map((t) => (t.id === id ? { ...t, connected } : t)));
    if (connected) void ai.refreshEnv(id);
  };

  const addTab = (s: Session) => {
    const tab = newTab(s);
    tabs.set([...tabs(), tab]);
    activeId.set(tab.id);
    selectSession(s.id);
    ai.onTabActivated(tab.id);
  };

  const activateTab = (id: string) => {
    const tab = tabs().find((t) => t.id === id);
    activeId.set(id);
    if (tab) selectSession(tab.sessionId);
    ai.onTabActivated(id);
  };

  // Close one or more tabs in one state update. When the active tab is being
  // closed, prefer the surviving tab that asked for the action (close others /
  // left / right), then the nearest survivor to its left, then to its right.
  const closeTabs = (ids: string[], preferredActiveId?: string) => {
    const list = tabs();
    const closing = new Set(ids.filter((id) => list.some((t) => t.id === id)));
    if (closing.size === 0) return;
    const remaining = list.filter((t) => !closing.has(t.id));
    const activeBefore = activeId();
    let nextActive = activeBefore;
    if (closing.has(activeBefore) || !remaining.some((t) => t.id === nextActive)) {
      if (preferredActiveId && remaining.some((t) => t.id === preferredActiveId)) {
        nextActive = preferredActiveId;
      } else if (remaining.length === 0) {
        nextActive = "";
      } else {
        const idx = list.findIndex((t) => t.id === activeBefore);
        let chosen = "";
        for (let i = idx - 1; i >= 0; i -= 1) {
          if (!closing.has(list[i].id)) {
            chosen = list[i].id;
            break;
          }
        }
        if (!chosen) {
          for (let i = Math.max(0, idx + 1); i < list.length; i += 1) {
            if (!closing.has(list[i].id)) {
              chosen = list[i].id;
              break;
            }
          }
        }
        nextActive = chosen || remaining[0].id;
      }
    }
    tabs.set(remaining);
    if (activeId() !== nextActive) activeId.set(nextActive);
    if (nextActive) {
      const nt = remaining.find((t) => t.id === nextActive);
      if (nt) selectSession(nt.sessionId);
    }
    const prompt = passwordPrompt();
    for (const id of closing) ai.dropTab(id);
    if (prompt && prompt.tabId !== "" && closing.has(prompt.tabId)) {
      passwordPrompt.set(null);
    }
    if (nextActive && nextActive !== activeBefore) ai.onTabActivated(nextActive);
  };

  const closeTab = (id: string) => closeTabs([id]);

  const moveTab = (id: string, to: number) => {
    const list = tabs().slice();
    const from = list.findIndex((t) => t.id === id);
    if (from < 0 || from === to || to < 0 || to >= list.length) return;
    const [tab] = list.splice(from, 1);
    list.splice(to, 0, tab);
    tabs.set(list);
  };

  // Session drag-and-drop persists membership and per-bucket order into the
  // encrypted sessions store: the group field decides membership ("" is
  // ungrouped) and array order is the order inside each bucket. The root
  // interleaving of ungrouped sessions and named group blocks is a sidebar UI
  // preference (rootOrder tokens) updated alongside when provided.
  const moveSession = (id: string, group: string, index: number, nextRootOrder?: string[]) => {
    const list = sessions();
    const from = list.findIndex((s) => s.id === id);
    if (from < 0) return;
    const moving = list[from];
    const targetGroup = String(group ?? "").trim();
    const originalIndex = list.slice(0, from).filter((s) => s.group === moving.group).length;
    if (targetGroup === moving.group && originalIndex === index) {
      // The ungrouped position among sessions may stay the same while the
      // session moves relative to a group block in the root token order.
      if (nextRootOrder) applyRootOrder(nextRootOrder);
      return;
    }
    const order: string[] = [];
    if (targetGroup === "" || list.some((s) => s.group === "")) order.push("");
    for (const g of extraGroups()) {
      if (g && order.indexOf(g) < 0) order.push(g);
    }
    for (const s of list) {
      if (s.group && order.indexOf(s.group) < 0) order.push(s.group);
    }
    if (order.indexOf(targetGroup) < 0) order.push(targetGroup);
    const byGroup = new Map<string, Session[]>();
    for (const g of order) byGroup.set(g, []);
    for (const s of list) {
      if (s.id === id) continue;
      const bucket = byGroup.get(s.group);
      if (bucket) bucket.push(s);
      else byGroup.set(s.group, [s]);
    }
    const targetMembers = byGroup.get(targetGroup) ?? [];
    const wanted = Number.isFinite(index)
      ? Math.max(0, Math.min(Math.floor(index), targetMembers.length))
      : targetMembers.length;
    targetMembers.splice(wanted, 0, { ...moving, group: targetGroup });
    byGroup.set(targetGroup, targetMembers);
    // Rebuild grouped storage in the original folder order; interleaved arrays
    // are normalised so a later drag can never change which group appears first.
    const next: Session[] = [];
    for (const g of order) next.push(...(byGroup.get(g) ?? []));
    sessions.set(next);
    persist(next);
    if (nextRootOrder) applyRootOrder(nextRootOrder);
  };

  // 复制 opens a fresh tab for the same saved session right after its source.
  const duplicateTab = (id: string) => {
    const list = tabs();
    const idx = list.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const s = resolve(list[idx].sessionId);
    if (!s) return;
    const tab = newTab(s);
    tabs.set([...list.slice(0, idx + 1), tab, ...list.slice(idx + 1)]);
    activeId.set(tab.id);
    selectSession(s.id);
    ai.onTabActivated(tab.id);
    toast.show(`已复制标签页：${s.name}`);
  };

  const closeOtherTabs = (id: string) => {
    const list = tabs();
    if (list.length <= 1 || !list.some((t) => t.id === id)) return;
    closeTabs(list.filter((t) => t.id !== id).map((t) => t.id), id);
  };

  const closeLeftTabs = (id: string) => {
    const list = tabs();
    const idx = list.findIndex((t) => t.id === id);
    if (idx <= 0) return;
    closeTabs(list.slice(0, idx).map((t) => t.id), id);
  };

  const closeRightTabs = (id: string) => {
    const list = tabs();
    const idx = list.findIndex((t) => t.id === id);
    if (idx < 0 || idx >= list.length - 1) return;
    closeTabs(list.slice(idx + 1).map((t) => t.id), id);
  };

  const openNew = () => dialog.set({ mode: "new" });
  const openEdit = (s: Session | null) => {
    if (s) dialog.set({ mode: "edit", sessionId: s.id });
  };

  // 复制连接：保留原连接全部字段，仅换新的 UUID 并在名称后加副本后缀。
  const duplicateSession = (s: Session) => {
    const list = sessions();
    const at = list.findIndex((item) => item.id === s.id);
    if (at < 0) return;
    const copy: Session = { ...s, id: makeSessionId(list), name: `${s.name} 副本` };
    const next = [...list.slice(0, at + 1), copy, ...list.slice(at + 1)];
    sessions.set(next);
    persist(next);
    selectSession(copy.id);
    toast.show(`已复制连接：${copy.name}`);
  };

  // 连接 saves the session and opens (or activates) its tab; 确定 only saves.
  const submitDialog = (spec: SessionSpec, action: "connect" | "save") => {
    const d = dialog();
    if (!d) return;
    const fields = {
      name: spec.name,
      group: spec.group,
      host: spec.host || "127.0.0.1",
      port: spec.port,
      protocol: spec.protocol || "SSH",
      username: spec.username || "root",
      password: spec.password,
      authType: spec.authType || "password",
      keyId: spec.keyId || "",
    };
    if (d.mode === "new") {
      const id = makeSessionId(sessions());
      const session: Session = { id, ...fields };
      const next = [...sessions(), session];
      sessions.set(next);
      persist(next);
      selectSession(id);
      dialog.set(null);
      toast.show(`已保存连接：${session.name}`);
      if (action === "connect") addTab(session);
      return;
    }
    const id = d.sessionId ?? "";
    const old = sessions().find((s) => s.id === id);
    if (!old) {
      dialog.set(null);
      return;
    }
    const updated: Session = { ...old, ...fields };
    const next = sessions().map((s) => (s.id === id ? updated : s));
    sessions.set(next);
    persist(next);
    // Keep open tabs of this saved session in sync with a rename. Connecting
    // after editing connection credentials remounts their terminals so they
    // dial the updated endpoint.
    const connChanged =
      old.host !== updated.host ||
      old.port !== updated.port ||
      old.username !== updated.username ||
      old.password !== updated.password ||
      old.authType !== updated.authType ||
      old.keyId !== updated.keyId;
    if (action === "connect" && connChanged) {
      tabs.set(
        tabs().map((t) =>
          t.sessionId === id
            ? { ...t, title: updated.name, connectKey: t.connectKey + 1, connected: false }
            : t,
        ),
      );
    } else {
      tabs.set(tabs().map((t) => (t.sessionId === id ? { ...t, title: updated.name } : t)));
    }
    selectSession(id);
    dialog.set(null);
    toast.show(`已保存连接：${updated.name}`);
    if (action === "connect") addTab(updated);
  };

  const requestDelete = (s: Session | null) => {
    if (s) confirmDelete.set(s);
  };

  const deleteSession = () => {
    const target = confirmDelete();
    if (!target) return;
    const next = sessions().filter((s) => s.id !== target.id);
    sessions.set(next);
    persist(next);
    // Close the tabs and the SFTP window that belonged to the deleted session.
    const doomed = tabs().filter((t) => t.sessionId === target.id);
    if (doomed.length > 0) {
      const remaining = tabs().filter((t) => t.sessionId !== target.id);
      tabs.set(remaining);
      const activeDeleted = doomed.some((t) => t.id === activeId());
      let nextActive = activeId();
      if (activeDeleted) {
        nextActive = remaining.length > 0 ? remaining[remaining.length - 1].id : "";
        activeId.set(nextActive);
      }
      for (const t of doomed) ai.dropTab(t.id);
      if (activeDeleted && nextActive) ai.onTabActivated(nextActive);
    }
    if (selectedSession() === target.id) {
      selectSession(next.length > 0 ? next[next.length - 1].id : "");
    }
    const prompt = passwordPrompt();
    if (prompt && prompt.sessionId === target.id) passwordPrompt.set(null);
    if (sftpSessionId() === target.id) {
      sftpSessionId.set(null);
      sftpMinimized.set(false);
    }
    confirmDelete.set(null);
    toast.show(`已删除连接：${target.name}`);
  };

  // Groups are derived from session records, so renaming a group rewrites the
  // group field of every member; deleting one clears that field (ungrouped)
  // instead of destroying the sessions.
  const persistExtraGroups = (list: string[]) => {
    const clean = normalizeExtraGroups(list);
    extraGroups.set(clean);
    try {
      void Storage.setItem("foxshell.groups", JSON.stringify(clean)).catch(() => {});
    } catch {
      // Persistence is best-effort when Storage is unavailable.
    }
  };

  // Session → 所属分组 offers these named groups; leaving it unchosen keeps
  // the session ungrouped (empty group). Groups can exist before they contain
  // sessions.
  const availableGroups = (): string[] => namedGroupOrder(sessions(), extraGroups());

  // Effective root sequence (ungrouped session tokens and group tokens mixed).
  const currentRootTokens = (): string[] => effectiveRootOrder(rootOrder(), sessions(), availableGroups());

  // Persist a complete root token order and keep the explicit named-group
  // preference (foxshell.groups) in the same relative order as the g: tokens.
  // Session-derived groups live in the root tokens without being promoted to
  // explicit groups unless a caller asks for it (rename/delete).
  const applyRootOrder = (order: string[], explicitOverride?: string[]) => {
    const clean = normalizeRootOrder(order);
    rootOrder.set(clean);
    try {
      void Storage.setItem(ROOT_ORDER_KEY, JSON.stringify(clean)).catch(() => {});
    } catch {
      // Persistence is best-effort when Storage is unavailable.
    }
    const explicit = normalizeExtraGroups(explicitOverride ?? extraGroups());
    const ordered = clean.map(groupNameFromToken).filter((g) => g !== "" && explicit.indexOf(g) >= 0);
    for (const g of explicit) {
      if (ordered.indexOf(g) < 0) ordered.push(g);
    }
    persistExtraGroups(ordered);
  };

  const createGroup = (name: string) => {
    const clean = name.trim();
    groupDialog.set(null);
    if (clean === "") return;
    if (sessions().some((s) => s.group === clean) || extraGroups().some((g) => g === clean)) {
      toast.show(`分组已存在：${clean}`, "info");
      return;
    }
    persistExtraGroups([...extraGroups(), clean]);
    toast.show(`已新建分组：${clean}`);
  };

  const renameGroup = (oldName: string, next: string) => {
    const clean = next.trim();
    if (clean === "" || clean === oldName) {
      groupDialog.set(null);
      return;
    }
    if (sessions().some((s) => s.group === clean) || extraGroups().some((g) => g === clean)) {
      toast.show(`分组已存在：${clean}`, "info");
      return;
    }
    const tokensBefore = currentRootTokens();
    const updated = sessions().map((s) => (s.group === oldName ? { ...s, group: clean } : s));
    sessions.set(updated);
    persist(updated);
    // Renaming keeps the group's root slot (including between ungrouped rows)
    // and promotes a session-derived group to the explicit list.
    const baseGroups = extraGroups();
    const explicit = baseGroups.map((g) => (g === oldName ? clean : g));
    if (baseGroups.indexOf(oldName) < 0 && explicit.indexOf(clean) < 0) explicit.push(clean);
    applyRootOrder(
      tokensBefore.map((t) => (t === groupToken(oldName) ? groupToken(clean) : t)),
      explicit,
    );
    layout.renameCollapsedGroup(oldName, clean);
    if (selectedGroup() === oldName) selectedGroup.set(clean);
    groupDialog.set(null);
    toast.show(`已重命名分组：${oldName} → ${clean}`);
  };

  const deleteGroup = (name: string) => {
    const members = sessions().filter((s) => s.group === name).length;
    const tokensWithoutGroup = currentRootTokens().filter((t) => t !== groupToken(name));
    const updated = sessions().map((s) => (s.group === name ? { ...s, group: "" } : s));
    sessions.set(updated);
    persist(updated);
    const explicitRemaining = extraGroups().filter((g) => g !== name);
    const allRemaining = namedGroupOrder(updated, explicitRemaining);
    // Members become newly ungrouped root items; the effective order puts them
    // at the front while all other root items keep their positions.
    applyRootOrder(effectiveRootOrder(tokensWithoutGroup, updated, allRemaining), explicitRemaining);
    layout.forgetCollapsedGroup(name);
    if (selectedGroup() === name) selectedGroup.set("");
    confirmDeleteGroup.set(null);
    toast.show(`已删除分组「${name}」，${members} 个连接已移至未分组。`);
  };

  // Key management is split into a list dialog and an add/edit dialog. Saving
  // the editor returns to the list; deleting from the list instantly persists
  // the list and detaches any session that referenced the removed key.
  const deleteKey = (id: string) => {
    const target = keys().find((k) => k.id === id);
    if (!target) return;
    saveKeysAndFixSessions(keys().filter((k) => k.id !== id));
    toast.show(`已删除密钥：${target.name}`);
  };

  const saveKeyEdit = (mode: "add" | "edit", key: SSHKey) => {
    const list = keys();
    const next =
      mode === "edit"
        ? list.map((k) => (k.id === key.id ? key : k))
        : [...list, key];
    saveKeysAndFixSessions(next);
    keyEditor.set(null);
    toast.show(mode === "edit" ? `已更新密钥：${key.name}` : `已添加密钥：${key.name}`);
  };

  // The terminal asks for a password (none stored yet) or for retrying after
  // a failed login: open the password dialog for that tab.
  const requestReconnect = (tabId: string) => {
    const tab = tabs().find((t) => t.id === tabId);
    if (!tab) return;
    passwordPrompt.set({ tabId: tab.id, sessionId: tab.sessionId });
  };

  const submitPassword = (password: string) => {
    const p = passwordPrompt();
    debugTrace = JSON.stringify({ p, tabs: tabs().map((t) => ({ id: t.id, connId: t.connId, ck: t.connectKey, sid: t.sessionId })) });
    if (!p) return;
    const next = sessions().map((s) => (s.id === p.sessionId ? { ...s, password } : s));
    sessions.set(next);
    persist(next);
    if (p.forSftp) {
      sftpSessionId.set(p.sessionId);
      sftpMinimized.set(false);
    } else if (p.tabId !== "") {
      // Reconnect only the tab that asked for the password.
      tabs.set(
        tabs().map((t) =>
          t.id === p.tabId ? { ...t, connectKey: t.connectKey + 1, connected: false } : t,
        ),
      );
      toast.show("DBG " + JSON.stringify({ p, tabs: tabs().map((t) => ({ id: t.id, connId: t.connId, ck: t.connectKey })) }));
    }
    passwordPrompt.set(null);
  };

  // Open the file transfer window for the active tab's session, or for the
  // session selected in the tree when no tab is open. It reuses the shell
  // session's credentials; password sessions without a stored password ask
  // for one first.
  const openSftp = () => {
    // Keep one SFTP session at a time: while it is minimized, 文件 restores
    // that live window instead of discarding its state and reconnecting.
    if (sftpSessionId()) {
      sftpMinimized.set(false);
      return;
    }
    const tab = currentTab();
    const s = tab ? resolve(tab.sessionId) : selected();
    if (!s) {
      // Routine feedback belongs in the top-center toast; the page itself
      // stays untouched (the top notice bar is reserved for storage errors).
      toast.show("没有可用的连接：请先新建或选择一个连接。", "info");
      return;
    }
    const keyReady = s.authType === AUTH_KEY && keys().some((k) => k.id === s.keyId);
    if (!keyReady && !s.password) {
      passwordPrompt.set({ tabId: tab ? tab.id : "", sessionId: s.id, forSftp: true });
      return;
    }
    sftpSessionId.set(s.id);
    sftpMinimized.set(false);
  };

  // A minimized SFTP window becomes a tab in the middle column's tab bar.
  // Tabs are listed right-to-left (newest first at the far right), so future
  // minimized tasks stack leftward from the 文件 / AI actions.
  const minimizedTabs = (): MinimizedTab[] => {
    const id = sftpSessionId();
    if (!id || !sftpMinimized()) return [];
    const s = resolve(id);
    if (!s) return [];
    return [
      {
        id: "sftp",
        label: `${s.name} · 文件传输`,
        icon: "folder",
        onActivate: () => sftpMinimized.set(false),
      },
    ];
  };

  return (
    <View
      testID="app"
      style={{
        flexGrow: 1,
        width: "100%",
        height: "100%",
        flexDirection: "column",
        backgroundColor: C.bgWindow,
        position: "relative",
      }}
    >
      <TitleBar
        onToggleSidebar={() => layout.setSidebarOpen(!layout.sidebarOpen())}
        onOpenAbout={() => openSettings("about")}
        onNewConnection={openNew}
        onImportConfig={importConfig}
        onExportConfig={exportConfig}
        onOpenSettings={() => openSettings()}
        onSync={startQuickSync}
      />
      <Text testID="debug-tabs" style={{ position: "absolute", top: 0, left: 0, opacity: 0, width: 1, height: 1 }}>
        {debugTrace + " | " + JSON.stringify(tabs().map((t) => ({ id: t.id, connId: t.connId, ck: t.connectKey, sid: t.sessionId })))}
      </Text>
      {infoVisible() && notice() ? <NoticeBar text={notice()} onClose={() => infoVisible.set(false)} /> : null}

      <View
        style={{
          flexGrow: 1,
          minHeight: 0,
          flexDirection: "row",
          backgroundColor: C.bgWindow,
        }}
      >
        <If when={layout.sidebarOpen()}>
          {() => (
            <LiveResizeShell
              side="left"
              width={layout.sidebarWidth()}
              min={LAYOUT_LIMITS.sidebarMin}
              max={LAYOUT_LIMITS.sidebarMax}
              gap={4}
              testID="sidebar-resizer"
              accessibilityLabel="调整连接栏宽度"
              gapColor={C.bgWindow}
              hoverColor={C.accentLine}
              activeColor={C.accent}
              onResizeEnd={(e) => {
                layout.setSidebarWidth(e.value);
              }}
            >
              <Sidebar
                sessions={sessions}
                rootOrder={currentRootTokens}
                selected={selectedSession}
                selectedGroup={selectedGroup}
                onSelect={selectSession}
                onSelectGroup={selectGroup}
                onOpenSession={addTab}
                onNewSession={openNew}
                onEditSession={(s) => openEdit(s)}
                onDuplicateSession={duplicateSession}
                onDeleteSession={requestDelete}
                onMoveSession={moveSession}
                onReorderRoot={applyRootOrder}
                onNewGroup={() => groupDialog.set({ mode: "new" })}
                onRenameGroup={(g) => groupDialog.set({ mode: "rename", group: g })}
                onDeleteGroup={(g) => confirmDeleteGroup.set(g)}
                onManageKeys={() => keyManagerOpen.set(true)}
              />
            </LiveResizeShell>
          )}
        </If>
        <View
          style={{
            flexGrow: 1,
            minWidth: 0,
            minHeight: 0,
            flexDirection: "row",
            backgroundColor: C.bgCanvas,
            overflow: "hidden",
          }}
        >
          {/* 终端列与 AI 面板并排；终端标签栏只属于终端列，不再横跨到 AI 面板上方。 */}
          <View
            style={{
              flexGrow: 1,
              minHeight: 0,
              minWidth: 0,
              flexDirection: "column",
              backgroundColor: C.bgCanvas,
              overflow: "hidden",
            }}
          >
            <TabBar
              tabs={tabs}
              activeId={activeId}
              onMove={moveTab}
              onActivate={activateTab}
              onClose={closeTab}
              onDuplicate={duplicateTab}
              onCloseOthers={closeOtherTabs}
              onCloseLeft={closeLeftTabs}
              onCloseRight={closeRightTabs}
              onAdd={openNew}
              onOpenSftp={openSftp}
              minimizedTabs={minimizedTabs}
              aiOpen={() => ai.panelOpen()}
              onToggleAi={() => ai.togglePanel()}
            />
            <TerminalPane
              tabs={tabs}
              activeId={activeId}
              session={currentSession}
              resolveSession={(id) => resolve(id)}
              keys={keys}
              onActivate={activateTab}
              onClose={closeTab}
              onReconnect={requestReconnect}
              onConnectionChange={onConnectionChange}
            />
          </View>
          <If when={ai.panelOpen()}>
            {() => (
              <LiveResizeShell
                side="right"
                width={layout.aiWidth()}
                min={LAYOUT_LIMITS.aiMin}
                max={LAYOUT_LIMITS.aiMax}
                gap={M.gap}
                testID="ai-resizer"
                accessibilityLabel="调整 AI 面板宽度"
                gapColor={C.bgCanvas}
                hoverColor={C.accentLine}
                activeColor={C.accent}
                onResizeEnd={(e) => {
                  layout.setAiWidth(e.value);
                }}
              >
                <AIPanel ai={ai} />
              </LiveResizeShell>
            )}
          </If>
        </View>
      </View>

      <If when={sftpSessionId()}>
        {(sid) => {
          const id = untracked(() => sid());
          const s = untracked(() => resolve(id));
          if (!s) return null;
          // Remount (and reconnect with the new password) when the session's
          // password changes after a failed or empty-password login.
          return (
            <Each of={[`${id}#${s.password}`]} key={(k) => k}>
              {() => (
                <SftpWindow
                  session={() => resolve(id)}
                  keys={keys}
                  minimized={sftpMinimized}
                  onMinimize={() => sftpMinimized.set(true)}
                  onClose={() => {
                    sftpMinimized.set(false);
                    sftpSessionId.set(null);
                  }}
                  onRequestPassword={() =>
                    passwordPrompt.set({ tabId: "", sessionId: id, forSftp: true })
                  }
                />
              )}
            </Each>
          );
        }}
      </If>

      <If when={dialog()}>
        {(d) => {
          const state = untracked(() => d());
          const initial =
            state.mode === "edit" ? untracked(() => resolve(state.sessionId ?? "")) ?? undefined : undefined;
          return (
            <SessionDialog
              mode={state.mode}
              initial={initial}
              keys={keys}
              groups={availableGroups}
              onManageKeys={() => keyManagerOpen.set(true)}
              onClose={() => dialog.set(null)}
              onSubmit={submitDialog}
            />
          );
        }}
      </If>

      <If when={keyManagerOpen() && !keyEditor()}>
        {() => (
          <KeyListDialog
            keys={keys}
            onClose={() => keyManagerOpen.set(false)}
            onAdd={() => keyEditor.set({ mode: "add" })}
            onEdit={(id) => keyEditor.set({ mode: "edit", keyId: id })}
            onDelete={deleteKey}
          />
        )}
      </If>

      <If when={keyEditor()}>
        {(ed) => {
          const state = untracked(() => ed());
          if (!state) return null;
          const initial =
            state.mode === "edit" ? untracked(() => keys().find((k) => k.id === state.keyId)) : undefined;
          return (
            <KeyEditorDialog
              mode={state.mode}
              initial={initial}
              keys={keys}
              onCancel={() => keyEditor.set(null)}
              onSave={(key) => saveKeyEdit(state.mode, key)}
            />
          );
        }}
      </If>

      <If when={groupDialog()}>
        {(gd) => {
          const state = untracked(() => gd());
          if (state.mode === "new") {
            return (
              <GroupDialog
                title="新建分组"
                initial=""
                onCancel={() => groupDialog.set(null)}
                onSubmit={(name) => createGroup(name)}
              />
            );
          }
          return (
            <GroupDialog
              title="重命名分组"
              initial={state.group}
              onCancel={() => groupDialog.set(null)}
              onSubmit={(name) => renameGroup(state.group, name)}
            />
          );
        }}
      </If>

      <If when={confirmDeleteGroup()}>
        {(g) => {
          const name = untracked(() => g());
          if (!name) return null;
          const members = untracked(() => sessions().filter((s) => s.group === name).length);
          return (
            <ConfirmDialog
              title="删除分组"
              message={`确定要删除分组「${name}」吗？组内 ${members} 个连接将变为未分组，连接本身不会被删除。`}
              confirmLabel="删除分组"
              danger
              onConfirm={() => deleteGroup(name)}
              onCancel={() => confirmDeleteGroup.set(null)}
            />
          );
        }}
      </If>

      <If when={passwordPrompt()}>
        {(prompt) => {
          const p = untracked(() => prompt());
          const s = untracked(() => resolve(p.sessionId));
          if (!s) return null;
          return (
            <PasswordDialog
              endpoint={`${s.username}@${s.host}:${s.port}`}
              onSubmit={submitPassword}
              onCancel={() => passwordPrompt.set(null)}
            />
          );
        }}
      </If>

      <If when={confirmDelete()}>
        {(target) => {
          const s = untracked(() => target());
          if (!s) return null;
          return (
            <ConfirmDialog
              title="删除连接"
              message={`确定要删除连接「${s.name}」吗？删除后无法恢复。`}
              confirmLabel="删除"
              danger
              onConfirm={deleteSession}
              onCancel={() => confirmDelete.set(null)}
            />
          );
        }}
      </If>

      <If when={ai.configOpen()}>
        {() => {
          const initial = untracked(() => ai.config());
          return (
            <SettingsDialog
              initial={initial}
              initialTab={settingsStartTab()}
              onClose={ai.closeConfig}
              onSave={ai.saveConfig}
            />
          );
        }}
      </If>

      <If when={syncPromptOpen()}>
        {() => (
          <SyncPasswordDialog
            onSubmit={(password, remember) => {
              void runQuickSync(password, remember);
            }}
            onCancel={() => syncPromptOpen.set(false)}
          />
        )}
      </If>

      <If when={quitPromptOpen()}>
        {() => (
          <ConfirmDialog
            title="关闭 FoxShell"
            message={`已连接 ${quitPromptTabs()} 个选项卡或正在进行工作。\n关闭所有标签并结束程序？`}
            confirmLabel="关闭并退出"
            danger
            onConfirm={() => {
              quitPromptOpen.set(false);
              resolveQuitRequest(true);
            }}
            onCancel={() => {
              quitPromptOpen.set(false);
              resolveQuitRequest(false);
            }}
          />
        )}
      </If>

      <ToastHost />
    </View>
  );
}

mount(App);
