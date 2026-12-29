// The unified settings dialog, laid out like the AI provider settings page:
// left navigation (search + flat entries), right page with a 20px title
// and card sections, and a footer with cancel/save. It hosts Appearance,
// AI providers, Sync and Security pages.
import { signal, Scroll, Text, View } from "nsgo";
import { Input } from "nsgo/base";
import { Checkbox, Select } from "nsgo/ui";
import { aiDefaultBlacklist, aiProbeModels, aiTestConnection } from "xshell";
import { C, EASE, FIELD_H, FS, FONT_MONO, FONT_UI, motion, R, shadowSm, shadowXs } from "../theme";
import { Icon, type IconName } from "../icons";
import { Badge, DialogField, Dot, FieldBox, FormField, IconTile, INPUT_TEXT, PageHeader, PasswordField, Switch, UiButton, UiIconButton } from "../ui";
import { DialogHeader, ModalFooter, ModalShell } from "../components/Dialog";
import { AppearancePage } from "./AppearancePage";
import {
  createTerminalAppearanceController,
  TerminalAppearanceOverlay,
  TerminalAppearancePage,
} from "./TerminalAppearancePage";
import { createTerminalAppearanceDraft } from "../terminal/appearance";
import { SyncPage } from "./SyncPage";
import { AboutPage } from "./AboutPage";
import { uiKey } from "../data";
import {
  emptyProvider,
  errText,
  AI_EXECUTION_MODES,
  normalizeExecutionMode,
  nextProviderId,
  normalizeBlacklistEntries,
  providerLabel,
  type AIConfigData,
  type AIExecutionMode,
  type AIModelData,
  type AIProviderData,
} from "../ai/model";

function NavItem(props: { testID: string; label: string; icon: IconName; active: () => boolean; onPress: () => void }) {
  const hover = signal(false);
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        height: 32,
        marginLeft: 10,
        marginRight: 10,
        marginBottom: 2,
        paddingLeft: 10,
        paddingRight: 8,
        borderRadius: R.md,
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: props.active() ? C.bgSelected : hover() ? C.bgHover : "transparent",
        borderWidth: 0,
        cursor: "pointer",
        transitionProperty: "background-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      <View style={{ width: 18, height: 18, marginRight: 10 }}>
        <Icon name={props.icon} size={16} color={props.active() ? C.text : hover() ? C.textSecondary : C.textMuted} />
      </View>
      <Text
        style={{
          fontFamily: FONT_UI,
          fontSize: 14,
          lineHeight: 20,
          fontWeight: props.active() ? 500 : 400,
          color: props.active() ? C.text : hover() ? C.textSecondary : C.textMuted,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function ProviderCard(props: {
  testID: string;
  nameTestID: string;
  name: () => string;
  baseURL: () => string;
  modelCount: () => number;
  active: () => boolean;
  selected: () => boolean;
  onPress: () => void;
}) {
  const hover = signal(false);
  return (
    <View
      testID={props.testID}
      onPress={props.onPress}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 10,
        paddingBottom: 10,
        flexDirection: "column",
        gap: 1,
        borderRadius: R.lg,
        borderWidth: 1,
        borderColor: props.selected() ? C.borderStrong : hover() ? C.border : C.border,
        backgroundColor: props.selected() ? C.bgSelected : hover() ? C.bgCardHover : C.bgCard,
        boxShadow: shadowXs(),
        cursor: "pointer",
        transitionProperty: "background-color, border-color, box-shadow",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
        flexShrink: 0,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {props.active() ? <Dot color={C.ok} size={6} /> : null}
        <Text
          testID={props.nameTestID}
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            flexGrow: 1,
            minWidth: 0,
            fontFamily: FONT_UI,
            fontSize: 13,
            lineHeight: 18,
            fontWeight: 500,
            color: C.text,
          }}
        >
          {props.name()}
        </Text>
      </View>
      <Text
        style={{
          numberOfLines: 1,
          textOverflow: "ellipsis",
          fontFamily: FONT_MONO,
          fontSize: 11,
          lineHeight: 16,
          letterSpacing: -0.1,
          color: C.textMuted,
        }}
      >
        {props.baseURL() || "未设置 API 地址"}
      </Text>
      <Text style={{ marginTop: 2, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textFaint }}>
        {props.modelCount() + " 个模型"}
      </Text>
    </View>
  );
}

/** Right-hand settings surface: flat shadcn settings page beside the nav rail,
 * separated by a hairline instead of a nested rounded card. */
function SettingsPage(props: { testID?: string; children?: any }) {
  return (
    <View
      style={{
        flexGrow: 1,
        minHeight: 0,
        backgroundColor: C.bgCanvas,
        overflow: "hidden",
        flexDirection: "column",
      }}
    >
      <Scroll testID={props.testID} style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent" }}>
          {/* The dialog close button lives in its own top-right strip. Keeping
              page headings and action rows below that strip avoids sharing a
              row with it at every window size. */}
          <View style={{ paddingLeft: 32, paddingRight: 32, paddingTop: 52, paddingBottom: 32, flexDirection: "column", width: "100%" }}>
          {props.children}
        </View>
      </Scroll>
    </View>
  );
}

export function SettingsDialog(props: {
  initial: AIConfigData;
  initialTab?: "providers" | "exec" | "appearance" | "terminal" | "sync" | "about";
  onClose: () => void;
  onSave: (cfg: AIConfigData) => void;
}) {
  const startProviders: AIProviderData[] =
    props.initial.providers.length > 0
      ? props.initial.providers.map((p) => ({ ...p, models: p.models.map((m) => ({ ...m })) }))
      : [emptyProvider(nextProviderId())];
  const tab = signal<"providers" | "exec" | "appearance" | "terminal" | "sync" | "about">(props.initialTab ?? "appearance");
  // The terminal appearance editor/viewer are rendered as siblings of the
  // settings shell so they centre on the window and never scroll with the page.
  // The page edits a local draft: selecting a preset only updates its preview
  // until 保存 commits the draft to the live terminal palette and Storage.
  const terminalAppearanceDraft = createTerminalAppearanceDraft();
  const terminalAppearanceUi = createTerminalAppearanceController(terminalAppearanceDraft);
  let terminalFontSave: (() => boolean) | null = null;
  // Save handler registered by the currently mounted sync page, so the
  // dialog's single footer 「保存」 commits sync settings too.
  let syncSave: (() => boolean) | null = null;
  const navQuery = signal("");
  const providers = signal<AIProviderData[]>(startProviders);
  const activeId = signal(startProviders[0].id);
  const maxStepsInput = signal(String(props.initial.maxSteps > 0 ? props.initial.maxSteps : 20));
  const commandTimeoutInput = signal(String(props.initial.commandTimeoutSeconds > 0 ? props.initial.commandTimeoutSeconds : 60));
  const blacklist = signal<string[]>(normalizeBlacklistEntries(props.initial.blacklist));
  const executionMode = signal<AIExecutionMode>(normalizeExecutionMode(props.initial.executionMode));
  const executionModeOption = () => AI_EXECUTION_MODES.find((m) => m.value === executionMode()) ?? AI_EXECUTION_MODES[1];
  const blacklistInput = signal("");
  const execError = signal("");
  const manualInput = signal("");
  const probeStatus = signal("");
  const probeError = signal(false);
  const testStatus = signal("");
  const testError = signal(false);
  const probing = signal(false);
  const testing = signal(false);
  // The search field on the provider page filters already-added models. A
  // probe opens its own selection window with a separate search and checkbox
  // selection; nothing is added until that window is confirmed.
  const modelQuery = signal("");
  const probeOpen = signal(false);
  const probeModels = signal<AIModelData[]>([]);
  const probeQuery = signal("");
  const probeSelected = signal<Record<string, boolean>>({});
  const tokenVisible = signal(false);
  let probeSeq = 0;

  const current = (): AIProviderData => {
    const list = providers();
    return list.find((p) => p.id === activeId()) ?? list[0] ?? emptyProvider("");
  };

  const updateProvider = (id: string, fn: (p: AIProviderData) => AIProviderData) => {
    providers.set(providers().map((p) => (p.id === id ? fn(p) : p)));
  };

  const updateCurrent = (fn: (p: AIProviderData) => AIProviderData) => {
    const cur = current();
    if (!cur.id) return;
    updateProvider(cur.id, fn);
  };

  const resetStatus = () => {
    probeSeq += 1;
    probeStatus.set("");
    probeError.set(false);
    testStatus.set("");
    testError.set(false);
    probing.set(false);
    testing.set(false);
    manualInput.set("");
    modelQuery.set("");
    probeOpen.set(false);
    probeModels.set([]);
    probeQuery.set("");
    probeSelected.set({});
  };

  const selectProvider = (id: string) => {
    if (id === activeId()) return;
    activeId.set(id);
    resetStatus();
  };

  const addProvider = () => {
    const list = providers();
    const p = emptyProvider(nextProviderId());
    providers.set([...list, p]);
    activeId.set(p.id);
    resetStatus();
  };

  const deleteCurrent = () => {
    const id = activeId();
    const list = providers();
    if (list.length <= 1 || !list.some((p) => p.id === id)) return;
    const idx = list.findIndex((p) => p.id === id);
    const next = list.filter((p) => p.id !== id);
    providers.set(next);
    activeId.set((next[Math.min(Math.max(idx, 0), next.length - 1)] ?? next[0]).id);
    resetStatus();
  };

  const probe = async () => {
    const cur = current();
    const id = cur.id;
    if (!id) return;
    const url = cur.baseURL.trim();
    if (!url) {
      probeError.set(true);
      probeStatus.set("请先填写 API Base URL。");
      return;
    }
    const seq = ++probeSeq;
    probing.set(true);
    probeError.set(false);
    probeStatus.set("正在探测模型…");
    probeOpen.set(false);
    probeModels.set([]);
    probeQuery.set("");
    probeSelected.set({});
    try {
      const found = await aiProbeModels(url, cur.apiToken.trim());
      const list = Array.isArray(found) ? found : [];
      const cands: AIModelData[] = [];
      const seen: Record<string, boolean> = {};
      for (const item of list) {
        const r = (item ?? {}) as Record<string, unknown>;
        const mid = String(r.id ?? "").trim();
        if (!mid || seen[mid]) continue;
        seen[mid] = true;
        cands.push({ id: mid, name: String(r.name ?? "").trim() || mid, manual: false });
      }
      cands.sort((a, b) => a.id.toLowerCase().localeCompare(b.id.toLowerCase()));
      if (seq !== probeSeq || activeId() !== id) return;
      probeModels.set(cands);
      if (cands.length > 0) {
        probeStatus.set(`探测成功，获取到 ${cands.length} 个模型。`);
        probeOpen.set(true);
      } else {
        probeStatus.set("探测完成，但供应商未返回模型，请手动添加模型。");
      }
    } catch (e) {
      if (seq !== probeSeq || activeId() !== id) return;
      probeError.set(true);
      probeStatus.set(`探测失败：${errText(e)}。可手动添加模型作为备用。`);
    } finally {
      if (seq === probeSeq) probing.set(false);
    }
  };

  const probeModelAdded = (id: string): boolean => current().models.some((m) => m.id === id);

  const setProbeChecked = (ids: string[], checked: boolean) => {
    const next = { ...probeSelected() };
    for (const id of ids) {
      if (probeModelAdded(id)) continue;
      // Object key order is the order the user ticked the models, which is the
      // order they are appended to the provider.
      if (checked) next[id] = true;
      else delete next[id];
    }
    probeSelected.set(next);
  };

  const closeProbeWindow = () => {
    probeOpen.set(false);
    probeQuery.set("");
    probeSelected.set({});
  };

  const cancelProbe = () => {
    closeProbeWindow();
    probeModels.set([]);
    probeStatus.set("");
    probeError.set(false);
  };

  const confirmProbeSelection = () => {
    const cur = current();
    if (!cur.id) return;
    const already = new Set(cur.models.map((m) => m.id));
    const byId = new Map(probeModels().map((m) => [m.id, m]));
    const chosen: AIModelData[] = [];
    for (const id of Object.keys(probeSelected())) {
      const m = byId.get(id);
      if (m && probeSelected()[id] && !already.has(m.id)) chosen.push(m);
    }
    if (chosen.length === 0) return;
    updateProvider(cur.id, (p) => {
      const present = new Set(p.models.map((m) => m.id));
      const extra = chosen
        .filter((m) => !present.has(m.id))
        .map((m) => ({ id: m.id, name: m.name, manual: false }));
      return extra.length > 0 ? { ...p, models: [...p.models, ...extra] } : p;
    });
    closeProbeWindow();
    probeModels.set([]);
    probeError.set(false);
    probeStatus.set(`已添加 ${chosen.length} 个模型。`);
  };

  const addManualModel = () => {
    const cur = current();
    const id = manualInput().trim();
    if (!cur.id || !id) return;
    updateProvider(cur.id, (p) => {
      if (p.models.some((m) => m.id === id)) return p;
      return { ...p, models: [...p.models, { id, name: id, manual: true }] };
    });
    manualInput.set("");
  };

  const removeModel = (id: string) => {
    updateCurrent((p) => ({ ...p, models: p.models.filter((m) => m.id !== id) }));
  };

  const testConnection = async () => {
    const cur = current();
    const id = cur.id;
    if (!id) return;
    const url = cur.baseURL.trim();
    if (!url) {
      testError.set(true);
      testStatus.set("请先填写 API Base URL。");
      return;
    }
    testing.set(true);
    testError.set(false);
    testStatus.set("正在测试连接…");
    try {
      const msg = await aiTestConnection(url, cur.apiToken.trim());
      if (activeId() !== id) return;
      testError.set(false);
      testStatus.set(msg);
    } catch (e) {
      if (activeId() !== id) return;
      testError.set(true);
      testStatus.set(`连接失败：${errText(e)}`);
    } finally {
      testing.set(false);
    }
  };

  const addBlacklistEntry = () => {
    const entry = blacklistInput().trim().toLowerCase();
    if (!entry) return;
    if (!blacklist().some((x) => x === entry)) {
      blacklist.set([...blacklist(), entry].sort());
    }
    blacklistInput.set("");
  };

  const removeBlacklistEntry = (entry: string) => {
    blacklist.set(blacklist().filter((x) => x !== entry));
  };

  const resetBlacklist = () => {
    try {
      blacklist.set(normalizeBlacklistEntries(aiDefaultBlacklist()));
    } catch (e) {
      execError.set(`读取默认黑名单失败：${errText(e)}`);
    }
  };

  const save = () => {
    if (tab() === "sync") {
      if (syncSave && !syncSave()) return;
      return;
    }
    if (tab() === "about") return;
    if (tab() === "appearance") {
      if (terminalFontSave && !terminalFontSave()) return;
      return;
    }
    if (tab() === "terminal") {
      terminalAppearanceDraft.commit();
      return;
    }
    const stepsText = maxStepsInput().trim();
    const steps = Number(stepsText);
    if (!/^\d+$/.test(stepsText) || !Number.isFinite(steps) || steps < 1 || steps > 1000) {
      tab.set("exec");
      execError.set("最大自动执行步数必须是 1 到 1000 之间的整数。");
      return;
    }
    const timeoutText = commandTimeoutInput().trim();
    const timeout = Number(timeoutText);
    if (!/^\d+$/.test(timeoutText) || !Number.isFinite(timeout) || timeout < 1 || timeout > 3600) {
      tab.set("exec");
      execError.set("命令执行超时必须是 1 到 3600 之间的整数。");
      return;
    }
    execError.set("");
    props.onSave({
      providers: providers().map((p) => ({
        ...p,
        name: p.name.trim(),
        baseURL: p.baseURL.trim(),
        apiToken: p.apiToken.trim(),
        models: p.models.map((m) => ({ ...m })),
      })),
      chatProvider: props.initial.chatProvider,
      chatModel: props.initial.chatModel,
      maxSteps: Math.round(steps),
      commandTimeoutSeconds: Math.round(timeout),
      blacklist: normalizeBlacklistEntries(blacklist()),
      executionMode: executionMode(),
    });
  };

  const queryMatches = (text: string) => {
    const q = modelQuery().trim().toLowerCase();
    return q === "" || text.toLowerCase().indexOf(q) >= 0;
  };
  const visibleModels = () => current().models.filter((m) => queryMatches(m.name) || queryMatches(m.id));
  const adjustSteps = (delta: number) => {
    const cur = Number(maxStepsInput());
    const base = maxStepsInput().trim() !== "" && Number.isFinite(cur) ? cur : 20;
    const next = Math.max(1, Math.min(1000, Math.round(base) + delta));
    maxStepsInput.set(String(next));
    execError.set("");
  };
  const currentIsChatProvider = () => {
    const id = current().id;
    if (!id) return false;
    const initial = props.initial.chatProvider;
    if (initial) return initial === id;
    const firstWithModels = providers().find((p) => p.models.length > 0);
    return !!firstWithModels && firstWithModels.id === id;
  };
  const navVisible = (label: string) => {
    const q = navQuery().trim().toLowerCase();
    return q === "" || label.toLowerCase().indexOf(q) >= 0;
  };

  return (
    <>
    <ModalShell
      testID="ai-config-dialog"
      width={940}
      height={720}
      zIndex={320}
      onEscape={props.onClose}
      onSubmit={save}
      autoFocusRoot
    >
          {/* body: settings nav + page */}
          <View style={{ flexGrow: 1, minHeight: 0, flexDirection: "row" }}>
            <View
              style={{
                width: 216,
                flexShrink: 0,
                backgroundColor: C.bgNav,
                borderRightWidth: 1,
                borderRightColor: C.border,
                paddingTop: 8,
                paddingBottom: 14,
                flexDirection: "column",
              }}
            >
              <View
                style={{
                  height: 56,
                  marginLeft: 16,
                  marginRight: 10,
                  marginBottom: 4,
                  flexDirection: "row",
                  alignItems: "center",
                  borderBottomWidth: 1,
                  borderBottomColor: C.borderSoft,
                }}
              >
                <Text style={{ fontFamily: FONT_UI, fontSize: 16, fontWeight: 600, lineHeight: 22, letterSpacing: -0.15, color: C.text }}>
                  设置
                </Text>
                <View
                  testID="ai-config-back"
                  accessibilityLabel="返回对话"
                  onPress={props.onClose}
                  style={{
                    marginLeft: "auto",
                    height: 28,
                    paddingLeft: 7,
                    paddingRight: 10,
                    borderRadius: R.control,
                    backgroundColor: C.secondaryBg,
                    borderWidth: 1,
                    borderColor: C.border,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 3,
                  }}
                >
                  <View style={{ width: 13, height: 13, alignItems: "center", justifyContent: "center", transform: [{ rotate: "180deg" }] }}>
                    <Icon name="chevron-right" size={12} color={C.textMuted} />
                  </View>
                  <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, fontWeight: 500, color: C.textSecondary }}>返回</Text>
                </View>
              </View>
              <FieldBox height={FIELD_H} grow={false} style={{ marginLeft: 12, marginRight: 12, marginBottom: 12 }}>
                <View style={{ width: 13, height: 13, marginRight: 7 }}>
                  <Icon name="search" size={13} color={C.textFaint} />
                </View>
                <Input
                  testID="ai-nav-search"
                  value={navQuery()}
                  placeholder="搜索设置"
                  onChange={(e) => navQuery.set(e.value)}
                  style={{ ...INPUT_TEXT(), height: 22, fontSize: FS.md }}
                />
              </FieldBox>
              {/* Flat navigation: every settings page is a top-level entry, with
                  no group headings, so search simply filters the item labels. */}
              <View style={{ flexDirection: "column", paddingTop: 2 }}>
              {navVisible("通用") ? (
                <NavItem
                  testID="ai-tab-appearance"
                  label="通用"
                  icon="sliders-horizontal"
                  active={() => tab() === "appearance"}
                  onPress={() => tab.set("appearance")}
                />
              ) : null}
              {navVisible("终端") ? (
                <NavItem
                  testID="ai-tab-terminal-appearance"
                  label="终端"
                  icon="square-terminal"
                  active={() => tab() === "terminal"}
                  onPress={() => tab.set("terminal")}
                />
              ) : null}
              {navVisible("模型") ? (
                <NavItem
                  testID="ai-tab-providers"
                  label="模型"
                  icon="sparkles"
                  active={() => tab() === "providers"}
                  onPress={() => tab.set("providers")}
                />
              ) : null}
              {navVisible("同步") ? (
                <NavItem
                  testID="ai-tab-sync"
                  label="同步"
                  icon="refresh-cw"
                  active={() => tab() === "sync"}
                  onPress={() => tab.set("sync")}
                />
              ) : null}
              {navVisible("安全设置") ? (
                <NavItem
                  testID="ai-tab-exec"
                  label="安全设置"
                  icon="shield-check"
                  active={() => tab() === "exec"}
                  onPress={() => tab.set("exec")}
                />
              ) : null}
              {navVisible("关于") ? (
                <NavItem
                  testID="ai-tab-about"
                  label="关于"
                  icon="info"
                  active={() => tab() === "about"}
                  onPress={() => tab.set("about")}
                />
              ) : null}
              </View>
              <View style={{ flexGrow: 1 }} />
              <Text
                style={{
                  paddingLeft: 14,
                  paddingRight: 14,
                  paddingBottom: 2,
                  fontFamily: FONT_UI,
                  fontSize: 11,
                  lineHeight: 17,
                  color: C.textFaint,
                }}
              >
                配置保存在本地文件中{"\n"}应用重启后仍然有效
              </Text>
            </View>

            <View style={{ flexGrow: 1, minWidth: 0, minHeight: 0, backgroundColor: C.bgCanvas, flexDirection: "column", position: "relative" }}>
                    <View style={{ position: "absolute", top: 12, right: 14, zIndex: 6 }}>
                      <UiIconButton
                        testID="ai-config-close"
                        label="关闭设置"
                        icon="x"
                        size={28}
                        iconSize={15}
                        radius={R.control}
                        onPress={props.onClose}
                      />
                    </View>
              {tab() === "appearance" ? (
                <SettingsPage>
                  <AppearancePage
                    registerSave={(fn) => {
                      terminalFontSave = fn;
                    }}
                  />
                </SettingsPage>
              ) : tab() === "terminal" ? (
                <SettingsPage testID="terminal-appearance-scroll">
                  <TerminalAppearancePage controller={terminalAppearanceUi} draft={terminalAppearanceDraft} />
                </SettingsPage>
              ) : tab() === "about" ? (
                <SettingsPage>
                  <AboutPage />
                </SettingsPage>
              ) : tab() === "sync" ? (
                <SettingsPage testID="sync-page-scroll">
                  <SyncPage
                    registerSave={(fn) => {
                      syncSave = fn;
                    }}
                  />
                </SettingsPage>
              ) : tab() === "providers" ? (
                <SettingsPage>
                    <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                      <PageHeader
                        title="AI 服务商"
                        subtitle="配置 OpenAI 兼容的服务接口，AI 助手将使用当前选中的供应商与模型。"
                        style={{ maxWidth: 440 }}
                      />
                      <UiButton
                        testID="ai-provider-add"
                        label="新增供应商"
                        size="md"
                        variant="primary"
                        icon="plus"
                        onPress={addProvider}
                      />
                    </View>

                    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 14 }}>
                      {/* provider list */}
                      <View testID="ai-provider-list" style={{ width: 180, flexShrink: 0, flexDirection: "column", gap: 4 }}>
                        <Each of={providers()} key={(p) => p.id}>
                          {(item) => {
                            const p = () => item();
                            return (
                              <ProviderCard
                                testID={`ai-provider-item-${uiKey(p().name, "new")}`}
                                nameTestID={`ai-provider-label-${p().id}`}
                                name={() => providerLabel(p())}
                                baseURL={() => p().baseURL}
                                modelCount={() => p().models.length}
                                active={() => props.initial.chatProvider === p().id}
                                selected={() => p().id === activeId()}
                                onPress={() => selectProvider(p().id)}
                              />
                            );
                          }}
                        </Each>
                      </View>

                      {/* provider form */}
                      <View
                        style={{
                          flexGrow: 1,
                          flexShrink: 1,
                          flexBasis: 0,
                          minWidth: 0,
                          paddingLeft: 16,
                          paddingRight: 16,
                          paddingTop: 12,
                          paddingBottom: 14,
                          flexDirection: "column",
                          backgroundColor: C.bgCard,
                          borderWidth: 1,
                          borderColor: C.border,
                          borderRadius: R.xl,
                          boxShadow: shadowSm(),
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                          <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 600, lineHeight: 18, color: C.text }}>
                            {providerLabel(current())}
                          </Text>
                          {currentIsChatProvider() ? <Badge label="当前使用" tone="accent" /> : null}
                        </View>

                        <DialogField label="供应商名称" style={{ marginBottom: 12 }}>
                            <Input
                              testID="ai-provider"
                              value={current().name}
                              placeholder="例如：DeepSeek"
                              onChange={(e) => updateCurrent((p) => ({ ...p, name: e.value }))}
                              onSubmit={() => save()}
                              style={INPUT_TEXT()}
                            />
                        </DialogField>
                        <DialogField label="API 地址" hint="需为 OpenAI 兼容接口，通常以 /v1 结尾。" style={{ marginBottom: 12 }}>
                            <Input
                              testID="ai-base-url"
                              value={current().baseURL}
                              placeholder="https://api.example.com/v1"
                              onChange={(e) => updateCurrent((p) => ({ ...p, baseURL: e.value }))}
                              onSubmit={() => save()}
                              style={{ ...INPUT_TEXT(), fontFamily: FONT_MONO, fontSize: 12, letterSpacing: -0.1 }}
                            />
                        </DialogField>
                        <FormField label="API Token" style={{ marginBottom: 12 }}>
                          <PasswordField
                            inputTestID="ai-token"
                            toggleTestID="ai-token-eye"
                            label="API Token"
                            value={current().apiToken}
                            placeholder="sk-..."
                            visible={tokenVisible}
                            onToggle={() => tokenVisible.set(!tokenVisible())}
                            onChange={(v) => updateCurrent((p) => ({ ...p, apiToken: v }))}
                            onSubmit={() => save()}
                            style={{}}
                          />
                        </FormField>

                        {/* models block */}
                        <View style={{ marginTop: 2, paddingTop: 12, borderTopWidth: 1, borderTopColor: C.borderSoft, flexDirection: "column" }}>
                          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                            <View style={{ flexDirection: "row", alignItems: "center" }}>
                              <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
                                可用模型
                              </Text>
                              <Text
                                testID="ai-model-count"
                                style={{ marginLeft: 6, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textFaint }}
                              >
                                {current().models.length + " 个"}
                              </Text>
                            </View>
                            {probeStatus() !== "" ? (
                              <Text
                                testID="ai-probe-status"
                                style={{
                                  numberOfLines: 1,
                                  textOverflow: "ellipsis",
                                  flexShrink: 1,
                                  marginLeft: 10,
                                  fontFamily: FONT_UI,
                                  fontSize: 11,
                                  lineHeight: 16,
                                  color: probeError() ? C.danger : C.ok,
                                }}
                              >
                                {probeStatus()}
                              </Text>
                            ) : (
                              <Text testID="ai-probe-status" style={{ height: 0, fontFamily: FONT_UI, fontSize: 1, lineHeight: 1, color: "transparent" }}>
                                {""}
                              </Text>
                            )}
                            {testStatus() !== "" ? (
                              <Text
                                testID="ai-test-status"
                                style={{
                                  numberOfLines: 1,
                                  textOverflow: "ellipsis",
                                  flexShrink: 1,
                                  marginLeft: 10,
                                  fontFamily: FONT_UI,
                                  fontSize: 11,
                                  lineHeight: 16,
                                  color: testError() ? C.danger : C.ok,
                                }}
                              >
                                {testStatus()}
                              </Text>
                            ) : (
                              <Text testID="ai-test-status" style={{ height: 0, fontFamily: FONT_UI, fontSize: 1, lineHeight: 1, color: "transparent" }}>
                                {""}
                              </Text>
                            )}
                          </View>

                          <FieldBox height={FIELD_H} style={{ marginBottom: 8 }}>
                            <View style={{ width: 13, height: 13, marginRight: 6 }}>
                              <Icon name="search" size={13} />
                            </View>
                            <Input
                              testID="ai-model-search"
                              value={modelQuery()}
                              placeholder="搜索模型…"
                              onChange={(e) => modelQuery.set(e.value)}
                              style={{ ...INPUT_TEXT(), height: 20, fontSize: 12 }}
                            />
                          </FieldBox>

                          <Scroll
                            testID="ai-model-list"
                            style={{ maxHeight: 5 * 31, marginBottom: 8, backgroundColor: "transparent" }}
                          >
                            {visibleModels().length === 0 ? (
                              <Text style={{ paddingLeft: 2, paddingTop: 4, paddingBottom: 4, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                                {current().models.length > 0 ? "没有匹配的模型。" : "还没有模型，可在下方手动添加，或点击“自动探测模型”。"}
                              </Text>
                            ) : null}
                            <Each of={visibleModels()} key={(m) => m.id}>
                              {(model) => (
                                <View
                                  testID={`ai-model-${model().id}`}
                                  style={{
                                    height: 30,
                                    marginBottom: 1,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    paddingLeft: 8,
                                    paddingRight: 10,
                                    borderRadius: R.md,
                                    gap: 6,
                                  }}
                                >
                                  <Text
                                    style={{
                                      numberOfLines: 1,
                                      textOverflow: "ellipsis",
                                      flexGrow: 1,
                                      minWidth: 0,
                                      fontFamily: FONT_MONO,
                                      fontSize: 12,
                                      lineHeight: 16,
                                      letterSpacing: -0.1,
                                      color: C.text,
                                    }}
                                  >
                                    {model().name}
                                  </Text>
                                  {model().manual ? (
                                    <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textFaint }}>手动</Text>
                                  ) : null}
                                  <UiIconButton
                                    testID={`ai-model-remove-${model().id}`}
                                    label="移除模型"
                                    icon="x"
                                    size={22}
                                    iconSize={12}
                                    radius={R.sm}
                                    onPress={() => removeModel(model().id)}
                                  />
                                </View>
                              )}
                            </Each>
                          </Scroll>

                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <FieldBox style={{ flexGrow: 1 }} height={FIELD_H}>
                              <Input
                                testID="ai-model-input"
                                value={manualInput()}
                                placeholder="手动输入模型名称，例如 deepseek-v4"
                                onChange={(e) => manualInput.set(e.value)}
                                onSubmit={() => addManualModel()}
                                style={{ ...INPUT_TEXT(), fontSize: 12 }}
                              />
                            </FieldBox>
                            <UiButton testID="ai-model-add" label="添加" size="sm" variant="secondary" onPress={addManualModel} />
                          </View>
                        </View>

                        {/* provider actions */}
                        <View
                          style={{
                            marginTop: 12,
                            paddingTop: 12,
                            borderTopWidth: 1,
                            borderTopColor: C.borderSoft,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 7,
                            flexWrap: "wrap",
                          }}
                        >
                          <UiButton
                            testID="ai-test"
                            label={testing() ? "测试中…" : "测试连接"}
                            size="sm"
                            variant="secondary"
                            disabled={testing()}
                            onPress={() => void testConnection()}
                          />
                          <UiButton
                            testID="ai-probe"
                            label={probing() ? "探测中…" : "自动探测模型"}
                            size="sm"
                            variant="secondary"
                            disabled={probing()}
                            onPress={() => void probe()}
                          />
                          <View style={{ flexGrow: 1, minWidth: 8 }} />
                          <UiButton
                            testID="ai-provider-delete"
                            label="删除当前"
                            size="sm"
                            variant="ghost"
                            icon="trash"
                            disabled={providers().length <= 1}
                            onPress={deleteCurrent}
                          />
                        </View>
                      </View>
                    </View>
                </SettingsPage>
              ) : (
                <SettingsPage testID="ai-exec-page">
                    <PageHeader
                      title="安全设置"
                      subtitle="控制 AI 命令执行的自动化程度与风险拦截规则。这些设置在本地配置文件中保存。"
                      style={{ maxWidth: 570 }}
                    />

                    {/* max steps */}
                    <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 16, paddingBottom: 16, marginBottom: 12, backgroundColor: C.bgCard, borderWidth: 1, borderColor: C.border, borderRadius: R.xl, boxShadow: shadowSm(), flexDirection: "column" }}>
                      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 18 }}>
                        <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column" }}>
                          <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 600, lineHeight: 18, color: C.text }}>
                            最大自动执行步数
                          </Text>
                          <Text style={{ marginTop: 2, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted, maxWidth: 380 }}>
                             单次提问中可与 AI 交互的最大次数，默认 20 步。达到上限后停止继续调用命令。
                          </Text>
                        </View>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            flexShrink: 0,
                            borderWidth: 1,
                            borderColor: C.border,
                            borderRadius: R.lg,
                            backgroundColor: C.bgInput,
                            overflow: "hidden",
                          }}
                        >
                          <UiIconButton
                            testID="ai-steps-dec"
                            label="减少步数"
                            icon="minus"
                            iconSize={13}
                            size={30}
                            radius={R.sm}
                            onPress={() => adjustSteps(-1)}
                          />
                          <View style={{ width: 44, height: 32, borderLeftWidth: 1, borderRightWidth: 1, borderLeftColor: C.border, borderRightColor: C.border, alignItems: "center", justifyContent: "center" }}>
                            <Input
                              testID="ai-max-steps"
                              value={maxStepsInput()}
                              onChange={(e) => {
                                maxStepsInput.set(e.value);
                                execError.set("");
                              }}
                              onSubmit={() => save()}
                              style={{
                                width: 44,
                                height: 30,
                                paddingLeft: 0,
                                paddingRight: 0,
                                textAlign: "center",
                                fontFamily: FONT_MONO,
                                fontSize: 12,
                                lineHeight: 18,
                                color: C.text,
                                backgroundColor: "transparent",
                                borderWidth: 0,
                                outlineWidth: 0,
                              }}
                            />
                          </View>
                          <UiIconButton
                            testID="ai-steps-inc"
                            label="增加步数"
                            icon="plus"
                            iconSize={13}
                            size={30}
                            radius={R.sm}
                            onPress={() => adjustSteps(1)}
                          />
                        </View>
                      </View>
                      {execError() ? (
                        <Text testID="ai-exec-error" style={{ marginTop: 7, fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.danger }}>
                          {execError()}
                        </Text>
                      ) : null}
                    </View>

                    {/* command timeout */}
                    <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 16, paddingBottom: 16, marginBottom: 12, backgroundColor: C.bgCard, borderWidth: 1, borderColor: C.border, borderRadius: R.xl, boxShadow: shadowSm(), flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 18 }}>
                      <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column" }}>
                        <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 600, lineHeight: 18, color: C.text }}>
                          命令执行超时
                        </Text>
                        <Text style={{ marginTop: 2, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted, maxWidth: 380 }}>
                          AI 单条命令的最长执行时间，默认 60 秒。超时后会自动停止当前命令。
                        </Text>
                      </View>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          flexShrink: 0,
                          borderWidth: 1,
                          borderColor: C.border,
                          borderRadius: R.lg,
                          backgroundColor: C.bgInput,
                          overflow: "hidden",
                        }}
                      >
                        <Input
                          testID="ai-command-timeout"
                          value={commandTimeoutInput()}
                          onChange={(e) => {
                            commandTimeoutInput.set(e.value);
                            execError.set("");
                          }}
                          onSubmit={() => save()}
                          style={{
                            width: 64,
                            height: 30,
                            paddingLeft: 0,
                            paddingRight: 0,
                            textAlign: "center",
                            fontFamily: FONT_MONO,
                            fontSize: 12,
                            lineHeight: 18,
                            color: C.text,
                            backgroundColor: "transparent",
                            borderWidth: 0,
                            outlineWidth: 0,
                          }}
                        />
                        <Text style={{ paddingRight: 10, fontFamily: FONT_UI, fontSize: 12, color: C.textMuted }}>
                          秒
                        </Text>
                      </View>
                    </View>

                    {/* default execution mode for new conversations */}
                    <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 16, paddingBottom: 16, marginBottom: 12, backgroundColor: C.bgCard, borderWidth: 1, borderColor: C.border, borderRadius: R.xl, boxShadow: shadowSm(), flexDirection: "column" }}>
                      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 18 }}>
                        <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column" }}>
                          <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 600, lineHeight: 18, color: C.text }}>
                            执行模式
                          </Text>
                          <Text style={{ marginTop: 2, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted, maxWidth: 370 }}>
                            新建 AI 对话的默认执行模式。已有对话保持自己的模式，可在对话输入区单独切换。
                          </Text>
                        </View>
                        <Select
                          testID="ai-execution-mode-default"
                          accessibilityLabel="默认执行模式"
                          options={AI_EXECUTION_MODES.map((m) => ({
                            value: m.value,
                            label: m.label,
                            testID: `ai-execution-mode-default-option-${m.value}`,
                          }))}
                          value={executionMode()}
                          onChange={({ value }) => executionMode.set(normalizeExecutionMode(value))}
                          style={{ height: 36, width: 150, flexShrink: 0 }}
                        />
                      </View>
                      <Text testID="ai-execution-mode-description" style={{ marginTop: 10, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textSecondary }}>
                        {`${executionModeOption().label}（${executionModeOption().english}）：${executionModeOption().description}`}
                      </Text>
                    </View>

                    {/* blacklist */}
                    <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 16, paddingBottom: 16, backgroundColor: C.bgCard, borderWidth: 1, borderColor: C.border, borderRadius: R.xl, boxShadow: shadowSm(), flexDirection: "column" }}>
                      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 18 }}>
                        <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column" }}>
                          <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 600, lineHeight: 18, color: C.text }}>
                            危险命令黑名单
                          </Text>
                          <Text style={{ marginTop: 2, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted, maxWidth: 440 }}>
                            支持通配符（*）匹配。命中黑名单的命令会被拦截并要求确认；未列入黑名单且无法判断风险的未知命令同样需要人工确认。
                          </Text>
                        </View>
                        <Text testID="ai-blacklist-count" style={{ flexShrink: 0, marginTop: 2, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textFaint }}>
                          {blacklist().length + " 项"}
                        </Text>
                      </View>
                      <Scroll
                        testID="ai-blacklist-list"
                        style={{ maxHeight: 5 * 30, marginTop: 8, marginBottom: 8, backgroundColor: "transparent" }}
                      >
                        {blacklist().length === 0 ? (
                          <Text style={{ paddingTop: 4, paddingBottom: 4, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                            黑名单为空，所有命令都将按默认规则判断风险。
                          </Text>
                        ) : null}
                        <Each of={blacklist()} key={(c) => c}>
                          {(item, index) => {
                            const entry = () => item();
                            const first = () => index() === 0;
                            const last = () => index() === blacklist().length - 1;
                            return (
                              <View
                                testID={`ai-blacklist-item-${entry()}`}
                                style={{
                                  height: 30,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  paddingLeft: 8,
                                  paddingRight: 10,
                                  gap: 6,
                                  backgroundColor: C.bgInput,
                                  borderWidth: 1,
                                  borderTopWidth: first() ? 1 : 0,
                                  borderColor: C.border,
                                  borderTopLeftRadius: first() ? R.md : 0,
                                  borderTopRightRadius: first() ? R.md : 0,
                                  borderBottomLeftRadius: last() ? R.md : 0,
                                  borderBottomRightRadius: last() ? R.md : 0,
                                }}
                              >
                                <Text
                                  style={{
                                    numberOfLines: 1,
                                    textOverflow: "ellipsis",
                                    flexGrow: 1,
                                    minWidth: 0,
                                    fontFamily: FONT_MONO,
                                    fontSize: 12,
                                    lineHeight: 16,
                                    letterSpacing: -0.1,
                                    color: C.text,
                                  }}
                                >
                                  {entry()}
                                </Text>
                                <UiIconButton
                                  testID={`ai-blacklist-remove-${entry()}`}
                                  label="移除命令"
                                  icon="x"
                                  size={22}
                                  iconSize={12}
                                  radius={R.sm}
                                  tone="danger"
                                  onPress={() => removeBlacklistEntry(entry())}
                                />
                              </View>
                            );
                          }}
                        </Each>
                      </Scroll>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <FieldBox style={{ flexGrow: 1 }} height={FIELD_H}>
                          <Input
                            testID="ai-blacklist-input"
                            value={blacklistInput()}
                            placeholder="输入命令或模式，例如 rm -rf *"
                            onChange={(e) => blacklistInput.set(e.value)}
                            onSubmit={() => addBlacklistEntry()}
                            style={{ ...INPUT_TEXT(), fontSize: 12, fontFamily: FONT_MONO }}
                          />
                        </FieldBox>
                        <UiButton testID="ai-blacklist-add" label="添加" size="sm" variant="secondary" onPress={addBlacklistEntry} />
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 6, gap: 8 }}>
                        <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textFaint }}>
                          按顺序匹配，* 可通配任意字符
                        </Text>
                        <UiButton
                          testID="ai-blacklist-reset"
                          label="恢复默认"
                          size="sm"
                          variant="ghost"
                          icon="rotate-ccw"
                          onPress={resetBlacklist}
                        />
                      </View>
                    </View>
                </SettingsPage>
              )}
            </View>
          </View>

          {/* footer */}
          <ModalFooter>
            <UiButton testID="ai-cancel" label="关闭" variant="secondary" onPress={props.onClose} />
            <UiButton testID="ai-save" label="保存" variant="primary" onPress={save} />
          </ModalFooter>
    </ModalShell>

      <TerminalAppearanceOverlay controller={terminalAppearanceUi} draft={terminalAppearanceDraft} />

      {probeOpen() ? (
        <ProbeModelsDialog
          providerName={() => providerLabel(current())}
          models={probeModels}
          addedModels={() => current().models}
          selected={probeSelected}
          query={probeQuery}
          onQueryChange={probeQuery.set}
          onSetChecked={setProbeChecked}
          onCancel={cancelProbe}
          onConfirm={confirmProbeSelection}
        />
      ) : null}
    </>
  );
}

function ProbeCandidateRow(props: {
  testID: string;
  model: () => AIModelData;
  checked: () => boolean;
  added: () => boolean;
  onToggle: (checked: boolean) => void;
}) {
  const hover = signal(false);
  const m = () => props.model();
  return (
    <View
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        borderRadius: R.lg,
        borderWidth: 1,
        borderColor: props.added() ? C.borderSoft : props.checked() ? C.borderStrong : C.borderSoft,
        backgroundColor: props.added() ? "transparent" : props.checked() ? C.bgSelected : hover() ? C.bgElevated : C.bgPanel,
        transitionProperty: "background-color, border-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      <Checkbox
        testID={props.testID}
        accessibilityLabel={m().name}
        checked={props.added() || props.checked()}
        disabled={props.added()}
        onChange={({ checked }) => props.onToggle(checked)}
        style={{
          width: "100%",
          minHeight: 44,
          paddingLeft: 12,
          paddingRight: 12,
          gap: 11,
        }}
      >
        <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column" }}>
            <Text
              style={{
                numberOfLines: 1,
                textOverflow: "ellipsis",
                fontFamily: FONT_MONO,
                fontSize: 12,
                lineHeight: 16,
                letterSpacing: -0.1,
                color: props.added() ? C.textMuted : C.text,
              }}
            >
              {m().name}
            </Text>
            {m().name !== m().id ? (
              <Text
                style={{
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                  marginTop: 1,
                  fontFamily: FONT_MONO,
                  fontSize: 10,
                  lineHeight: 14,
                  color: C.textFaint,
                }}
              >
                {m().id}
              </Text>
            ) : null}
          </View>
          {props.added() ? (
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textSecondary }}>已添加</Text>
          ) : null}
        </View>
      </Checkbox>
    </View>
  );
}

function ProbeModelsDialog(props: {
  providerName: () => string;
  models: () => AIModelData[];
  addedModels: () => AIModelData[];
  selected: () => Record<string, boolean>;
  query: () => string;
  onQueryChange: (value: string) => void;
  onSetChecked: (ids: string[], checked: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const isAdded = (id: string) => props.addedModels().some((m) => m.id === id);
  const hasQuery = () => props.query().trim() !== "";
  const filtered = () => {
    const q = props.query().trim().toLowerCase();
    const list = props.models();
    if (!q) return list;
    return list.filter((m) => m.id.toLowerCase().indexOf(q) >= 0 || m.name.toLowerCase().indexOf(q) >= 0);
  };
  const addableVisible = () => filtered().filter((m) => !isAdded(m.id));
  const selectedCount = () => props.models().filter((m) => !!props.selected()[m.id] && !isAdded(m.id)).length;
  const allVisibleSelected = () => {
    const rows = addableVisible();
    return rows.length > 0 && rows.every((m) => !!props.selected()[m.id]);
  };
  const someVisibleSelected = () => {
    const rows = addableVisible();
    return rows.some((m) => !!props.selected()[m.id]) && !allVisibleSelected();
  };
  return (
    <ModalShell
      testID="ai-probe-dialog"
      width={580}
      height={580}
      zIndex={500}
      animate={false}
      onEscape={props.onCancel}
    >
        <DialogHeader
          testID="ai-probe-title"
          icon="sparkles"
          title="探测模型"
          subtitle={`${props.providerName()} · 共探测到 ${props.models().length} 个模型，请勾选要添加的模型。`}
          subtitleTestID="ai-probe-subtitle"
          onClose={props.onCancel}
          closeTestID="ai-probe-close"
        />

        {/* search */}
        <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 2, flexShrink: 0 }}>
          <FieldBox height={FIELD_H} style={{ paddingLeft: 10, paddingRight: props.query() !== "" ? 4 : 10 }}>
            <View style={{ width: 13, height: 13, marginRight: 7 }}>
              <Icon name="search" size={13} />
            </View>
            <Input
              testID="ai-probe-search"
              autoFocus={true}
              value={props.query()}
              placeholder="搜索模型名称或 ID…"
              onChange={(e) => props.onQueryChange(e.value)}
              style={{ ...INPUT_TEXT(), height: 20, fontSize: 12 }}
            />
            {props.query() !== "" ? (
              <UiIconButton
                testID="ai-probe-search-clear"
                label="清空搜索"
                icon="x"
                size={22}
                iconSize={12}
                radius={R.sm}
                onPress={() => props.onQueryChange("")}
              />
            ) : null}
          </FieldBox>
        </View>

        {/* select all + result count */}
        <View
          style={{
            marginTop: 10,
            marginBottom: 4,
            paddingLeft: 22,
            paddingRight: 22,
            height: 30,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexShrink: 0,
          }}
        >
          <Checkbox
            testID="ai-probe-select-all"
            text={hasQuery() ? "全选当前结果" : "全选"}
            checked={allVisibleSelected()}
            indeterminate={someVisibleSelected()}
            disabled={addableVisible().length === 0}
            onChange={({ checked }) => props.onSetChecked(addableVisible().map((m) => m.id), checked)}
          />
          <Text testID="ai-probe-match-count" style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textFaint }}>
            {hasQuery() ? `${filtered().length} / ${props.models().length} 个` : `${props.models().length} 个结果`}
          </Text>
        </View>

        {/* checkable results */}
        <Scroll style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent" }}>
          <View style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 2, paddingBottom: 10, flexDirection: "column", gap: 6 }}>
            {filtered().length === 0 ? (
              <View
                testID="ai-probe-empty"
                style={{ alignItems: "center", justifyContent: "center", paddingTop: 54, paddingBottom: 40, gap: 6 }}
              >
                <IconTile icon="search" size={36} iconSize={16} style={{ marginBottom: 4 }} />
                <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 500, lineHeight: 18, color: C.textSecondary }}>
                  没有匹配的模型
                </Text>
                <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                  换个关键词试试，或清空搜索查看全部探测结果。
                </Text>
              </View>
            ) : (
              <Each of={filtered()} key={(m) => m.id}>
                {(model) => (
                  <ProbeCandidateRow
                    testID={`ai-candidate-${model().id}`}
                    model={model}
                    checked={() => !!props.selected()[model().id]}
                    added={() => isAdded(model().id)}
                    onToggle={(checked) => props.onSetChecked([model().id], checked)}
                  />
                )}
              </Each>
            )}
          </View>
        </Scroll>

        {/* footer */}
        <ModalFooter
          hint={
            <Text
              testID="ai-probe-selected-text"
              style={{
                fontFamily: FONT_UI,
                fontSize: 12,
                lineHeight: 16,
                color: selectedCount() > 0 ? C.textSecondary : C.textMuted,
              }}
            >
              {selectedCount() > 0 ? `已选择 ${selectedCount()} 个模型` : "请勾选要添加的模型"}
            </Text>
          }
        >
          <UiButton testID="ai-probe-cancel" label="取消" variant="secondary" onPress={props.onCancel} />
          <UiButton
            testID="ai-probe-confirm"
            label={selectedCount() > 0 ? `添加所选（${selectedCount()}）` : "添加所选"}
            variant="primary"
            disabled={selectedCount() === 0}
            onPress={props.onConfirm}
          />
        </ModalFooter>
    </ModalShell>
  );
}
