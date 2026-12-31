// 右侧 AI 助手面板，采用 shadcn/ui 的紧凑聊天布局：
// 40px 头部（AI 助手 / 历史按钮 / 新建 +），消息区或空状态，
// 输入区（执行模式 + 模型 + 发送），以及 30px 底部统计栏（轮次 / Token / 上下文）；
// 历史浮层可按对话名称搜索并切换/删除对话。底部不显示「AI 正在生成回复…」等状态文字；
// 当前对话还没有消息时统计栏只保留空白占位。
import { Clipboard, effect, signal, Scroll, Text, untracked, View } from "nsgo";
import type { YNode } from "nsgo";
import { Input } from "nsgo/base";
import { Select } from "nsgo/ui";
import { aiPause } from "xshell";
import { C, EASE, FIELD_H, FS, FONT_MONO, FONT_UI, M, motion, R, scrollTheme, shadowMenu, shadowXs } from "../theme";
import { Icon } from "../icons";
import { EmptyHeading, enterStyle, FieldBox, fieldFocusStyle, INPUT_TEXT, SectionLabel, StatusBar, StatusField, StatusText, UiButton, UiIconButton, WorkspaceBar, WorkspaceTitle } from "../ui";
import { toast } from "../toast";
import { uiKey } from "../data";
import { AIEntryView, SuggestionCard, UsageRing } from "./entries";
import {
  AI_EXECUTION_MODES,
  blankUsage,
  CONTEXT_WINDOW,
  fmtTok,
  normalizeExecutionMode,
  providerLabel,
  resolveChatSelection,
  type AIConversation,
  type AIController,
  type AIProviderData,
  type AIUsageStat,
} from "./model";

function relativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function conversationMeta(c: AIConversation): string {
  const when = relativeTime(c.updatedAt);
  const count = c.entryCount > 0 ? c.entryCount : c.storedEntryCount ?? 0;
  return count > 0 ? `${count} 条消息 · ${when}` : `暂无消息 · ${when}`;
}

/** Starter prompts shown in an empty conversation; picking one only fills the
 *  composer so the user can still edit it before sending. */
const AI_STARTERS = [
  {
    testID: "ai-suggest-status",
    title: "检查服务器状态",
    desc: "磁盘、内存与负载",
    icon: "activity" as const,
    prompt: "检查当前服务器的运行状态，包括磁盘、内存与系统负载。",
  },
  {
    testID: "ai-suggest-logs",
    title: "排查最近的错误",
    desc: "系统日志与异常",
    icon: "file" as const,
    prompt: "查看最近的系统日志，帮我排查错误和异常。",
  },
  {
    testID: "ai-suggest-disk",
    title: "分析磁盘占用",
    desc: "定位大目录与大文件",
    icon: "database" as const,
    prompt: "分析当前服务器的磁盘占用，找出占用空间较大的目录和文件。",
  },
] as const;

/**
 * Distance from the AI panel's bottom edge to the model picker's bottom edge.
 * The picker opens 6px above the model trigger, mirroring the reference
 * prototype's anchored `.mpop`: it clears the trigger, not the whole composer.
 * The trigger stays on the composer's bottom control row while the textarea
 * grows upward, so this offset is independent of composerHeight.
 *
 * Panel bottom -> status bar (M.statusH) -> composer outer bottom padding
 * (12) -> card bottom border (1) + inner padding (9) -> the 2px centering
 * difference between the 32px send button and the 28px row controls ->
 * trigger height (M.toolbarControlH) -> 6px gap above the trigger.
 */
const MODEL_PICKER_BOTTOM =
  M.statusH + 12 + 1 + 9 + (32 - M.toolbarControlH) / 2 + M.toolbarControlH + 6;

function ConversationRow(props: {
  item: () => AIConversation;
  position: () => number;
  active: () => boolean;
  ai: AIController;
  onPick: () => void;
}) {
  const hover = signal(false);
  const c = () => props.item();
  const on = () => props.active();
  const pos = () => props.position() + 1;
  return (
    <View
      testID={`ai-session-row-${pos()}`}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderRadius: R.md,
        backgroundColor: on() ? C.bgSelected : hover() ? C.bgHover : "transparent",
        transitionProperty: "background-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      <View
        testID={`ai-session-item-${pos()}`}
        accessibilityLabel={`切换对话：${c().title}`}
        onPress={props.onPick}
        style={{
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 7,
          paddingRight: 4,
          paddingTop: 6,
          paddingBottom: 6,
          borderRadius: R.md,
          cursor: "pointer",
        }}
      >
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: R.sm,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: on() ? C.bgActive : C.bgElevated,
            borderWidth: 1,
            borderColor: on() ? C.accentLine : C.borderSoft,
            flexShrink: 0,
          }}
        >
          <Icon name="message-square" size={12} color={on() ? C.accent : C.textMuted} />
        </View>
        <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 1 }}>
          <Text
            testID={`ai-session-title-${pos()}`}
            style={{
              numberOfLines: 1,
              textOverflow: "ellipsis",
              fontFamily: FONT_UI,
              fontSize: 12,
              lineHeight: 16,
              fontWeight: on() ? 600 : 400,
              color: on() ? C.text : hover() ? C.text : C.textSecondary,
            }}
          >
            {c().title}
          </Text>
          <Text
            testID={`ai-session-meta-${pos()}`}
            style={{
              numberOfLines: 1,
              textOverflow: "ellipsis",
              fontFamily: FONT_UI,
              fontSize: FS.xs,
              lineHeight: 14,
              color: C.textFaint,
            }}
          >
            {conversationMeta(c())}
          </Text>
        </View>
        {on() ? (
          <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center", marginRight: 2 }}>
            <Icon name="check" size={12} color={C.accent} />
          </View>
        ) : null}
      </View>
      <UiIconButton
        testID={`ai-session-delete-${pos()}`}
        label={`删除对话：${c().title}`}
        icon="x"
        size={24}
        iconSize={11}
        radius={R.md}
        tone="danger"
        onPress={() => props.ai.deleteConversation(c().id)}
        style={{ marginRight: 3, opacity: hover() ? 1 : 0 }}
      />
    </View>
  );
}

function PopNewButton(props: { onPress: () => void }) {
  const hover = signal(false);
  return (
    <View
      testID="ai-session-menu-new"
      accessibilityLabel="新建对话"
      onPress={props.onPress}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        height: 24,
        paddingLeft: 8,
        paddingRight: 8,
        borderRadius: R.sm,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        backgroundColor: hover() ? C.bgHover : "transparent",
        cursor: "pointer",
      }}
    >
      <Icon name="plus" size={11} color={hover() ? C.text : C.textSecondary} />
      <Text style={{ fontFamily: FONT_UI, fontSize: 11, fontWeight: 500, lineHeight: 16, color: hover() ? C.text : C.textSecondary }}>
        新建对话
      </Text>
    </View>
  );
}

/** One selectable model in the composer picker: hover follows the same quiet
 *  neutral wash as sidebar rows, while the active model keeps a steady accent
 *  check so the current choice never depends on hover alone. */
function ModelChoiceRow(props: { testID: string; name: string; selected: () => boolean; onPress: () => void }) {
  const hover = signal(false);
  const on = () => props.selected();
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.name}
      onPress={props.onPress}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        height: 28,
        marginLeft: 4,
        marginRight: 4,
        paddingLeft: 8,
        paddingRight: 8,
        borderRadius: R.sm,
        backgroundColor: on() ? C.bgSelected : hover() ? C.bgHover : "transparent",
        flexDirection: "row",
        alignItems: "center",
        cursor: "pointer",
        transitionProperty: "background-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      <Text
        style={{
          numberOfLines: 1,
          textOverflow: "ellipsis",
          flexGrow: 1,
          fontFamily: FONT_MONO,
          fontSize: FS.sm,
          lineHeight: 16,
          fontWeight: on() ? 600 : 400,
          color: on() ? C.accent : hover() ? C.text : C.textSecondary,
        }}
      >
        {props.name}
      </Text>
      <View style={{ width: 13, height: 13, marginLeft: 8, alignItems: "center", justifyContent: "center", opacity: on() ? 1 : 0 }}>
        <Icon name="check" size={12} color={C.accent} />
      </View>
    </View>
  );
}

function PopRow(props: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 6, paddingBottom: 6 }}>
      <Text style={{ fontFamily: FONT_UI, fontSize: FS.sm, lineHeight: 16, color: C.textSecondary }}>{props.label}</Text>
      <Text style={{ marginLeft: "auto", fontFamily: FONT_MONO, fontSize: 11, fontWeight: 600, lineHeight: 16, color: C.text }}>
        {props.value}
      </Text>
    </View>
  );
}

function PopupShell(props: { testID: string; style?: any; children?: any }) {
  return (
    <View
      testID={props.testID}
      onPress={() => {}}
      style={[
        {
          position: "absolute",
          bottom: 30,
          paddingLeft: 18,
          paddingRight: 18,
          paddingTop: 14,
          paddingBottom: 14,
               borderRadius: R.lg,
          backgroundColor: C.bgOverlay,
          borderWidth: 1,
          borderColor: C.border,
          boxShadow: shadowMenu(),
          zIndex: 25,
          flexDirection: "column",
        },
        props.style ?? {},
      ]}
    >
      {props.children}
    </View>
  );
}

function PopupHead(props: { icon?: any; title: string; extra?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {props.icon ? <Icon name={props.icon} size={14} color={C.textFaint} /> : null}
      <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 600, lineHeight: 17, color: C.text }}>{props.title}</Text>
      {props.extra ? (
        <Text style={{ marginLeft: "auto", fontFamily: FONT_MONO, fontSize: FS.sm, fontWeight: 600, lineHeight: 16, color: C.text }}>
          {props.extra}
        </Text>
      ) : null}
    </View>
  );
}

function PopHr() {
  return <View style={{ height: 1, marginTop: 10, marginBottom: 10, backgroundColor: C.border }} />;
}

type StatsPopoverKind = "stats" | "tokens" | "context";

function StatsPill(props: {
  turns: () => number;
  steps: () => number;
  tokPerSec: () => number;
  active: () => boolean;
  onEnter: () => void;
  onLeave: () => void;
  onToggle: () => void;
}) {
  return (
    <View
      testID="ai-stats"
      accessibilityLabel="对话统计"
      onMouseEnter={props.onEnter}
      onMouseLeave={props.onLeave}
      onPress={props.onToggle}
      style={{ position: "relative", flexDirection: "row", alignItems: "center", cursor: "pointer" }}
    >
      <View
        style={{
          height: 22,
          paddingLeft: 8,
          paddingRight: 8,
          borderRadius: 11,
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          backgroundColor: props.active() ? C.bgHover : "transparent",
          transitionProperty: "background-color",
          transitionDuration: motion(),
          transitionTimingFunction: EASE,
        }}
      >
        <Icon name="clock" size={12} color={C.textFaint} />
        <View testID="ai-steps" style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            {`${props.turns()} 轮 ${props.steps()} 步`}
          </Text>
        </View>
        {props.tokPerSec() > 0 ? (
          <Text style={{ fontFamily: FONT_MONO, fontSize: FS.xs, lineHeight: 15, color: C.textFaint }}>
            {` · ${props.tokPerSec()} tok/s`}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function StatsPopover(props: { turns: () => number; steps: () => number; tokPerSec: () => number }) {
  return (
    <PopupShell testID="ai-stats-popover" style={{ left: 8, width: 266, bottom: M.statusH + 4 }}>
      <PopupHead icon="clock" title="对话统计" extra={`${props.turns()} 轮 ${props.steps()} 步`} />
      <PopHr />
      <PopRow label="模型用时" value="—" />
      <PopRow label="工具调用用时" value="—" />
      <PopRow label="首 token 平均（TTFT）" value="—" />
      <PopRow label="输出速度（TPS）" value={props.tokPerSec() > 0 ? `${props.tokPerSec()} tok/s` : "—"} />
    </PopupShell>
  );
}

function TokenPill(props: {
  usage: () => AIUsageStat;
  active: () => boolean;
  onEnter: () => void;
  onLeave: () => void;
  onToggle: () => void;
}) {
  const total = () => props.usage().totalPrompt + props.usage().totalCompletion;
  const pct = () => (props.usage().totalPrompt > 0 ? Math.round((props.usage().totalCached / props.usage().totalPrompt) * 100) : 0);
  // Local estimates (used when a provider omits usage) are marked with "~".
  const prefix = () => (props.usage().estimated ? "~" : "");
  return (
    <View
      testID="ai-tokens"
      accessibilityLabel="Token 用量"
      onMouseEnter={props.onEnter}
      onMouseLeave={props.onLeave}
      onPress={props.onToggle}
      style={{
        position: "relative",
        height: 22,
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingLeft: 10,
        borderLeftWidth: 1,
        borderLeftColor: C.border,
        flexShrink: 0,
        cursor: "pointer",
      }}
    >
      <Icon name="database" size={11.5} color={props.active() ? C.textMuted : C.textFaint} />
      <Text style={{ fontFamily: FONT_MONO, fontSize: 11, fontWeight: 600, lineHeight: 16, color: C.text }}>{`${prefix()}${fmtTok(total())}`}</Text>
      <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: props.active() ? C.text : C.textMuted }}>tok ·</Text>
      <Text testID="ai-tok-pct" style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: props.active() ? C.text : C.textSecondary }}>
        {`${pct()}%`}
      </Text>
    </View>
  );
}

function TokenPopover(props: { usage: () => AIUsageStat }) {
  const total = () => props.usage().totalPrompt + props.usage().totalCompletion;
  const pct = () => (props.usage().totalPrompt > 0 ? Math.round((props.usage().totalCached / props.usage().totalPrompt) * 100) : 0);
  const prefix = () => (props.usage().estimated ? "~" : "");
  const approx = (n: number) => `${prefix()}${n.toLocaleString("en-US")} tok`;
  const systemPrompt = () => props.usage().totalSystemPromptTokens;
  return (
    <PopupShell testID="ai-tokens-popover" style={{ width: 254, right: 40, bottom: M.statusH + 4 }}>
      <PopupHead icon="database" title="Token 用量" extra={approx(total())} />
      <PopHr />
      <PopRow label="缓存命中" value={`${pct()}%`} />
      <PopRow
        label="未缓存输入"
        value={approx(Math.max(0, props.usage().totalPrompt - props.usage().totalCached))}
      />
      <PopRow label="缓存读取" value={approx(props.usage().totalCached)} />
      <PopRow label="其中系统提示词" value={systemPrompt() > 0 ? `~${systemPrompt().toLocaleString("en-US")} tok` : "—"} />
      <PopRow label="输出" value={approx(props.usage().totalCompletion)} />
    </PopupShell>
  );
}

function ContextPill(props: {
  pct: () => number;
  usage: () => AIUsageStat;
  active: () => boolean;
  onEnter: () => void;
  onLeave: () => void;
  onToggle: () => void;
}) {
  const percent = () => Math.round(props.pct() * 100);
  return (
    <View
      testID="ai-context"
      accessibilityLabel="上下文已用"
      onMouseEnter={props.onEnter}
      onMouseLeave={props.onLeave}
      onPress={props.onToggle}
      style={{
        position: "relative",
        height: 22,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: 10,
        borderLeftWidth: 1,
        borderLeftColor: C.border,
        flexShrink: 0,
        cursor: "pointer",
      }}
    >
      <UsageRing pct={props.pct} />
      <Text testID="ai-context-pct" style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: props.active() ? C.text : C.textMuted }}>
        {`${percent()}%`}
      </Text>
    </View>
  );
}

function ContextPopover(props: { pct: () => number; usage: () => AIUsageStat }) {
  const percent = () => Math.round(props.pct() * 100);
  const lastPrompt = () => props.usage().lastPrompt;
  const systemPromptTokens = () => props.usage().lastSystemPromptTokens;
  const toolDefinitionTokens = () => props.usage().lastToolDefinitionTokens;
  // The provider's prompt count already covers the system prompt and tool
  // definitions; the message share is what remains after those estimates.
  const messageTokens = () => Math.max(0, lastPrompt() - systemPromptTokens() - toolDefinitionTokens());
  return (
    <PopupShell testID="ai-context-popover" style={{ width: 254, right: 8, bottom: M.statusH + 4 }}>
      <PopupHead title="上下文已用" extra={`${percent()}%`} />
      <View style={{ height: 6, marginTop: 10, marginBottom: 10, borderRadius: R.pill, backgroundColor: C.border, overflow: "hidden", flexDirection: "row" }}>
        <View style={{ width: `${Math.min(100, percent())}%`, height: "100%", backgroundColor: C.textSecondary }} />
      </View>
      <PopRow label="系统提示词" value={systemPromptTokens() > 0 ? `~${fmtTok(systemPromptTokens())}` : "—"} />
      <PopRow label="工具定义" value={toolDefinitionTokens() > 0 ? `~${fmtTok(toolDefinitionTokens())}` : "—"} />
      <PopRow label="对话消息" value={`~${fmtTok(messageTokens())}`} />
      <PopHr />
      <PopRow label="已用 / 上限" value={`~${fmtTok(lastPrompt())} / 128K`} />
    </PopupShell>
  );
}

export function AIPanel(props: { ai: AIController; sessionName?: () => string }) {
  return (
    <If when={props.ai.panelOpen()}>
      {() => <AIPanelOpen ai={props.ai} />}
    </If>
  );
}

function AIPanelOpen(props: { ai: AIController }) {
  const ai = props.ai;
  const st = () => ai.activeState();
  const tabId = () => ai.activeTabId();
  const config = () => ai.config();
  const entries = () => ai.entries();
  const windowInfo = () => ai.windowInfo();
  const conversations = () => ai.conversations();
  const activeCid = () => ai.activeConversationId();
  const contextKey = () => `${ai.sessionId()}:${activeCid()}`;
  const historyKey = () => {
    const w = windowInfo();
    return w.browsing ? `${activeCid()}:${w.start}:${w.end}` : "";
  };
  // Only publish changed statistics, never a draft or partial streaming update.
  const statsSnapshot = signal<{ hasEntries: boolean; turns: number; steps: number; usage: AIUsageStat }>({
    hasEntries: false,
    turns: 0,
    steps: 0,
    usage: blankUsage(),
  });
  effect(() => {
    const current = st();
    const previous = untracked(() => statsSnapshot());
    const hasEntries = current.entryCount > 0;
    if (!hasEntries && !previous.hasEntries) return;
    const { turnsCount: turns, stepsCount: steps, usage } = current.busy && current.beforeTurn ? current.beforeTurn : current;
    if (previous.hasEntries === hasEntries && previous.turns === turns && previous.steps === steps && previous.usage === usage) return;
    statsSnapshot.set({ hasEntries, turns, steps, usage });
  });
  const showStats = () => statsSnapshot().hasEntries;
  const turnsCount = () => statsSnapshot().turns;
  const stepsCount = () => statsSnapshot().steps;
  const usage = () => statsSnapshot().usage;
  const contextPct = () => Math.min(1, usage().lastPrompt / CONTEXT_WINDOW);

  const sessionsOpen = signal(false);
  const sessionQuery = signal("");
  const sessionLimit = signal(8);
  const pickerOpen = signal(false);
  const pickerQuery = signal("");
  const popHover = signal<StatsPopoverKind | null>(null);
  const popPinned = signal<StatsPopoverKind | null>(null);
  const hoverPicker = signal(false);
  const hoverSend = signal(false);
  const composerHeight = signal(44);
  const popActive = () => popHover() ?? popPinned();
  const hoverPopover = (kind: StatsPopoverKind) => popHover.set(kind);
  const leavePopover = (kind: StatsPopoverKind) => {
    if (popHover() === kind) popHover.set(null);
  };
  const togglePopover = (kind: StatsPopoverKind) => {
    const next = popPinned() === kind ? null : kind;
    popPinned.set(next);
    popHover.set(next);
  };
  const closePopovers = () => {
    popPinned.set(null);
    popHover.set(null);
  };
  effect(() => {
    if (entries().length !== 0) return;
    if (popPinned() !== null) popPinned.set(null);
    if (popHover() !== null) popHover.set(null);
  });
  let conversationNode: YNode | null = null;
  let inputNode: YNode | null = null;
  let lastContextKey = contextKey();
  let lastHistoryKey = "";
  let lastSessionId = ai.sessionId();

  // ---- Selection copy chip -------------------------------------------------
  const selChip = signal<{ x: number; y: number } | null>(null);
  const contentWidth = signal(0);
  const hoverSelChip = signal(false);
  let selText = "";
  let selTimer: any = null;
  let pendingSel: { text: string; x: number; y: number } | null = null;
  let settleTimer: any = null;
  let selBlurred = false;
  let chipHeld = false;
  let chipHoldTimer: any = null;
  let scrollOffsetY = 0;
  let viewportHeight = 0;
  const cancelSelHide = () => {
    if (selTimer !== null) {
      clearTimeout(selTimer);
      selTimer = null;
    }
  };
  const cancelSettle = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };
  const endChipHold = () => {
    chipHeld = false;
    if (chipHoldTimer !== null) {
      clearTimeout(chipHoldTimer);
      chipHoldTimer = null;
    }
  };
  const hideSelSoon = () => {
    cancelSelHide();
    if (chipHeld) return;
    selTimer = setTimeout(() => {
      selTimer = null;
      selChip.set(null);
    }, 260);
  };
  const showSelChip = () => {
    settleTimer = null;
    const p = pendingSel;
    if (!p) return;
    selText = p.text;
    selChip.set({ x: p.x, y: p.y });
  };
  const copySelection = () => {
    cancelSelHide();
    cancelSettle();
    endChipHold();
    const text = selText;
    selChip.set(null);
    if (text === "") return;
    void Clipboard.writeText(text).then(
      () => toast.show("已复制选中内容"),
      () => toast.show("复制失败", "error"),
    );
  };

  let followLatest = true;
  const stickToLatest = () => {
    if (conversationNode) conversationNode.scrollToEnd({ animated: false });
  };
  const focusComposer = () => {
    if (inputNode) inputNode.focus();
  };
  const resizeComposer = (contentHeight: number) => {
    const next = Math.max(42, Math.min(132, Math.ceil(contentHeight) + 8));
    if (next !== composerHeight()) composerHeight.set(next);
  };

  effect(() => {
    const key = contextKey();
    if (key === lastContextKey) return;
    lastContextKey = key;
    followLatest = true;
    selChip.set(null);
    stickToLatest();
    void aiPause(24)
      .then(() => {
        if (contextKey() === key) stickToLatest();
      })
      .catch(() => {});
  });

  // History pages replace each other: after a page loads, show the end of that
  // page (adjacent to what was just read); returning to the live tail follows
  // the newest messages again. Live appends do not change this key, so a user
  // who scrolled up in the tail is not yanked back down.
  effect(() => {
    const key = historyKey();
    if (key === lastHistoryKey) return;
    const wasBrowsing = lastHistoryKey !== "";
    lastHistoryKey = key;
    if (key !== "") {
      followLatest = false;
      selChip.set(null);
      void aiPause(24)
        .then(() => {
          if (historyKey() === key) stickToLatest();
        })
        .catch(() => {});
    } else if (wasBrowsing) {
      followLatest = true;
      selChip.set(null);
      void aiPause(24)
        .then(() => {
          if (historyKey() === "") stickToLatest();
        })
        .catch(() => {});
    }
  });

  effect(() => {
    const sid = ai.sessionId();
    if (sid === lastSessionId) return;
    lastSessionId = sid;
    sessionsOpen.set(false);
    sessionQuery.set("");
    pickerOpen.set(false);
    pickerQuery.set("");
  });

  const sortedConversations = () => conversations().slice().sort((a, b) => b.updatedAt - a.updatedAt);
  const filteredConversations = () => {
    const q = sessionQuery().trim().toLowerCase();
    const list = sortedConversations();
    if (q === "") return list;
    return list.filter((c) => c.title.toLowerCase().includes(q));
  };
  const closeSessions = () => {
    sessionsOpen.set(false);
    sessionQuery.set("");
    sessionLimit.set(8);
  };
  const modelLabel = () => {
    const sel = resolveChatSelection(config(), st().chatProvider, st().chatModel);
    if (!sel) return config().providers.length > 0 ? "选择模型" : "未配置供应商";
    return sel.provider.models.find((m) => m.id === sel.model)?.name || sel.model;
  };
  const hasModels = () => config().providers.some((p) => p.models.length > 0);
  const closePicker = () => {
    pickerOpen.set(false);
    pickerQuery.set("");
  };
  const pickerProviders = () => {
    const q = pickerQuery().trim().toLowerCase();
    const list = config().providers;
    if (!q) return list;
    const out: AIProviderData[] = [];
    for (const p of list) {
      const provHit = providerLabel(p).toLowerCase().includes(q);
      const models = provHit
        ? p.models
        : p.models.filter((m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
      if (models.length > 0) out.push({ ...p, models });
    }
    return out;
  };
  const canSend = () => !!ai.sessionId() && !!tabId() && !st().busy && ai.input().trim() !== "";
  const submitMessage = () => {
    if (!canSend()) return;
    followLatest = true;
    stickToLatest();
    focusComposer();
    void ai.send();
  };
  const createConversation = () => {
    ai.newConversation();
    closeSessions();
    focusComposer();
  };
  const switchConversation = (id: string) => {
    ai.switchConversation(id);
    closeSessions();
    focusComposer();
  };

  const panelEnter = enterStyle({ scale: 0.985, x: 8 });

  return (
    <View
      testID="ai-panel"
      style={[
        {
          position: "relative",
          width: "100%",
          flexShrink: 0,
          height: "100%",
          backgroundColor: C.bgSidebar,
          borderLeftWidth: 1,
          borderLeftColor: C.border,
          flexDirection: "column",
          overflow: "hidden",
        },
        panelEnter(),
      ]}
    >
      {/* 头部：AI 助手 + 历史按钮 + 新建按钮（不显示当前对话名称） */}
      <WorkspaceBar
        style={{
          position: "relative",
          zIndex: 6,
          gap: 8,
          paddingLeft: 14,
          paddingRight: 8,
        }}
      >
        <WorkspaceTitle label="AI 助手" />
        <View style={{ flexGrow: 1, minWidth: 4 }} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <UiButton
            testID="ai-session-btn"
            label="历史"
            accessibilityLabel="历史对话"
            icon="clock"
            variant="ghost"
            size="compact"
            active={sessionsOpen}
            onPress={() => {
              if (sessionsOpen()) {
                closeSessions();
              } else {
                sessionQuery.set("");
                sessionLimit.set(8);
                sessionsOpen.set(true);
                closePicker();
              }
            }}
          />
          <UiIconButton
            testID="ai-session-new"
            label="新建对话"
            icon="plus"
            size={M.toolbarControlH}
            iconSize={14}
            radius={R.md}
            onPress={createConversation}
          />
          <UiIconButton
            testID="ai-panel-close"
            label="收起 AI 助手"
            icon="panel-right-close"
            size={M.toolbarControlH}
            iconSize={14}
            radius={R.md}
            onPress={() => ai.setPanelOpen(false)}
          />
        </View>

        {sessionsOpen() ? (
          <View
            testID="ai-session-menu"
            accessibilityLabel="AI 历史对话"
            style={{
              position: "absolute",
              top: 36,
              left: 8,
              right: 8,
              zIndex: 60,
              padding: 5,
              borderRadius: R.xl,
              backgroundColor: C.bgOverlay,
              borderWidth: 1,
              borderColor: C.border,
              boxShadow: shadowMenu(),
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 10, paddingRight: 4, paddingTop: 5, paddingBottom: 5 }}>
              <Text style={{ fontFamily: FONT_UI, fontSize: 11, fontWeight: 600, lineHeight: 16, color: C.textSecondary }}>历史对话</Text>
              <Text testID="ai-session-count" style={{ marginLeft: "auto", fontFamily: FONT_UI, fontSize: FS.xs, fontWeight: 400, lineHeight: 15, color: C.textFaint }}>
                {`${conversations().length} 个对话`}
              </Text>
              <PopNewButton onPress={createConversation} />
            </View>
            <View style={{ paddingLeft: 4, paddingRight: 4, paddingTop: 2, paddingBottom: 6 }}>
              <FieldBox height={FIELD_H - 6} style={{ paddingLeft: 8, paddingRight: sessionQuery() !== "" ? 4 : 8 }}>
                <View style={{ width: 12, height: 12, marginRight: 6 }}>
                  <Icon name="search" size={12} color={C.textMuted} />
                </View>
                <Input
                  testID="ai-session-search"
                  autoFocus={true}
                  value={sessionQuery()}
                  placeholder="搜索对话名称…"
                  onChange={(e) => {
                    sessionQuery.set(e.value);
                    sessionLimit.set(8);
                  }}
                  style={{ ...INPUT_TEXT(), height: 20, fontSize: 12 }}
                />
                {sessionQuery() !== "" ? (
                  <UiIconButton
                    testID="ai-session-search-clear"
                    label="清空搜索"
                    icon="x"
                    size={22}
                    iconSize={12}
                    radius={R.sm}
                    onPress={() => {
                      sessionQuery.set("");
                      sessionLimit.set(8);
                    }}
                  />
                ) : null}
              </FieldBox>
            </View>
            <Scroll testID="ai-session-list" scrollbar={scrollTheme()} style={{ marginTop: 2, maxHeight: 252, backgroundColor: "transparent" }}>
              <View style={{ flexDirection: "column", gap: 1, paddingBottom: 4 }}>
                {conversations().length === 0 ? (
                  <Text testID="ai-session-empty" style={{ padding: 12, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted }}>
                    暂无历史对话
                  </Text>
                ) : filteredConversations().length === 0 ? (
                  <Text testID="ai-session-no-match" style={{ padding: 12, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted }}>
                    没有匹配的对话
                  </Text>
                ) : (
                  <Each of={filteredConversations().slice(0, sessionLimit())} key={(c) => c.id}>
                    {(item, index) => {
                      const conv = () => item();
                      return (
                        <ConversationRow
                          item={conv}
                          position={index}
                          active={() => conv().id === activeCid()}
                          ai={ai}
                          onPick={() => switchConversation(conv().id)}
                        />
                      );
                    }}
                  </Each>
                )}
                {filteredConversations().length > sessionLimit() ? (
                  <View
                    testID="ai-session-load-more"
                    accessibilityLabel="加载更多历史对话"
                    onPress={() => sessionLimit.set(sessionLimit() + 8)}
                    style={{
                      height: 28,
                      marginTop: 2,
                      marginLeft: 4,
                      marginRight: 4,
                      borderRadius: R.sm,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: C.bgHover,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textSecondary }}>
                      {`加载更多（还有 ${filteredConversations().length - sessionLimit()} 个）`}
                    </Text>
                  </View>
                ) : null}
              </View>
            </Scroll>
          </View>
        ) : null}
      </WorkspaceBar>

      {/* 对话区 / 空状态 */}
      {entries().length === 0 ? (
        <View
          testID="ai-ready"
          style={{
            flexGrow: 1,
            minHeight: 0,
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
            paddingLeft: 18,
            paddingRight: 18,
            paddingBottom: 26,
          }}
        >
          <View style={{ width: "100%", alignItems: "center", flexDirection: "column" }}>
            <EmptyHeading
              icon="sparkles"
              title="开始新的对话"
              description="向 AI 提问，检查日志、诊断故障或起草维护命令。"
              descriptionTestID="ai-empty"
            />
            <View style={{ width: "100%", maxWidth: 306, marginTop: 22 }}>
              <SectionLabel label="试试这样问" style={{ marginBottom: 8, paddingLeft: 2 }} />
              <View style={{ flexDirection: "column", gap: 6 }}>
                {AI_STARTERS.map((s) => (
                  <SuggestionCard
                    testID={s.testID}
                    title={s.title}
                    desc={s.desc}
                    icon={s.icon}
                    prompt={s.prompt}
                    onPick={(text) => {
                      ai.setInput(text);
                      focusComposer();
                    }}
                  />
                ))}
              </View>
            </View>
          </View>
        </View>
      ) : (
        <View style={{ position: "relative", flexGrow: 1, minHeight: 0, flexDirection: "column" }}>
          <Scroll
            testID="ai-conversation-scroll"
            scrollbar={scrollTheme()}
            ref={(node) => {
              conversationNode = node;
            }}
            onScroll={(e) => {
              scrollOffsetY = e.offset.y;
              viewportHeight = e.size.height;
              const gap = e.contentSize.height - (e.offset.y + e.size.height);
              followLatest = !windowInfo().browsing && gap <= 48;
            }}
            style={{ flexGrow: 1, minHeight: 0, alignSelf: "stretch", backgroundColor: "transparent" }}
          >
            <View
              testID="ai-conversation-content"
              selectable={true}
              onTextSelection={(sel) => {
                if (sel.text !== "") {
                  if (!selBlurred) {
                    selBlurred = true;
                    if (inputNode) inputNode.blur();
                  }
                  cancelSelHide();
                  const box = sel.bounds;
                  const caret = sel.focusBounds;
                  const width = contentWidth();
                  const chipW = 72;
                  const rawX = (caret ? caret.origin.x : box.origin.x) - 10;
                  const maxX = Math.max(8, width - chipW - 8);
                  const x = Math.max(8, Math.min(rawX, maxX));
                  const aboveY = caret ? caret.origin.y - 32 : box.origin.y - 32;
                  const belowY = (caret ? caret.origin.y + caret.size.height : box.origin.y + box.size.height) + 8;
                  let y = aboveY;
                  if (viewportHeight > 0) {
                    const topLimit = scrollOffsetY + 4;
                    const bottomLimit = Math.max(topLimit, scrollOffsetY + viewportHeight - 30);
                    if (y < topLimit) y = Math.min(belowY, bottomLimit);
                    y = Math.max(topLimit, Math.min(y, bottomLimit));
                  } else if (y < 4) {
                    y = belowY;
                  }
                  pendingSel = { text: sel.text, x, y: y - scrollOffsetY };
                  if (selChip() !== null) selChip.set(null);
                  cancelSettle();
                  settleTimer = setTimeout(showSelChip, 160);
                } else {
                  pendingSel = null;
                  selBlurred = false;
                  cancelSettle();
                  hideSelSoon();
                }
              }}
              onLayout={({ bounds }) => {
                contentWidth.set(bounds.size.width);
                if (followLatest) stickToLatest();
              }}
              style={
                {
                  paddingLeft: 12,
                  paddingRight: 12,
                  paddingTop: 10,
                  paddingBottom: 10,
                  flexDirection: "column",
                  selectionColor: C.accentLine,
                } as any
              }
            >
              {windowInfo().browsing ? (
                <View testID="ai-history-status" style={{ alignItems: "center", paddingBottom: 8, flexShrink: 0 }}>
                  <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textMuted }}>
                    {`正在查看历史消息（第 ${windowInfo().start + 1}–${windowInfo().end} 条 / 共 ${windowInfo().total} 条）`}
                  </Text>
                </View>
              ) : null}
              {windowInfo().start > 0 ? (
                <View
                  testID="ai-load-older"
                  accessibilityLabel="加载更早消息"
                  onPress={() => ai.loadOlder()}
                  style={{
                    height: 28,
                    marginBottom: 8,
                    borderRadius: R.sm,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: C.bgHover,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textSecondary }}>
                    {`加载更早消息（还有 ${windowInfo().start} 条）`}
                  </Text>
                </View>
              ) : null}
              <Each of={entries()} key={(e) => `${activeCid()}:${e.id}`}>
                {(entry) => {
                  const item = () => entry();
                  return (
                    <AIEntryView
                      entry={item}
                      onToggle={(id) => ai.toggleEntry(id)}
                      onConfirm={(allow) => ai.resolveConfirm(allow)}
                    />
                  );
                }}
              </Each>
              {windowInfo().browsing ? (
                <View
                  testID="ai-history-actions"
                  style={{ marginTop: 8, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, flexShrink: 0 }}
                >
                  {windowInfo().start === 0 ? (
                    <Text testID="ai-history-earliest" style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textFaint }}>
                      已到最早消息
                    </Text>
                  ) : null}
                  <View
                    testID="ai-back-to-latest"
                    accessibilityLabel="回到最新对话"
                    onPress={() => ai.backToLatest()}
                    style={{
                      height: 28,
                      paddingLeft: 12,
                      paddingRight: 12,
                      borderRadius: R.sm,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: C.bgHover,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textSecondary }}>
                      回到最新对话
                    </Text>
                  </View>
                </View>
              ) : null}
            </View>
          </Scroll>
          {selChip() ? (
            <View
              testID="ai-selection-copy"
              accessibilityLabel="复制选中内容"
              onPressDown={() => {
                chipHeld = true;
                cancelSelHide();
                if (chipHoldTimer !== null) clearTimeout(chipHoldTimer);
                chipHoldTimer = setTimeout(() => {
                  chipHoldTimer = null;
                  chipHeld = false;
                  hideSelSoon();
                }, 1500);
              }}
              onPressUp={() => {
                endChipHold();
                cancelSelHide();
              }}
              onPress={copySelection}
              onMouseEnter={() => hoverSelChip.set(true)}
              onMouseLeave={() => {
                hoverSelChip.set(false);
                endChipHold();
                if (pendingSel === null) hideSelSoon();
              }}
              style={{
                position: "absolute",
                left: selChip()!.x,
                top: selChip()!.y,
                zIndex: 30,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                height: 26,
                paddingLeft: 8,
                paddingRight: 9,
                borderRadius: R.md,
                backgroundColor: hoverSelChip() ? C.bgSelected : C.bgOverlay,
                borderWidth: 1,
                borderColor: C.border,
                boxShadow: shadowMenu(),
                userSelect: "none",
                cursor: "pointer",
              }}
            >
              <Icon name="copy" size={12} />
              <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 15, color: C.text }}>复制</Text>
            </View>
          ) : null}
        </View>
      )}

      {/* 输入区：执行模式 + 模型 + 发送（shadcn 卡片式输入框） */}
      <View style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 12, flexShrink: 0 }}>
        <View
          style={{
            backgroundColor: C.bgCard,
            borderWidth: 1,
            borderColor: C.border,
            borderRadius: R.xl,
            boxShadow: shadowXs(),
            paddingLeft: 12,
            paddingRight: 10,
            paddingTop: 10,
            paddingBottom: 9,
            flexDirection: "column",
            transitionProperty: "border-color, box-shadow",
            transitionDuration: motion(),
            transitionTimingFunction: EASE,
          }}
          focusWithinStyle={fieldFocusStyle()}
        >
          <View style={{ height: composerHeight(), flexDirection: "row", alignItems: "flex-start" }}>
            <Input
              testID="ai-input"
              ref={(node) => {
                inputNode = node;
              }}
              multiline={true}
              returnKeyType="send"
              submitBehavior="submit"
              value={ai.input()}
              placeholder="向 AI 提问… (Enter 发送)"
              onChange={(e) => ai.setInput(e.value)}
              onSubmit={() => submitMessage()}
              onContentSizeChange={(e) => resizeComposer(e.size.height)}
              style={{
                ...INPUT_TEXT(),
                height: composerHeight(),
                fontSize: 13,
                lineHeight: 20,
                paddingTop: 1,
              }}
            />
          </View>
          <View style={{ marginTop: 5, flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Select
              testID="ai-execution-mode"
              accessibilityLabel="当前对话执行模式"
              options={AI_EXECUTION_MODES.map((m) => ({
                value: m.value,
                label: m.label,
                testID: `ai-execution-mode-option-${m.value}`,
              }))}
              value={ai.executionMode()}
              onChange={({ value }) => ai.setExecutionMode(normalizeExecutionMode(value))}
              style={{ height: M.toolbarControlH, width: 104, flexShrink: 0 }}
            />
            <View style={{ flexGrow: 1, minWidth: 4 }} />
            <View
              testID="ai-model-picker-btn"
              onPress={() => {
                if (pickerOpen()) closePicker();
                else {
                  pickerQuery.set("");
                  pickerOpen.set(true);
                }
              }}
              onMouseEnter={() => hoverPicker.set(true)}
              onMouseLeave={() => hoverPicker.set(false)}
              style={{
                height: M.toolbarControlH,
                paddingLeft: 9,
                paddingRight: 7,
                borderRadius: R.control,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: hoverPicker() || pickerOpen() ? C.secondaryHover : C.secondaryBg,
                borderWidth: 1,
                borderColor: pickerOpen() ? C.borderStrong : C.border,
                cursor: "pointer",
                transitionProperty: "background-color, border-color",
                transitionDuration: motion(),
                transitionTimingFunction: EASE,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              <Text
                testID="ai-model-label"
                style={{
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                  fontFamily: FONT_MONO,
                  fontSize: FS.sm,
                  fontWeight: 500,
                  lineHeight: 16,
                  color: hoverPicker() || pickerOpen() ? C.text : C.textSecondary,
                  flexShrink: 1,
                  minWidth: 0,
                }}
              >
                {modelLabel()}
              </Text>
              <Icon
                name={pickerOpen() ? "chevron-up" : "chevron-down"}
                size={12}
                color={hoverPicker() || pickerOpen() ? C.text : C.textMuted}
              />
            </View>
            <View
              testID={st().busy ? "ai-stop" : "ai-send"}
              accessibilityLabel={st().busy ? "停止" : "发送"}
              onPress={() => {
                if (st().busy) ai.stop();
                else submitMessage();
              }}
              onMouseEnter={() => hoverSend.set(true)}
              onMouseLeave={() => hoverSend.set(false)}
              style={{
                width: 32,
                height: 32,
                borderRadius: R.md,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: st().busy
                  ? hoverSend()
                    ? C.dangerSolidHover
                    : C.dangerSolid
                  : canSend() && hoverSend()
                    ? C.accentHover
                    : C.accent,
                opacity: st().busy || canSend() ? 1 : 0.32,
                flexShrink: 0,
                boxShadow: st().busy || canSend() ? shadowXs() : [],
                cursor: st().busy || canSend() ? "pointer" : "default",
                transitionProperty: "background-color, box-shadow",
                transitionDuration: motion(),
                transitionTimingFunction: EASE,
              }}
            >
              <Icon
                name={st().busy ? "square" : "arrow-up"}
                size={st().busy ? 10 : 15}
                color={st().busy ? C.dangerText : C.textOnAccent}
              />
            </View>
          </View>
        </View>
      </View>

      {/* 底部统计栏：仅显示轮次统计、Token、上下文；不显示生成状态文字，空对话仅保留空白占位 */}
      <StatusBar testID="ai-statusbar" style={{ gap: 6, paddingLeft: 10, paddingRight: 10 }}>
        <If when={showStats()}>
          {() => (
          <>
            <StatsPill
              turns={turnsCount}
              steps={stepsCount}
              tokPerSec={() => usage().tokPerSec}
              active={() => popActive() === "stats"}
              onEnter={() => hoverPopover("stats")}
              onLeave={() => leavePopover("stats")}
              onToggle={() => togglePopover("stats")}
            />
            <TokenPill
              usage={usage}
              active={() => popActive() === "tokens"}
              onEnter={() => hoverPopover("tokens")}
              onLeave={() => leavePopover("tokens")}
              onToggle={() => togglePopover("tokens")}
            />
            <ContextPill
              pct={contextPct}
              usage={usage}
              active={() => popActive() === "context"}
              onEnter={() => hoverPopover("context")}
              onLeave={() => leavePopover("context")}
              onToggle={() => togglePopover("context")}
            />
          </>
          )}
        </If>
      </StatusBar>

      {/* 统计详情浮层挂在面板根级定位，避免被 StatusBar/面板的 overflow: hidden 裁切；
          悬停时预览，点击后固定，点击浮层外关闭。 */}
      {showStats() && popPinned() !== null ? (
        <View
          testID="ai-stats-backdrop"
          onPress={closePopovers}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: M.statusH, zIndex: 24 }}
        />
      ) : null}
      {showStats() && popActive() === "stats" ? (
        <StatsPopover turns={turnsCount} steps={stepsCount} tokPerSec={() => usage().tokPerSec} />
      ) : null}
      {showStats() && popActive() === "tokens" ? <TokenPopover usage={usage} /> : null}
      {showStats() && popActive() === "context" ? <ContextPopover pct={contextPct} usage={usage} /> : null}

      {/* click-away layers */}
      {sessionsOpen() ? (
        <View
          testID="ai-session-backdrop"
          onPress={closeSessions}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 5 }}
        />
      ) : null}
      {pickerOpen() ? (
        <View
          testID="ai-picker-backdrop"
          onPress={closePicker}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 55 }}
        />
      ) : null}

      {/* 模型选择浮层：锚定在模型按钮上方（参考静态原型 .mpop） */}
      {pickerOpen() ? (
        <View
          testID="ai-model-picker"
          style={{
            position: "absolute",
            right: 48,
            // Anchored above the model trigger itself, like the prototype's
            // .mpop; the menu may overlap the textarea, as a dropdown should.
            bottom: MODEL_PICKER_BOTTOM,
            width: 210,
            zIndex: 120,
            backgroundColor: C.bgOverlay,
            borderWidth: 1,
            borderColor: C.border,
            borderRadius: R.lg,
            boxShadow: shadowMenu(),
            overflow: "hidden",
            paddingTop: 4,
            paddingBottom: 4,
          }}
        >
          <View style={{ paddingLeft: 6, paddingRight: 6, paddingTop: 4, paddingBottom: 4, flexShrink: 0 }}>
            <FieldBox height={28} style={{ paddingLeft: 8, paddingRight: pickerQuery() !== "" ? 4 : 8 }}>
              <View style={{ width: 12, height: 12, marginRight: 6 }}>
                <Icon name="search" size={12} color={C.textMuted} />
              </View>
              <Input
                testID="ai-picker-search"
                autoFocus={true}
                value={pickerQuery()}
                placeholder="搜索模型…"
                onChange={(e) => pickerQuery.set(e.value)}
                style={{ ...INPUT_TEXT(), height: 20, fontSize: 12 }}
              />
              {pickerQuery() !== "" ? (
                <UiIconButton
                  testID="ai-picker-search-clear"
                  label="清空搜索"
                  icon="x"
                  size={22}
                  iconSize={12}
                  radius={R.sm}
                  onPress={() => pickerQuery.set("")}
                />
              ) : null}
            </FieldBox>
          </View>
          <Scroll style={{ maxHeight: 220, backgroundColor: "transparent" }}>
            {!hasModels() ? (
              <Text testID="ai-picker-empty" style={{ padding: 12, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted }}>
                尚未添加模型。请先在“设置”中探测并选择模型，或手动添加模型。
              </Text>
            ) : pickerProviders().length === 0 ? (
              <Text testID="ai-picker-no-match" style={{ padding: 12, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted }}>
                没有匹配的模型
              </Text>
            ) : null}
            <Each of={pickerProviders()} key={(p) => p.id}>
              {(prov) => {
                const p = () => prov();
                return (
                  <View style={{ flexDirection: "column" }}>
                    {p().models.length > 0 ? (
                      <Text
                        style={{
                          paddingLeft: 10,
                          paddingRight: 8,
                          paddingTop: 6,
                          paddingBottom: 3,
                          fontFamily: FONT_UI,
                          fontSize: 11,
                          fontWeight: 500,
                          lineHeight: 16,
                          letterSpacing: 0.4,
                          color: C.textMuted,
                        }}
                      >
                        {providerLabel(p())}
                      </Text>
                    ) : null}
                    <Each of={p().models} key={(m) => m.id}>
                      {(model) => {
                        const m = () => model();
                        const isCur = () => {
                          const sel = resolveChatSelection(config(), st().chatProvider, st().chatModel);
                          return sel?.provider.id === p().id && sel.model === m().id;
                        };
                        return (
                          <ModelChoiceRow
                            testID={`ai-pick-${uiKey(p().name, "provider")}-${m().id}`}
                            name={m().name}
                            selected={isCur}
                            onPress={() => {
                              ai.selectChatModel(p().id, m().id);
                              closePicker();
                            }}
                          />
                        );
                      }}
                    </Each>
                  </View>
                );
              }}
            </Each>
          </Scroll>
        </View>
      ) : null}
    </View>
  );
}
