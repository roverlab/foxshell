// The workspace: a 40px top bar with draggable tabs and the two pinned
// workspace entries (SFTP and AI) on its right edge, the SSH terminal itself
// and one quiet status line, restyled in shadcn/ui's compact neutral chrome.
import { type AnimatedNode, type AnimatedValue, computed, createAnimatedValue, effect, signal, Text, untracked, View } from "nsgo";
import { ContextMenu, MenuItem, MenuSeparator } from "nsgo/ui";
import { cancelTerminalTransfer, Terminal as SshTerminal, sshLatency } from "xshell";
import { C, EASE, FS, FONT_MONO, FONT_UI, motion, R, shadowSm, shadowXs } from "../theme";
import { AUTH_KEY, type Session, type SSHKey, type Tab } from "../data";
import { Icon, type IconName } from "../icons";
import { Dot, EmptyHeading, IconTile, StatusBar, StatusField, StatusText, UiButton, WorkspaceBar } from "../ui";
import { toast } from "../toast";
import { parseZmodemState, zmodemDetail, zmodemIsRunning, zmodemPercent, zmodemTitle, type ZmodemState } from "./zmodem";

/** Refresh intervals the status-bar latency field cycles through (ms). */
const LATENCY_INTERVALS = [1000, 2000, 5000, 10000];
/** Generation counter that retires the probe loop if the pane ever remounts. */
let probeGen = 0;

function TabItem(props: {
  tab: () => Tab;
  tabs: () => Tab[];
  active: () => boolean;
  hasUnreadOutput: () => boolean;
  transferText: () => string;
  onMeasure: (width: number) => void;
  offset: () => AnimatedNode | number;
  onDrag: (x: AnimatedValue) => void;
  onDrop: (x: AnimatedValue, dx: number) => Promise<void>;
  onActivate: () => void;
  onClose: () => void;
  menuOpen: () => boolean;
  onMenuOpenChange: (open: boolean) => void;
  onDuplicate: () => void;
  onCloseOthers: () => void;
  onCloseLeft: () => void;
  onCloseRight: () => void;
}) {
  const hover = signal(false);
  const hoverClose = signal(false);
  const dragX = createAnimatedValue(0);
  const dragging = signal(false);
  const t = () => props.tab();
  const active = () => props.active();
  const dotState = (): "online" | "offline" | "unread" => {
    const tab = t();
    if (!tab.connected) return "offline";
    if (!active() && props.hasUnreadOutput()) return "unread";
    return "online";
  };
  const index = () => props.tabs().findIndex((x) => x.id === t().id);
  const canCloseOthers = () => props.tabs().length > 1;
  const canCloseLeft = () => index() > 0;
  const canCloseRight = () => {
    const i = index();
    return i >= 0 && i < props.tabs().length - 1;
  };
  const item = (
    <View
      onLayout={({ bounds }) => props.onMeasure(bounds.size.width)}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        height: 30,
        maxWidth: 190,
        paddingLeft: 12,
        paddingRight: 6,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        flexShrink: 0,
        borderRadius: R.md,
        transform: [{ translateX: dragging() ? dragX : props.offset() }],
        zIndex: dragging() ? 5 : 0,
        backgroundColor: dragging() ? C.bgSelected : active() ? C.bgElevated : hover() ? C.bgTabHover : "transparent",
        borderWidth: 1,
        borderColor: dragging() ? C.borderStrong : active() ? C.border : hover() ? C.borderSoft : "transparent",
        boxShadow: active() || dragging() ? shadowXs() : [],
        cursor: "pointer",
        transitionProperty: "background-color, border-color, box-shadow",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      <View style={{ width: 14, height: 14, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
        <If when={dotState() === "unread"}>
          {() => (
            <Icon
              testID={`tab-dot-unread-${t().id}`}
              name="circle-alert"
              size={14}
              color={C.info}
            />
          )}
        </If>
        <If when={dotState() !== "unread"}>
          {() => (
            <Dot
              testID={`tab-dot-${dotState()}-${t().id}`}
              // Connection state keeps its own green/idle hue instead of inheriting
              // the monochrome text accent (which would paint a stark white dot).
              color={dotState() === "online" ? C.tabOnline : C.tabOffline}
              size={6}
            />
          )}
        </If>
      </View>
      <Text
        style={{
          numberOfLines: 1,
          textOverflow: "ellipsis",
          maxWidth: props.transferText() === "" ? 136 : 108,
          fontFamily: FONT_UI,
          fontSize: 13,
          lineHeight: 18,
          fontWeight: active() ? 500 : 400,
          color: active() ? C.text : hover() ? C.textSecondary : C.textMuted,
        }}
      >
        {t().title}
      </Text>
      {props.transferText() !== "" ? (
        <Text
          testID={`tab-transfer-${t().id}`}
          style={{
            flexShrink: 0,
            fontFamily: FONT_MONO,
            fontSize: 10,
            lineHeight: 16,
            color: C.textMuted,
          }}
        >
          {props.transferText()}
        </Text>
      ) : null}
      <View
        testID={`tab-${t().id}`}
        accessibilityLabel={t().title}
        onPress={props.onActivate}
        pan={{ x: dragX }}
        panActivation={{ activeOffsetX: 5 }}
        onPanStart={() => {
          dragging.set(true);
          props.onDrag(dragX);
        }}
        onPanEnd={async (e) => {
          await props.onDrop(dragX, e.cancelled ? 0 : e.translation.x);
          dragging.set(false);
        }}
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 1 }}
      />
      <View
        testID={`tab-close-${t().id}`}
        accessibilityLabel="关闭标签页"
        onPress={props.onClose}
        onMouseEnter={() => hoverClose.set(true)}
        onMouseLeave={() => hoverClose.set(false)}
        style={{
          width: 16,
          height: 16,
          borderRadius: R.sm,
          zIndex: 3,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: hoverClose() ? C.bgSelected : "transparent",
          opacity: active() || hover() || hoverClose() ? 1 : 0,
          transitionProperty: "background-color, opacity",
          transitionDuration: motion(),
        }}
      >
        <View style={{ width: 10, height: 10 }}>
          <Icon name="x" size={10} />
        </View>
      </View>
    </View>
  );
  return (
    <ContextMenu
      testID={`tab-context-${t().id}`}
      open={props.menuOpen()}
      onOpenChange={({ open }) => props.onMenuOpenChange(open)}
      trigger={item}
    >
      <MenuItem testID="tab-menu-copy" text="复制会话" onSelect={props.onDuplicate} />
      <MenuSeparator />
      <MenuItem testID="tab-menu-close-current" text="关闭当前" onSelect={props.onClose} />
      <MenuItem
        testID="tab-menu-close-others"
        text="关闭其它"
        disabled={!canCloseOthers()}
        onSelect={props.onCloseOthers}
      />
      <MenuItem
        testID="tab-menu-close-left"
        text="关闭左侧"
        disabled={!canCloseLeft()}
        onSelect={props.onCloseLeft}
      />
      <MenuItem
        testID="tab-menu-close-right"
        text="关闭右侧"
        disabled={!canCloseRight()}
        onSelect={props.onCloseRight}
      />
    </ContextMenu>
  );
}

const TAB_GAP = 3;

function TabStrip(props: {
  tabs: () => Tab[];
  activeId: () => string;
  hasUnreadOutput: (id: string) => boolean;
  transferText?: (id: string) => string;
  onMove?: (id: string, to: number) => void;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onDuplicate: (id: string) => void;
  onCloseOthers: (id: string) => void;
  onCloseLeft: (id: string) => void;
  onCloseRight: (id: string) => void;
  onAdd: () => void;
}) {
  const hoverAdd = signal(false);
  const menuTabId = signal("");
  const widths = new Map<string, number>();
  const preview = signal(new Map<string, AnimatedNode>());
  const startDrag = (id: string, x: AnimatedValue) => {
    const list = props.tabs();
    const from = list.findIndex((t) => t.id === id);
    const space = (widths.get(id) ?? 0) + TAB_GAP;
    const offsets = new Map<string, AnimatedNode>();
    // Bind each neighbor to the native pan value, including reversals and snap-back.
    for (const step of [-1, 1]) {
      let distance = 0;
      for (let i = from + step; list[i]; i += step) {
        const width = widths.get(list[i].id);
        if (!width) break;
        const center = step * (distance + TAB_GAP + width / 2);
        const radius = width * 0.36;
        offsets.set(list[i].id, x.interpolate({
          inputRange: [center - radius, center + radius],
          outputRange: step > 0 ? [0, -space] : [space, 0],
          extrapolate: "clamp",
          easing: "easeInOut",
        }));
        distance += width + TAB_GAP;
      }
    }
    preview.set(offsets);
  };
  const drop = async (id: string, x: AnimatedValue, dx: number) => {
    const list = props.tabs();
    const from = list.findIndex((t) => t.id === id);
    const step = dx > 0 ? 1 : -1;
    let to = from;
    let distance = 0;
    while (props.onMove && list[to + step]) {
      const width = widths.get(list[to + step].id);
      if (!width || Math.abs(dx) < distance + TAB_GAP + width / 2) break;
      distance += width + TAB_GAP;
      to += step;
    }
    // Finish the visual move before swapping the underlying layout.
    const offsets = preview();
    await x.timing(step * distance, { duration: 130, easing: "easeOut" });
    if (preview() !== offsets) return;
    preview.set(new Map());
    x.set(0);
    if (to !== from && tabsUnchanged(list)) props.onMove?.(id, to);
  };
  const tabsUnchanged = (list: Tab[]) => list.length === props.tabs().length && list.every((t, i) => props.tabs()[i].id === t.id);
  return (
    <View
      style={{
        flexGrow: 1,
        minWidth: 0,
        height: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: TAB_GAP,
        paddingLeft: 8,
        overflow: "hidden",
      }}
    >
      {props.tabs().map((tab) => (
        <TabItem
          tab={() => props.tabs().find((x) => x.id === tab.id) ?? tab}
          tabs={props.tabs}
          active={() => props.activeId() === tab.id}
          hasUnreadOutput={() => props.hasUnreadOutput(tab.id)}
          transferText={() => (props.transferText ? props.transferText(tab.id) : "")}
          onMeasure={(width) => widths.set(tab.id, width)}
          offset={() => preview().get(tab.id) ?? 0}
          onDrag={(x) => startDrag(tab.id, x)}
          onDrop={(x, dx) => drop(tab.id, x, dx)}
          onActivate={() => props.onActivate(tab.id)}
          onClose={() => props.onClose(tab.id)}
          menuOpen={() => menuTabId() === tab.id}
          onMenuOpenChange={(open) => {
            if (open) {
              menuTabId.set(tab.id);
              return;
            }
            if (menuTabId() === tab.id) menuTabId.set("");
          }}
          onDuplicate={() => props.onDuplicate(tab.id)}
          onCloseOthers={() => props.onCloseOthers(tab.id)}
          onCloseLeft={() => props.onCloseLeft(tab.id)}
          onCloseRight={() => props.onCloseRight(tab.id)}
        />
      ))}
      <View
        testID="tab-add"
        accessibilityLabel="新建连接"
        onPress={props.onAdd}
        onMouseEnter={() => hoverAdd.set(true)}
        onMouseLeave={() => hoverAdd.set(false)}
        style={{
          width: 28,
          height: 28,
          marginLeft: 3,
          borderRadius: R.md,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: hoverAdd() ? C.bgSelected : "transparent",
          transitionProperty: "background-color",
          transitionDuration: motion(),
          transitionTimingFunction: EASE,
          flexShrink: 0,
        }}
      >
        <View style={{ width: 15, height: 15 }}>
          <Icon name="plus" size={15} color={hoverAdd() ? C.text : C.textMuted} />
        </View>
      </View>
    </View>
  );
}

function TabBarAction(props: {
  testID: string;
  label: string;
  icon: IconName;
  onPress: () => void;
  active?: () => boolean;
}) {
  return (
    <UiButton
      testID={props.testID}
      label={props.label}
      icon={props.icon}
      variant="ghost"
      size="compact"
      active={props.active}
      onPress={props.onPress}
    />
  );
}

// TabBar lives at the top of the terminal column only: the draggable terminal
// tabs scroll/clip on the left; the file-panel toggle and AI entry stay pinned
// on the far right of that column. The file manager is a toggle for the active
// connection workspace, never another tab or a separate window.
export function TabBar(props: {
  tabs: () => Tab[];
  activeId: () => string;
  hasUnreadOutput: (id: string) => boolean;
  transferText: (id: string) => string;
  onMove: (id: string, to: number) => void;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onDuplicate: (id: string) => void;
  onCloseOthers: (id: string) => void;
  onCloseLeft: (id: string) => void;
  onCloseRight: (id: string) => void;
  onAdd: () => void;
  onToggleFile: () => void;
  fileActive: () => boolean;
  aiOpen: () => boolean;
  onToggleAi: () => void;
}) {
  return (
    <WorkspaceBar testID="tabbar">
      <TabStrip
        tabs={props.tabs}
        activeId={props.activeId}
        hasUnreadOutput={props.hasUnreadOutput}
        transferText={props.transferText}
        onMove={props.onMove}
        onActivate={props.onActivate}
        onClose={props.onClose}
        onDuplicate={props.onDuplicate}
        onCloseOthers={props.onCloseOthers}
        onCloseLeft={props.onCloseLeft}
        onCloseRight={props.onCloseRight}
        onAdd={props.onAdd}
      />
      <View
        style={{
          height: "100%",
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
          paddingLeft: 8,
          paddingRight: 8,
          flexShrink: 0,
        }}
      >
        <TabBarAction
          testID="tool-sftp"
          label="文件"
          icon="folder"
          onPress={props.onToggleFile}
          active={props.fileActive}
        />
        <TabBarAction
          testID="ai-toggle"
          label="AI"
          icon="sparkles"
          onPress={props.onToggleAi}
          active={props.aiOpen}
        />
      </View>
    </WorkspaceBar>
  );
}

function TabTerminal(props: {
  tabId: string;
  active: () => boolean;
  session: () => Session | null;
  keys: () => SSHKey[];
  onReconnect: () => void;
  onConnectionChange: (connected: boolean) => void;
  onOutput: () => void;
  onSizeChange: (cols: number, rows: number) => void;
  onZmodem: (state: string) => void;
}) {
  const s = untracked(() => props.session());
  if (!s) return <View style={{ flexGrow: 1, width: "100%", height: "100%", backgroundColor: C.termBg }} />;
  // The login mode is exclusive: key sessions send only the key (no stored
  // password leaks through), password sessions send only the password.
  const useKey = s.authType === AUTH_KEY;
  const key = useKey ? untracked(() => props.keys()).find((k) => k.id === s.keyId) ?? null : null;
  return (
    <SshTerminal
      testID={`terminal-${props.tabId}`}
      tabID={props.tabId}
      host={s.host}
      port={s.port}
      username={s.username}
      password={useKey ? "" : s.password}
      privateKey={key?.privateKey ?? ""}
      keyPassphrase={key?.passphrase ?? ""}
      active={props.active()}
      onReconnect={() => props.onReconnect()}
      onReady={() => props.onConnectionChange(true)}
      onDisconnected={() => props.onConnectionChange(false)}
      onOutput={props.onOutput}
      onSizeChange={(e) => props.onSizeChange(e.cols, e.rows)}
      onZmodem={(e) => props.onZmodem(e.state)}
    />
  );
}

// ZmodemBar shows the active terminal rz/sz transfer just above the status
// bar: direction, file name, progress/speed and a cancel button.
function ZmodemBar(props: { state: () => ZmodemState | null; onCancel: () => void }) {
  return (
    <If when={props.state() !== null}>
      {() => {
        const z = () => props.state() as ZmodemState;
        return (
          <View
            testID="zmodem-bar"
            style={{
              flexShrink: 0,
              flexDirection: "column",
              backgroundColor: C.bgFoot,
              borderTopWidth: 1,
              borderTopColor: C.borderSoft,
            }}
          >
            <View style={{ height: 30, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingRight: 8 }}>
              <Icon name={z().kind === "upload" ? "upload" : "download"} size={13} color={C.textSecondary} />
              <Text style={{ flexShrink: 0, fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.textSecondary }}>
                {zmodemTitle(z())}
              </Text>
              <If when={z().name !== ""}>
                {() => (
                  <Text
                    testID="zmodem-name"
                    style={{
                      flexGrow: 1,
                      minWidth: 0,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                      fontFamily: FONT_MONO,
                      fontSize: 11,
                      lineHeight: 16,
                      color: C.text,
                    }}
                  >
                    {z().name}
                  </Text>
                )}
              </If>
              <If when={z().name === ""}>{() => <View style={{ flexGrow: 1, minWidth: 0 }} />}</If>
              <If when={zmodemDetail(z()) !== ""}>
                {() => (
                  <Text
                    testID="zmodem-progress"
                    style={{
                      flexShrink: 0,
                      fontFamily: FONT_MONO,
                      fontSize: 11,
                      lineHeight: 16,
                      color: C.textMuted,
                    }}
                  >
                    {zmodemDetail(z())}
                  </Text>
                )}
              </If>
              <UiButton testID="zmodem-cancel" label="取消" size="xs" variant="ghost" onPress={props.onCancel} />
            </View>
            <If when={z().total > 0}>
              {() => (
                <View style={{ height: 2, backgroundColor: C.borderSoft }}>
                  <View style={{ height: 2, width: `${zmodemPercent(z())}%`, backgroundColor: C.accent }} />
                </View>
              )}
            </If>
          </View>
        );
      }}
    </If>
  );
}

function EmptyPane() {
  const features: Array<{ title: string; desc: string; icon: IconName }> = [
    { title: "SSH 终端", desc: "多标签并发连接", icon: "terminal" },
    { title: "SFTP 传输", desc: "上传、下载与编辑", icon: "folder" },
    { title: "AI 助手", desc: "诊断故障与执行命令", icon: "sparkles" },
  ];
  return (
    <View
      testID="terminal-empty"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: C.bgCanvas,
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
        padding: 24,
      }}
    >
      <View style={{ width: "100%", maxWidth: 480, alignItems: "center", flexDirection: "column" }}>
        <EmptyHeading
          icon="square-terminal"
          title="欢迎使用 FoxShell"
          description="连接服务器，在一个工作区里完成终端操作、文件传输与 AI 辅助。"
          size="lg"
        />
        <View testID="terminal-empty-features" style={{ width: "100%", marginTop: 22, flexDirection: "row", gap: 8 }}>
          {features.map((f) => (
            <View
              style={{
                flexGrow: 1,
                flexBasis: 0,
                minWidth: 0,
                paddingTop: 12,
                paddingBottom: 12,
                paddingLeft: 12,
                paddingRight: 12,
                borderRadius: R.xl,
                backgroundColor: C.bgCard,
                borderWidth: 1,
                borderColor: C.border,
                boxShadow: shadowSm(),
                flexDirection: "column",
                gap: 5,
              }}
            >
              <IconTile icon={f.icon} size={26} iconSize={14} style={{ marginBottom: 2 }} />
              <Text style={{ fontFamily: FONT_UI, fontSize: FS.sm, fontWeight: 600, lineHeight: 18, color: C.text }}>{f.title}</Text>
              <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textMuted }}>{f.desc}</Text>
            </View>
          ))}
        </View>
        <View style={{ marginTop: 22, flexDirection: "row", alignItems: "center", gap: 5 }}>
          <Icon name="shield-check" size={12} color={C.textMuted} />
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            支持密码与密钥登录，连接信息仅保存在本机
          </Text>
        </View>
      </View>
    </View>
  );
}

export function TerminalPane(props: {
  tabs: () => Tab[];
  activeId: () => string;
  session: () => Session | null;
  resolveSession: (id: string) => Session | null;
  keys: () => SSHKey[];
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onReconnect: (tabId: string) => void;
  onConnectionChange: (tabId: string, connected: boolean) => void;
  onOutput: (tabId: string) => void;
  /** Hidden in dual-pane file mode while every shell stays mounted. */
  hidden: () => boolean;
}) {
  const hasTabs = () => props.tabs().length > 0;
  const activeTab = () => props.tabs().find((t) => t.id === props.activeId()) ?? props.tabs()[0];
  const connOf = (t: Tab | null | undefined): string => (t ? t.connId || t.id : "");
  const activeConnId = () => connOf(activeTab());
  const connected = () => !!activeTab()?.connected;
  // Each tab owns its own connection (connId === id); opening a new tab starts
  // a fresh terminal rather than reusing any previous tab's shell state.
  const connGroups = computed(() => {
    const out: Array<{ connId: string; sessionId: string; connectKey: number }> = [];
    const seen: Record<string, boolean> = {};
    for (const t of props.tabs()) {
      if (!t.shellStarted) continue;
      const connId = connOf(t);
      if (seen[connId]) continue;
      seen[connId] = true;
      out.push({ connId, sessionId: t.sessionId, connectKey: t.connectKey });
    }
    return out;
  });

  // ---- Latency probe -------------------------------------------------------
  // The status bar polls the active tab's SSH round-trip (keepalive probe on
  // the Go side) on a timer; clicking the field cycles the refresh interval.
  // Values are cached per tab: switching tabs immediately shows the new tab's
  // cached RTT (or nothing), never the previous tab's measurement.
  const latencyMs = signal<number | null>(null);
  const latencyInterval = signal<number>(2000);
  const latencyCache = new Map<string, number>();
  // ---- Terminal ZMODEM (rz/sz) transfer state ------------------------------
  // Keyed by connection id. Running states drive the bar; final states report
  // their message as a toast and clear the bar.
  const zmodemByTab = signal<Record<string, ZmodemState>>({});
  const handleZmodem = (tabId: string, raw: string) => {
    const st = parseZmodemState(raw);
    if (!st) return;
    const next = { ...zmodemByTab() };
    if (zmodemIsRunning(st)) {
      if (!props.tabs().some((t) => t.id === tabId)) return;
      next[tabId] = st;
      zmodemByTab.set(next);
      return;
    }
    const hadState = Object.prototype.hasOwnProperty.call(next, tabId);
    delete next[tabId];
    if (hadState) zmodemByTab.set(next);
    if (!hadState || !props.tabs().some((t) => t.id === tabId)) return;
    if (st.message) toast.show(st.message, st.phase === "done" ? "success" : st.phase === "error" ? "error" : "info");
  };
  const activeZmodem = (): ZmodemState | null => zmodemByTab()[activeConnId()] ?? null;
  const latencyText = (ms: number | null) => (ms === null ? "—" : `${ms} ms`);
  const latencyColor = (ms: number | null) => (ms === null ? C.textMuted : ms < 150 ? C.ok : ms < 400 ? C.warn : C.danger);
  const cycleLatencyInterval = () => {
    const idx = LATENCY_INTERVALS.indexOf(latencyInterval());
    const next = LATENCY_INTERVALS[(idx + 1) % LATENCY_INTERVALS.length];
    latencyInterval.set(next);
    toast.show(`延迟刷新间隔已切换为 ${next / 1000}s`, "info");
  };
  const probeLatency = async () => {
    const my = ++probeGen;
    while (my === probeGen) {
      if (connected()) {
        const tabId = activeConnId();
        try {
          const ms = await sshLatency(tabId);
          // Only publish if the probed tab is still the active one.
          if (activeConnId() === tabId) {
            if (ms >= 0) latencyCache.set(tabId, ms);
            else latencyCache.delete(tabId);
            latencyMs.set(ms >= 0 ? ms : null);
          } else if (ms >= 0) {
            latencyCache.set(tabId, ms);
          }
        } catch {
          latencyCache.delete(tabId);
          if (activeConnId() === tabId) latencyMs.set(null);
        }
      }
      await new Promise<void>((resolve) => setTimeout(resolve, latencyInterval()));
    }
  };
  void probeLatency();
  // Tab switch: swap in the target tab's cached latency right away.
  effect(() => {
    const id = activeConnId();
    const cached = id ? latencyCache.get(id) : undefined;
    latencyMs.set(typeof cached === "number" ? cached : null);
  });
  // ---- Live terminal grid --------------------------------------------------
  // Each mounted terminal reports its fitted cols × rows whenever its pane or
  // font metrics change. Keep the latest grid per tab so switching tabs shows
  // that tab's own size immediately.
  const terminalSizes = signal<Record<string, { cols: number; rows: number }>>({});
  const rememberSize = (tabId: string, cols: number, rows: number) => {
    if (cols <= 0 || rows <= 0) return;
    const cur = terminalSizes();
    const prev = cur[tabId];
    if (prev && prev.cols === cols && prev.rows === rows) return;
    terminalSizes.set({ ...cur, [tabId]: { cols, rows } });
  };
  const sizeText = () => {
    const s = terminalSizes()[activeConnId()];
    return s ? `${s.cols} × ${s.rows}` : "— × —";
  };
  // Tab switch entrance: only the newly activated slot fades/scales in, and
  // the transform/transition layer is dropped afterwards so the terminal's
  // native scrollback is not permanently composed through a transform.
  const switchAnim = signal<{ id: string; phase: "from" | "to" } | null>(null);
  let lastActiveId = "";
  let animGeneration = 0;
  effect(() => {
    const id = activeConnId();
    if (!id || id === lastActiveId) return;
    lastActiveId = id;
    animGeneration += 1;
    const gen = animGeneration;
    switchAnim.set({ id, phase: "from" });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (gen !== animGeneration) return;
        switchAnim.set({ id, phase: "to" });
        let start = 0;
        const clear = (ts?: number) => {
          if (gen !== animGeneration) return;
          const now = typeof ts === "number" ? ts : Date.now();
          if (start === 0) start = now;
          if (now - start >= 220) {
            switchAnim.set(null);
            return;
          }
          requestAnimationFrame(clear);
        };
        requestAnimationFrame(clear);
      });
    });
  });
  const endpoint = () => {
    const s = props.session();
    if (!s) return "";
    return `${s.username}@${s.host}:${s.port}`;
  };
  return (
    <View
      testID="terminal-pane"
      style={{
        flexGrow: props.hidden() ? 0 : 1,
        display: props.hidden() ? "none" : "flex",
        minWidth: 0,
        minHeight: 0,
        flexDirection: "column",
        backgroundColor: C.termBg,
      }}
    >
      <View
        style={{
          flexGrow: 1,
          minHeight: 0,
          position: "relative",
          backgroundColor: hasTabs() ? C.termBg : C.bgCanvas,
        }}
      >
        {hasTabs() ? null : <EmptyPane />}
        <Each of={connGroups()} key={(g) => g.connId}>
          {(group) => (
            <Each of={[`${untracked(() => group().connId)}#${group().connectKey}`]} key={(k) => k}>
              {() => {
                const id = untracked(() => group().connId);
                const sessionId = untracked(() => group().sessionId);
                const active = () => activeConnId() === id;
                const sw = switchAnim();
                const switching = !!sw && sw.id === id;
                const slotAnim: any = switching
                  ? {
                      transform: [{ scale: active() ? (sw!.phase === "from" ? 0.985 : 1) : 0.985 }],
                      transitionProperty: "opacity, transform",
                      transitionDuration: motion(),
                      transitionTimingFunction: EASE,
                    }
                  : {};
                return (
                  <View
                    testID={`terminal-slot-${id}-k${group().connectKey}`}
                    style={[
                      {
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                        opacity: active() ? (switching && sw!.phase === "from" ? 0 : 1) : 0,
                        zIndex: active() ? 1 : 0,
                        pointerEvents: active() ? "auto" : "none",
                        backgroundColor: C.termBg,
                      },
                      slotAnim,
                    ]}
                  >
                    <TabTerminal
                      tabId={id}
                      active={active}
                      session={() => props.resolveSession(sessionId)}
                      keys={props.keys}
                      onReconnect={() => props.onReconnect(id)}
                      onConnectionChange={(isConnected) => props.onConnectionChange(id, isConnected)}
                      onOutput={() => props.onOutput(id)}
                      onSizeChange={(cols, rows) => rememberSize(id, cols, rows)}
                      onZmodem={(state) => handleZmodem(id, state)}
                    />
                  </View>
                );
              }}
            </Each>
          )}
        </Each>
      </View>
      <ZmodemBar state={activeZmodem} onCancel={() => cancelTerminalTransfer(activeConnId())} />
      {hasTabs() ? (
        <StatusBar
          testID="terminal-status"
          style={{ paddingLeft: 12, paddingRight: 12 }}
        >
          <StatusField style={{ height: "100%", paddingLeft: 2, paddingRight: 10 }}>
            <StatusText text="SSH" />
          </StatusField>
          <StatusField divider style={{ height: "100%", paddingLeft: 10, paddingRight: 10 }}>
            <StatusText testID="status-endpoint" text={endpoint()} />
          </StatusField>
          <StatusField divider style={{ height: "100%", paddingLeft: 10, paddingRight: 10 }}>
            <StatusText testID="status-size" text={sizeText()} />
          </StatusField>
          <View style={{ flexGrow: 1, minWidth: 8 }} />
          <StatusField
            testID="status-latency"
            divider
            accessibilityLabel={`连接延迟，每 ${latencyInterval() / 1000} 秒刷新，点击切换刷新间隔`}
            onPress={cycleLatencyInterval}
            style={{ height: "100%", paddingLeft: 10, paddingRight: 10 }}
          >
            <StatusText
              testID="status-latency-value"
              text={latencyText(latencyMs())}
              color={latencyColor(latencyMs())}
            />
          </StatusField>
        </StatusBar>
      ) : null}
    </View>
  );
}

// Kept for callers that still render a plain tab strip.
export function TabStripOnly(props: {
  tabs: () => Tab[];
  activeId: () => string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onDuplicate: (id: string) => void;
  onCloseOthers: (id: string) => void;
  onCloseLeft: (id: string) => void;
  onCloseRight: (id: string) => void;
  onAdd: () => void;
}) {
  return <TabStrip {...props} hasUnreadOutput={() => false} />;
}
