// AI conversation rendering: status pills, command cards, GFM Markdown
// answers, user/assistant entries, the usage ring and suggestion rows.
import { Canvas, Clipboard, computed, createAnimatedValue, effect, signal, Text, View } from "nsgo";
import type { TextViewStyles } from "nsgo/base";
import { TextView } from "nsgo/base";
import { aiPause } from "xshell";
import { C, cardSurface, EASE, FONT_MONO, FONT_UI, motion, R } from "../theme";
import { Icon, type IconName } from "../icons";
import { Badge, IconTile, UiButton, UiIconButton } from "../ui";
import { toast } from "../toast";
import type { AICommandEntry, AIEntry, AIMessageEntry } from "./model";
import { commandOutputExpanded, commandOutputPreview } from "./commandOutput";
export function UsageRing(props: { pct: () => number; size?: number }) {
  const size = props.size ?? 12;
  const c = size / 2;
  const r = c - 1;
  const end = createAnimatedValue(-Math.PI / 2);
  let lastPct: number | null = null;
  effect(() => {
    const p = Math.max(0, Math.min(1, props.pct()));
    // The AI composer updates the conversation draft on every keystroke. The
    // status bar is rendered from that same conversation, so avoid restarting
    // the ring animation when the committed usage percentage did not change.
    if (lastPct === p) return;
    lastPct = p;
    void end.timing(-Math.PI / 2 + Math.PI * 2 * p, { duration: 240, easing: "easeOut" });
  });
  return (
    <Canvas
      style={{ width: size, height: size, flexShrink: 0 }}
      draw={(cx) => {
        cx.lineWidth = 1.5;
        cx.beginPath();
        cx.arc(c, c, r, 0, Math.PI * 2);
        cx.strokeStyle = C.border;
        cx.stroke();
        cx.beginPath();
        cx.arc(c, c, r, -Math.PI / 2, end, false);
        cx.strokeStyle = C.accent;
        cx.stroke();
      }}
    />
  );
}

function entryStatusLabel(e: AICommandEntry): string {
  switch (e.status) {
    case "awaiting":
      return "等待确认";
    case "running":
      return "执行中";
    case "done":
      return "已完成";
    case "failed":
      return e.exitCode >= 0 ? `失败（退出码 ${e.exitCode}）` : "失败";
    case "denied":
      return "已拒绝";
    case "stopped":
      return "已停止";
  }
}

function entryStatusColor(e: AICommandEntry): string {
  switch (e.status) {
    case "awaiting":
      return C.warn;
    case "running":
      return C.info;
    case "done":
      return C.ok;
    case "failed":
      return C.danger;
    default:
      return C.textMuted;
  }
}

function entryStatusBg(e: AICommandEntry): string {
  switch (e.status) {
    case "awaiting":
      return C.warnSoft;
    case "running":
      return C.infoSoft;
    case "done":
      return C.okSoft;
    case "failed":
      return C.dangerSoft;
    default:
      return C.bgPanel;
  }
}

function entryBorderColor(e: AICommandEntry): string {
  switch (e.status) {
    case "awaiting":
      return C.warnLine;
    case "running":
      return C.infoLine;
    case "done":
      return C.okLine;
    case "failed":
      return C.dangerLine;
    default:
      return C.border;
  }
}

function AICommandView(props: { entry: () => AICommandEntry; onToggle: () => void; onConfirm: (allow: boolean) => void }) {
  const e = () => props.entry();
  const hover = signal(false);
  const frame = signal(0);
  const outputExpanded = signal(false);
  effect(() => {
    // Every reopening starts from the compact excerpt again.
    if (!e().expanded) outputExpanded.set(false);
  });
  effect(() => {
    if (e().status !== "running") return;
    let alive = true;
    const loop = async () => {
      while (alive) {
        try {
          await aiPause(110);
        } catch (err) {
          return;
        }
        if (!alive) return;
        frame.set(frame() + 1);
      }
    };
    void loop();
    return () => {
      alive = false;
    };
  });
  const spinner = () => {
    const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    return frames[frame() % frames.length];
  };
  const isOpen = () => !!e().expanded;
  const outputExcerpt = () => (outputExpanded() ? commandOutputExpanded(e().output ?? "") : commandOutputPreview(e().output ?? ""));
  const copyOutput = () => {
    const text = e().output ?? "";
    if (text === "") return;
    void Clipboard.writeText(text).then(
      () => toast.show("已复制命令输出"),
      () => toast.show("复制失败", "error"),
    );
  };
  const reasonText = () => {
    if (e().riskReasons.length > 0) return e().riskReasons.join("；");
    return e().status === "denied" ? "已拒绝执行该命令" : "该命令可能修改系统状态，需要确认后执行";
  };

  // Commands awaiting confirmation and rejected commands render as a
  // warm-tinted callout with the command inline.
  if (e().status === "awaiting" || e().status === "denied") {
    const rejected = e().status === "denied";
    return (
      <View
        testID={`ai-cmd-${e().id}`}
          style={{
            marginBottom: 12,
            backgroundColor: rejected ? cardSurface() : C.warnSoft,
            borderWidth: 1,
            borderColor: rejected ? C.borderSoft : C.warnLine,
            borderRadius: R.xl,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 10,
          paddingBottom: 10,
          flexDirection: "column",
        }}
      >
        <View
          testID="ai-cmd-toggle"
          onPress={() => {
            if (!rejected) return;
            props.onToggle();
          }}
          style={{ flexDirection: "row", alignItems: "center", marginBottom: 6 }}
        >
          {rejected ? (
            <View style={{ width: 14, height: 14, marginRight: 7, alignItems: "center", justifyContent: "center" }}>
              <Icon name="x" size={12} />
            </View>
          ) : (
            <View style={{ width: 14, height: 14, marginRight: 7 }}>
              <Icon name="shield-alert" size={14} />
            </View>
          )}
          <Text
            style={{
              fontFamily: FONT_UI,
              fontSize: 12,
              fontWeight: 600,
              lineHeight: 16,
              color: rejected ? C.textMuted : C.warn,
            }}
          >
            {rejected ? "已取消执行" : "需要确认"}
          </Text>
        </View>
        <Text
          style={{
            marginBottom: 8,
            fontFamily: FONT_UI,
            fontSize: 12,
            lineHeight: 18,
            color: rejected ? C.textMuted : C.textSecondary,
          }}
        >
          {reasonText()}
        </Text>
        {e().host || e().cwd ? (
          <Text
            testID="ai-cmd-context"
            style={{
              marginBottom: 8,
              fontFamily: FONT_MONO,
              fontSize: 11,
              lineHeight: 16,
              color: rejected ? C.textMuted : C.textSecondary,
            }}
          >
            {[e().host ? `主机：${e().host}` : "", e().cwd ? `目录：${e().cwd}` : ""].filter(Boolean).join("  ·  ")}
          </Text>
        ) : null}
        <View
          style={{
            marginBottom: rejected ? 0 : 10,
            backgroundColor: C.bgSunken,
            borderWidth: 1,
            borderColor: C.border,
            borderRadius: R.md,
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 8,
            paddingBottom: 8,
          }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 19, letterSpacing: -0.1, color: C.text }}>
            {"$ " + e().command}
          </Text>
        </View>
        {rejected ? (
          <View
            testID={`ai-cmd-status-${e().id}`}
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginTop: 8,
              paddingTop: 8,
              borderTopWidth: 1,
              borderTopColor: C.border,
            }}
          >
            <View style={{ width: 12, height: 12, marginRight: 6, alignItems: "center", justifyContent: "center" }}>
              <Icon name="x" size={11} />
            </View>
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
              已拒绝 · 命令未执行
            </Text>
          </View>
        ) : (
          <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 8 }}>
            <UiButton testID="ai-confirm-cancel" label="取消" variant="ghost" size="sm" onPress={() => props.onConfirm(false)} />
            <UiButton testID="ai-confirm-ok" label="允许执行" variant="primary" size="sm" onPress={() => props.onConfirm(true)} />
          </View>
        )}
      </View>
    );
  }

  const cancelled = e().status === "stopped";
  return (
    <View
      testID={`ai-cmd-${e().id}`}
      style={{
        marginBottom: 12,
        backgroundColor: cardSurface(),
        borderWidth: 1,
        borderColor: e().status === "running" ? C.border : C.borderSoft,
        borderRadius: R.xl,
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <View
        onMouseEnter={() => hover.set(true)}
        onMouseLeave={() => hover.set(false)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: 10,
          paddingRight: 8,
          paddingTop: 8,
          paddingBottom: 8,
          minWidth: 0,
        }}
      >
        <View style={{ width: 14, height: 14, marginRight: 8, alignItems: "center", justifyContent: "center" }}>
          <Icon name="square-terminal" size={13} />
        </View>
        {/* 命令文本本身不再放在可按压容器里：Windows 上任何 onPress 祖先都会
            在命中测试时吞掉按压，拖选文字就无法开始。展开/收起改由状态徽标和
            右侧箭头触发。 */}
        <Text
          style={{
            // Collapsed cards stay on one quiet line; expanding a card gives
            // its command enough lines to be read in full beside the status.
            numberOfLines: isOpen() ? 3 : 1,
            textOverflow: "ellipsis",
            flexGrow: 1,
            minWidth: 0,
            fontFamily: FONT_MONO,
            fontSize: 12,
            lineHeight: 18,
            letterSpacing: -0.1,
            color: C.text,
          }}
        >
          {"$ " + e().command}
        </Text>
        <View
          onPress={props.onToggle}
          style={{
            marginLeft: 8,
            height: 20,
            paddingLeft: 7,
            paddingRight: 7,
            borderRadius: R.md,
            borderWidth: 1,
            borderColor: entryBorderColor(e()),
            backgroundColor: entryStatusBg(e()),
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Text
            testID={`ai-cmd-status-${e().id}`}
            style={{
              fontFamily: FONT_UI,
              fontSize: 11,
              fontWeight: 600,
              lineHeight: 14,
              letterSpacing: 0.1,
              color: entryStatusColor(e()),
            }}
          >
            {(e().status === "running" ? spinner() + " " : "") + entryStatusLabel(e())}
          </Text>
        </View>
        <View
          testID="ai-cmd-toggle"
          accessibilityLabel={isOpen() ? "收起命令详情" : "展开命令详情"}
          onPress={props.onToggle}
          style={{
            width: 22,
            height: 22,
            marginLeft: 2,
            borderRadius: R.sm,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: hover() ? C.bgActive : "transparent",
            transform: [{ rotate: isOpen() ? "0deg" : "-90deg" }],
          }}
        >
          <Icon name="chevron-down" size={12} />
        </View>
      </View>
      {isOpen() ? (
        <View
          testID={`ai-cmd-body-${e().id}`}
          style={{ paddingLeft: 8, paddingRight: 8, paddingBottom: 8, flexDirection: "column" }}
        >
          {e().output ? (
            <View
              style={{
                backgroundColor: C.bgSunken,
                borderWidth: 1,
                borderColor: C.border,
                borderRadius: R.md,
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 8,
                paddingBottom: 8,
              }}
            >
              {/* 不要在这里再套一层可滚动的 Scroll：Windows 的文字选区命中测试使用
                  Text 的完整排版框，不会按内层 Scroll 的视口裁剪，超出的输出排版框
                  会盖住命令卡片下方的回复，拖选下面的文字时就会选中命令输出。
                  输出只渲染实际显示的短片段，超出部分由下方按钮展开或复制。 */}
              <Text
                testID={`ai-cmd-output-${e().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 12,
                  lineHeight: 19,
                  letterSpacing: -0.1,
                  color: C.textBody,
                }}
              >
                {outputExcerpt().text + (outputExcerpt().truncated ? "…" : "")}
              </Text>
              {outputExpanded() && outputExcerpt().truncated ? (
                <Text
                  testID={`ai-cmd-output-note-${e().id}`}
                  style={{
                    marginTop: 4,
                    fontFamily: FONT_UI,
                    fontSize: 11,
                    lineHeight: 16,
                    color: C.textMuted,
                  }}
                >
                  {outputExcerpt().omittedLines > 0
                    ? `仅显示前 ${outputExcerpt().shownLines} 行（共 ${outputExcerpt().totalLines} 行），复制输出可获取完整内容。`
                    : "当前行内容过长，仅显示其中一部分，复制输出可获取完整内容。"}
                </Text>
              ) : null}
            </View>
          ) : (
            <Text style={{ paddingLeft: 4, paddingTop: 4, fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.textMuted }}>
              {e().status === "running" ? "等待命令输出…" : "（无输出）"}
            </Text>
          )}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginTop: 6,
              paddingLeft: 3,
              minHeight: 24,
            }}
          >
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
              {cancelled ? "已停止执行" : e().exitCode >= 0 ? `退出码 ${e().exitCode}` : "—"}
            </Text>
            <View style={{ flexGrow: 1, minWidth: 8 }} />
            {e().output ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                <UiButton
                  testID={`ai-cmd-copy-output-${e().id}`}
                  label="复制输出"
                  accessibilityLabel="复制完整命令输出"
                  icon="copy"
                  variant="ghost"
                  size="xs"
                  onPress={copyOutput}
                />
                {commandOutputPreview(e().output ?? "").truncated || outputExpanded() ? (
                  <UiButton
                    testID={`ai-cmd-toggle-output-${e().id}`}
                    label={outputExpanded() ? "收起输出" : `展开输出（${commandOutputPreview(e().output ?? "").totalLines} 行）`}
                    variant="ghost"
                    size="xs"
                    onPress={() => outputExpanded.set(!outputExpanded())}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

// AI 回复按 GFM Markdown 渲染：标题、列表、表格、代码块、引用、链接等。
// 颜色、间距与字号跟随 AI 面板的深色主题。
const AI_MARKDOWN_STYLES = computed<TextViewStyles>((): TextViewStyles => ({
  root: { fontFamily: FONT_UI, fontSize: 13, lineHeight: 21, color: C.textBody, gap: 8, selectionColor: C.accentLine },
  paragraph: {},
  heading: { fontWeight: 600, color: C.text, marginTop: 6, marginBottom: 0 },
  heading1: { fontSize: 20, lineHeight: 26 },
  heading2: { fontSize: 15, lineHeight: 21 },
  heading3: { fontSize: 13, lineHeight: 20 },
  heading4: { fontSize: 13, lineHeight: 20 },
  heading5: { fontSize: 12, lineHeight: 18 },
  heading6: { fontSize: 12, lineHeight: 18, color: C.textSecondary },
  strong: { fontWeight: 600, color: C.text },
  emphasis: { fontStyle: "italic" },
  strikethrough: { textDecorationLine: "line-through", color: C.textMuted },
  link: { color: C.link, textDecorationLine: "underline", textDecorationColor: C.accentLine },
  code: {
    fontFamily: FONT_MONO,
    fontSize: 11,
    color: C.text,
    backgroundColor: C.secondaryBg,
    borderRadius: R.sm,
    backgroundInsetTop: 1,
    backgroundInsetBottom: 1,
  },
  codeBlock: {
    backgroundColor: C.bgSunken,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.md,
    overflow: "hidden",
  },
  codeBlockScroll: { paddingTop: 10, paddingBottom: 10, paddingLeft: 12, paddingRight: 12 },
  codeBlockCode: { fontFamily: FONT_MONO, fontSize: 12, lineHeight: 19, color: C.termText },
  blockquote: {
    gap: 4,
    borderLeftWidth: 2,
    borderLeftColor: C.borderStrong,
    paddingLeft: 10,
    color: C.textSecondary,
  },
  list: { gap: 3 },
  listItem: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  listMarker: { color: C.textMuted, minWidth: 12 },
  listItemContent: { flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 3 },
  table: {
    borderWidth: 1,
    borderColor: C.borderSoft,
    borderRadius: R.md,
    overflow: "hidden",
  },
  tableScroll: { backgroundColor: "transparent" },
  tableRow: { borderTopWidth: 1, borderColor: C.borderSoft },
  tableHead: { backgroundColor: C.bgHover, borderTopWidth: 0 },
  tableCell: { paddingLeft: 8, paddingRight: 8, paddingTop: 5, paddingBottom: 5, fontSize: 12, lineHeight: 18 },
  tableHeaderCell: { fontWeight: 600, color: C.textSecondary },
  rule: { height: 1, backgroundColor: C.borderSoft, marginTop: 4, marginBottom: 4 },
  taskMarker: { color: C.textMuted },
  taskMarkerChecked: { color: C.accent },
  taskDone: { color: C.textMuted, textDecorationLine: "line-through" },
}));

function AIMarkdown(props: { text: () => string; streaming: () => boolean; testID: string }) {
  return (
    <TextView
      testID={props.testID}
      markdown={props.text()}
      // 仅生成期间启用流式修复与光标；完成后必须切回普通 Markdown 排版，
      // 否则长回复会停在增量流式布局，底部残留半行旧字形看起来像被遮住。
      options={{ streaming: props.streaming() }}
      styles={AI_MARKDOWN_STYLES()}
      // 不要开启 selectable：Windows 后端在可选择文本的选区路径里会因 releaseCapture
      // 触发 WM_CAPTURECHANGED 取消待发送的按压，导致链接点击无响应。
      links="open"
      tableScroll={false}
      tableScrollbar={false}
      streamingCaret={props.streaming() ? <Text style={{ color: C.accentHover }}>▍</Text> : undefined}
      style={{ alignSelf: "stretch", minWidth: 0 }}
    />
  );
}

export function AIEntryView(props: { entry: () => AIEntry; onToggle: (id: string) => void; onConfirm: (allow: boolean) => void }) {
  const e = () => props.entry();
  const isUser = () => (e() as AIMessageEntry).role === "user";
  const isError = () => !!(e() as AIMessageEntry).error;
  const isStreamingEmpty = () => {
    const msg = e() as AIMessageEntry;
    return !!msg.streaming && msg.content === "";
  };
  const stoppedNote = () => !!(e() as AIMessageEntry).stopped;
  const isStreaming = () => !!(e() as AIMessageEntry).streaming;
  // Only a finished assistant reply offers the whole-answer copy button:
  // questions, errors and stopped mid-way replies keep the transcript clean,
  // and arbitrary text is copied from the selection chip instead.
  const canCopyAnswer = () => !isUser() && !isStreaming() && !isError() && !stoppedNote();
  const copyMessage = () => {
    const text = (e() as AIMessageEntry).content ?? "";
    if (text === "") return;
    void Clipboard.writeText(text).then(
      () => toast.show("已复制回答"),
      () => toast.show("复制失败", "error"),
    );
  };
  return (
    <>
      {e().kind === "message" ? (
        <View
          testID={`ai-msg-${e().id}`}
          style={{
            flexDirection: "column",
            alignItems: isUser() ? "flex-end" : "stretch",
            marginBottom: 14,
            maxWidth: "100%",
          }}
        >
          {isUser() ? (
            <View
              style={{
                maxWidth: "90%",
                paddingLeft: 13,
                paddingRight: 13,
                paddingTop: 9,
                paddingBottom: 9,
                backgroundColor: C.bgSelected,
                borderWidth: 0,
                borderTopLeftRadius: R.xl,
                borderTopRightRadius: R.xl,
                borderBottomRightRadius: R.sm,
                borderBottomLeftRadius: R.xl,
              }}
            >
              <Text
                testID={`ai-msg-text-${e().id}`}
                style={{
                  fontFamily: FONT_UI,
                  fontSize: 13,
                  lineHeight: 20,
                  color: C.text,
                }}
              >
                {(e() as AIMessageEntry).content + ((e() as AIMessageEntry).streaming ? " ▍" : "")}
              </Text>
            </View>
          ) : (
            <>
              {isError() ? (
                <Text
                  testID={`ai-msg-text-${e().id}`}
                  style={{ fontFamily: FONT_UI, fontSize: 13, lineHeight: 21, color: C.danger }}
                >
                  {(e() as AIMessageEntry).content + ((e() as AIMessageEntry).streaming ? " ▍" : "")}
                </Text>
              ) : isStreamingEmpty() ? (
                <Text
                  testID={`ai-msg-text-${e().id}`}
                  style={{ fontFamily: FONT_UI, fontSize: 13, lineHeight: 21, color: C.textBody }}
                >
                  ▍
                </Text>
              ) : (
                <AIMarkdown
                  testID={`ai-msg-text-${e().id}`}
                  text={() => (e() as AIMessageEntry).content}
                  streaming={() => !!(e() as AIMessageEntry).streaming}
                />
              )}
              {stoppedNote() ? (
                <View style={{ flexDirection: "row", alignItems: "center", marginTop: 6 }}>
                  <View style={{ width: 12, height: 12, marginRight: 5, alignItems: "center", justifyContent: "center" }}>
                    <Icon name="info" size={12} />
                  </View>
                  <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                    已停止生成
                  </Text>
                </View>
              ) : null}
            </>
          )}
          {canCopyAnswer() ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                marginTop: 2,
                alignSelf: "flex-start",
              }}
            >
              <UiIconButton
                testID={`ai-copy-${e().id}`}
                label="复制回答"
                icon="copy"
                size={24}
                iconSize={13}
                onPress={copyMessage}
              />
            </View>
          ) : null}
        </View>
      ) : (
        <AICommandView entry={() => e() as AICommandEntry} onToggle={() => props.onToggle(e().id)} onConfirm={props.onConfirm} />
      )}
    </>
  );
}

export function SuggestionCard(props: {
  testID: string;
  title: string;
  desc: string;
  icon: IconName;
  prompt: string;
  onPick: (text: string) => void;
}) {
  const hover = signal(false);
  return (
    <View
      testID={props.testID}
      onPress={() => props.onPick(props.prompt)}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        minHeight: 50,
        paddingLeft: 10,
        paddingRight: 9,
        paddingTop: 8,
        paddingBottom: 8,
        gap: 10,
        flexDirection: "row",
        alignItems: "center",
        borderRadius: R.xl,
        backgroundColor: hover() ? C.bgCardHover : C.bgCard,
        borderWidth: 1,
        borderColor: hover() ? C.borderStrong : C.border,
        boxShadow: [],
        cursor: "pointer",
        transitionProperty: "background-color, border-color, box-shadow",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      <View
        style={{
          width: 30,
          height: 30,
          borderRadius: R.md,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: hover() ? C.bgSelected : C.bgSunken,
          borderWidth: 1,
          borderColor: hover() ? C.borderStrong : C.borderSoft,
          flexShrink: 0,
        }}
      >
        <Icon name={props.icon} size={14} color={hover() ? C.text : C.textSecondary} />
      </View>
      <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 1 }}>
        <Text
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            fontFamily: FONT_UI,
            fontSize: 13,
            fontWeight: 500,
            lineHeight: 17,
            color: C.text,
          }}
        >
          {props.title}
        </Text>
        <Text
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            fontFamily: FONT_UI,
            fontSize: 12,
            lineHeight: 16,
            color: C.textMuted,
          }}
        >
          {props.desc}
        </Text>
      </View>
      <Icon name="chevron-right" size={13} color={hover() ? C.textSecondary : C.textFaint} />
    </View>
  );
}
