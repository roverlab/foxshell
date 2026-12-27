// Modal editor for terminal colour schemes. Creating, copying and editing a
// scheme all happen on a private draft with a live preview; nothing is written
// to the scheme library or the terminal until 「保存方案」 is pressed.
import { Scroll, signal, Text, View } from "nsgo";
import { Input } from "nsgo/base";
import { C, FIELD_H, FONT_MONO, FONT_UI, R } from "../theme";
import { Badge, FieldBox, INPUT_TEXT, UiButton } from "../ui";
import { DialogHeader, ModalFooter, ModalShell } from "../components/Dialog";
import {
  TERMINAL_COLOR_LABELS,
  normalizeHexColor,
  type TerminalScheme,
  type TerminalSchemeData,
} from "../terminal/appearance";
import { TerminalSchemePreview } from "./TerminalSchemePreview";

export interface SchemeEditorRequest {
  mode: "create" | "edit";
  /** Existing custom scheme ID when editing. */
  id?: string;
  /** Scheme the new custom scheme is based on; used for automatic assignment. */
  sourceId?: string;
  heading: string;
  subtitle: string;
  initial: TerminalSchemeData;
}

const BASIC_COLORS: Array<{
  key: "background" | "foreground" | "cursor" | "cursorText" | "selection" | "selectionText";
  label: string;
}> = [
  { key: "background", label: "背景色" },
  { key: "foreground", label: "默认文字" },
  { key: "cursor", label: "光标" },
  { key: "cursorText", label: "光标文字" },
  { key: "selection", label: "选区背景" },
  { key: "selectionText", label: "选区文字" },
];

const FIELD_BOX = { width: "47%", flexGrow: 1, minWidth: 195, flexDirection: "column", gap: 4 } as const;

function ColorInput(props: {
  testID: string;
  label: string;
  value: () => string;
  fallback: string;
  onChange: (raw: string) => void;
  readOnly?: boolean;
}) {
  const raw = () => props.value();
  const invalid = () => normalizeHexColor(raw()) === null;
  const swatch = () => normalizeHexColor(raw()) ?? props.fallback;
  return (
    <View style={FIELD_BOX}>
      <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textSecondary }}>{props.label}</Text>
      <FieldBox
        height={32}
        style={{
          paddingLeft: 8,
          paddingRight: 8,
          borderColor: invalid() ? C.dangerLine : C.border,
          backgroundColor: props.readOnly ? C.secondaryBg : undefined,
        }}
      >
        <View
          style={{
            width: 16,
            height: 16,
            borderRadius: R.sm,
            marginRight: 8,
            flexShrink: 0,
            backgroundColor: swatch(),
            borderWidth: 1,
            borderColor: C.borderStrong,
          }}
        />
        <Input
          testID={props.testID}
          value={raw()}
          readonly={props.readOnly === true}
          onChange={(e) => props.onChange(e.value)}
          style={{
            ...INPUT_TEXT(),
            fontFamily: FONT_MONO,
            fontSize: 12,
            letterSpacing: 0,
            color: props.readOnly ? C.textSecondary : C.text,
          }}
        />
      </FieldBox>
      {invalid() ? (
        <Text testID={`${props.testID}-error`} style={{ fontFamily: FONT_UI, fontSize: 10, lineHeight: 14, color: C.danger }}>
          格式应为 #RRGGBB
        </Text>
      ) : null}
    </View>
  );
}

export function TerminalSchemeDialog(props: {
  request: SchemeEditorRequest;
  onCancel: () => void;
  onSave: (data: TerminalSchemeData) => void;
}) {
  const base: TerminalSchemeData = { ...props.request.initial, palette: [...props.request.initial.palette] };
  const draft = signal<TerminalSchemeData>({ ...base, palette: [...base.palette] });
  const error = signal("");
  const nameInvalid = () => draft().name.trim() === "" || draft().name.trim().length > 60;
  const clearError = () => {
    if (error() !== "") error.set("");
  };
  const patch = (change: Partial<TerminalSchemeData>) => {
    draft.set({ ...draft(), ...change });
    clearError();
  };
  const patchColor = (key: (typeof BASIC_COLORS)[number]["key"], raw: string) => {
    patch({ [key]: raw } as Partial<TerminalSchemeData>);
  };
  const patchANSI = (index: number, raw: string) => {
    const palette = draft().palette.slice();
    palette[index] = raw;
    patch({ palette });
  };

  // The preview always has valid colours: an unfinished field shows the
  // colour the draft started with until it becomes valid again.
  const previewScheme = (): TerminalScheme => {
    const d = draft();
    const safe = (raw: string, fallback: string) => normalizeHexColor(raw) ?? fallback;
    return {
      id: "scheme-editor-preview",
      name: d.name.trim() || base.name,
      builtin: false,
      background: safe(d.background, base.background),
      foreground: safe(d.foreground, base.foreground),
      cursor: safe(d.cursor, base.cursor),
      cursorText: safe(d.cursorText, base.cursorText),
      selection: safe(d.selection, base.selection),
      selectionText: safe(d.selectionText, base.selectionText),
      palette: d.palette.map((c, i) => safe(c, base.palette[i] ?? base.foreground)),
    };
  };

  const validate = (): TerminalSchemeData | null => {
    const d = draft();
    const name = d.name.replace(/[\r\n\t]+/g, " ").trim();
    if (name === "") {
      error.set("请填写方案名称。");
      return null;
    }
    if (name.length > 60) {
      error.set("方案名称不能超过 60 个字符。");
      return null;
    }
    const read = (raw: string, label: string): string | null => {
      const value = normalizeHexColor(raw);
      if (!value) {
        error.set(`${label}格式无效，应为 #RRGGBB。`);
        return null;
      }
      return value;
    };
    const background = read(d.background, "背景色");
    const foreground = read(d.foreground, "默认文字色");
    const cursor = read(d.cursor, "光标色");
    const cursorText = read(d.cursorText, "光标文字色");
    const selection = read(d.selection, "选区背景色");
    const selectionText = read(d.selectionText, "选区文字色");
    if (!background || !foreground || !cursor || !cursorText || !selection || !selectionText) return null;
    const palette: string[] = [];
    for (let i = 0; i < 16; i++) {
      const value = read(d.palette[i] ?? "", `ANSI 颜色「${TERMINAL_COLOR_LABELS[i]}」`);
      if (!value) return null;
      palette.push(value);
    }
    error.set("");
    return { name, background, foreground, cursor, cursorText, selection, selectionText, palette };
  };

  const save = () => {
    const data = validate();
    if (!data) return;
    props.onSave(data);
  };

  return (
    <ModalShell
      testID="terminal-scheme-editor"
      width={780}
      height={650}
      zIndex={540}
      animate={false}
      onEscape={props.onCancel}
    >
      <DialogHeader
        testID="terminal-scheme-editor-title"
        icon="terminal"
        title={props.request.heading}
        subtitle={props.request.subtitle}
        onClose={props.onCancel}
        closeTestID="terminal-scheme-editor-close"
      />
      <View style={{ flexGrow: 1, minHeight: 0, flexDirection: "row" }}>
        <Scroll testID="terminal-scheme-editor-scroll" style={{ flexGrow: 1, minWidth: 0, backgroundColor: "transparent" }}>
          <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 8, paddingBottom: 18, flexDirection: "column", gap: 14 }}>
            <View style={{ flexDirection: "column", gap: 5 }}>
              <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
                方案名称
              </Text>
              <FieldBox height={FIELD_H} style={{ borderColor: nameInvalid() ? C.dangerLine : C.border }}>
                <Input
                  testID="terminal-scheme-name"
                  value={draft().name}
                  placeholder="给自定义方案起个名字，例如 Ocean Theme"
                  onChange={(e) => patch({ name: e.value })}
                  onSubmit={save}
                  style={INPUT_TEXT()}
                />
              </FieldBox>
              {nameInvalid() ? (
                <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.danger }}>
                  名称不能为空，且不能超过 60 个字符
                </Text>
              ) : null}
            </View>

            <View style={{ flexDirection: "column", gap: 8 }}>
              <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
                界面颜色
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {BASIC_COLORS.map((field) => (
                  <ColorInput
                    testID={`terminal-color-${field.key}`}
                    label={field.label}
                    value={() => draft()[field.key]}
                    fallback={base[field.key]}
                    onChange={(raw) => patchColor(field.key, raw)}
                  />
                ))}
              </View>
            </View>

            <View style={{ flexDirection: "column", gap: 8 }}>
              <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
                ANSI 调色板（普通槽位 0–7，加粗/亮色槽位 8–15）
              </Text>
              <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                ls 常用蓝（4）表示目录、绿（2）表示可执行文件、红（1）表示压缩包、青（6）表示链接。颜色使用 #RRGGBB 十六进制格式。
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {TERMINAL_COLOR_LABELS.map((label, i) => (
                  <ColorInput
                    testID={`terminal-color-ansi-${i}`}
                    label={`${i} · ${label}`}
                    value={() => draft().palette[i] ?? ""}
                    fallback={base.palette[i] ?? base.foreground}
                    onChange={(raw) => patchANSI(i, raw)}
                  />
                ))}
              </View>
            </View>
          </View>
        </Scroll>

        <View
          style={{
            width: 264,
            flexShrink: 0,
            borderLeftWidth: 1,
            borderLeftColor: C.borderSoft,
            backgroundColor: C.bgNav,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 14,
            paddingBottom: 16,
            flexDirection: "column",
            gap: 12,
          }}
        >
          <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
            实时预览
          </Text>
          <TerminalSchemePreview scheme={previewScheme} compact={() => true} />
          <View style={{ flexDirection: "column", gap: 6 }}>
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>ANSI 色板</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              {previewScheme().palette.map((color, i) => (
                <View
                  style={{
                    width: 24,
                    height: 18,
                    borderRadius: R.sm,
                    backgroundColor: color,
                    borderWidth: 1,
                    borderColor: C.borderStrong,
                  }}
                />
              ))}
            </View>
          </View>
          <View style={{ height: 1, backgroundColor: C.borderSoft, marginTop: 2 }} />
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 17, color: C.textMuted }}>
            这里只是草稿：修改会先在右侧预览，点击「保存方案」后才会写入方案库并应用到终端。
          </Text>
          <View style={{ flexGrow: 1 }} />
          <Text style={{ fontFamily: FONT_UI, fontSize: 10, lineHeight: 15, color: C.textFaint }}>
            {props.request.mode === "edit" ? "取消不会改动当前方案" : "取消不会新增方案"}
          </Text>
        </View>
      </View>
      <ModalFooter
        hint={
          error() !== "" ? (
            <Text testID="terminal-scheme-editor-error" style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.danger }}>
              {error()}
            </Text>
          ) : (
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
              保存后立即生效并自动记住
            </Text>
          )
        }
      >
        <UiButton testID="terminal-scheme-editor-cancel" label="取消" variant="secondary" onPress={props.onCancel} />
        <UiButton testID="terminal-scheme-editor-save" label="保存方案" variant="primary" onPress={save} />
      </ModalFooter>
    </ModalShell>
  );
}

export interface TerminalSchemeViewerProps {
  scheme: TerminalScheme;
  activeDark: boolean;
  activeLight: boolean;
  onClose: () => void;
  onEdit: (scheme: TerminalScheme) => void;
  onCopy: (scheme: TerminalScheme) => void;
  onCopyJSON: (scheme: TerminalScheme) => void;
  onExport: (scheme: TerminalScheme) => void;
  onDelete: (scheme: TerminalScheme) => void;
}

/**
 * Read-only look at a saved scheme. It shares the editor's modal layout,
 * preview and palette so the library itself can stay a plain list; the
 * custom-scheme actions live here instead of on the settings page.
 */
export function TerminalSchemeViewer(props: TerminalSchemeViewerProps) {
  const s = () => props.scheme;
  const builtin = () => s().builtin;
  const toneLabel = () => (builtin() ? (s().tone === "light" ? "浅色经典" : "深色经典") : "自定义方案");
  const subtitle = () =>
    builtin()
      ? `「${s().name}」是内置${toneLabel()}方案，只读；可复制为自定义方案后修改。`
      : `「${s().name}」是自定义方案，保存在本机；可编辑、复制或导出。`;
  return (
    <ModalShell
      testID="terminal-scheme-viewer"
      width={780}
      height={650}
      zIndex={540}
      animate={false}
      onEscape={props.onClose}
    >
      <DialogHeader
        testID="terminal-scheme-viewer-title"
        icon="terminal"
        title="查看配色方案"
        subtitle={subtitle()}
        onClose={props.onClose}
        closeTestID="terminal-scheme-viewer-close"
      />
      <View style={{ flexGrow: 1, minHeight: 0, flexDirection: "row" }}>
        <Scroll testID="terminal-scheme-viewer-scroll" style={{ flexGrow: 1, minWidth: 0, backgroundColor: "transparent" }}>
          <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 8, paddingBottom: 18, flexDirection: "column", gap: 14 }}>
            <View style={{ flexDirection: "column", gap: 5 }}>
              <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
                方案名称
              </Text>
              <FieldBox height={FIELD_H} style={{ backgroundColor: C.secondaryBg, borderColor: C.borderSoft }}>
                <Input
                  testID="terminal-scheme-name"
                  value={s().name}
                  readonly={true}
                  onChange={() => {}}
                  style={{ ...INPUT_TEXT(), color: C.textSecondary }}
                />
              </FieldBox>
            </View>

            <View style={{ flexDirection: "column", gap: 8 }}>
              <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
                界面颜色
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {BASIC_COLORS.map((field) => (
                  <ColorInput
                    testID={`terminal-color-${field.key}`}
                    label={field.label}
                    value={() => s()[field.key]}
                    fallback={s()[field.key]}
                    readOnly={true}
                    onChange={() => {}}
                  />
                ))}
              </View>
            </View>

            <View style={{ flexDirection: "column", gap: 8 }}>
              <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
                ANSI 调色板（普通槽位 0–7，加粗/亮色槽位 8–15）
              </Text>
              <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                ls 常用蓝（4）表示目录、绿（2）表示可执行文件、红（1）表示压缩包、青（6）表示链接。颜色使用 #RRGGBB 十六进制格式。
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {TERMINAL_COLOR_LABELS.map((label, i) => (
                  <ColorInput
                    testID={`terminal-color-ansi-${i}`}
                    label={`${i} · ${label}`}
                    value={() => s().palette[i] ?? ""}
                    fallback={s().palette[i] ?? s().foreground}
                    readOnly={true}
                    onChange={() => {}}
                  />
                ))}
              </View>
            </View>
          </View>
        </Scroll>

        <View
          style={{
            width: 264,
            flexShrink: 0,
            borderLeftWidth: 1,
            borderLeftColor: C.borderSoft,
            backgroundColor: C.bgNav,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 14,
            paddingBottom: 16,
            flexDirection: "column",
            gap: 12,
          }}
        >
          <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
            配色预览
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
            <Badge label={toneLabel()} tone="neutral" />
            {props.activeDark ? <Badge label="深色使用中" tone="accent" /> : null}
            {props.activeLight ? <Badge label="浅色使用中" tone="info" /> : null}
          </View>
          <TerminalSchemePreview testID="terminal-scheme-viewer-preview" scheme={s} compact={() => true} />
          <View style={{ flexDirection: "column", gap: 6 }}>
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>ANSI 色板</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              {s().palette.map((color) => (
                <View
                  style={{
                    width: 24,
                    height: 18,
                    borderRadius: R.sm,
                    backgroundColor: color,
                    borderWidth: 1,
                    borderColor: C.borderStrong,
                  }}
                />
              ))}
            </View>
          </View>
          <View style={{ height: 1, backgroundColor: C.borderSoft, marginTop: 2 }} />
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 17, color: C.textMuted }}>
            {builtin()
              ? "内置经典方案为只读，不会被修改。可复制为自定义方案后调整颜色并保存。"
              : "这是已保存的自定义方案。点击「编辑方案」修改名称或颜色，保存后立即更新正在使用它的终端。"}
          </Text>
          <View style={{ flexGrow: 1 }} />
          <Text style={{ fontFamily: FONT_UI, fontSize: 10, lineHeight: 15, color: C.textFaint }}>
            {builtin() ? "内置方案 · 只读" : "自定义方案 · 保存在本机"}
          </Text>
        </View>
      </View>
      <ModalFooter
        hint={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
            {!builtin() ? (
              <UiButton
                testID="terminal-scheme-delete"
                label="删除"
                icon="trash"
                size="sm"
                variant="ghost"
                onPress={() => props.onDelete(s())}
              />
            ) : null}
            <Text
              testID="terminal-scheme-viewer-kind"
              style={{ numberOfLines: 1, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}
            >
              {builtin() ? "内置经典方案只读" : "删除后不可恢复"}
            </Text>
          </View>
        }
      >
        <UiButton testID="terminal-scheme-viewer-done" label="关闭" variant="secondary" onPress={props.onClose} />
        <UiButton
          testID="terminal-scheme-copy-json"
          label="复制 JSON"
          icon="copy"
          variant="ghost"
          onPress={() => props.onCopyJSON(s())}
        />
        <UiButton
          testID="terminal-scheme-export"
          label="导出"
          icon="download"
          variant="secondary"
          onPress={() => props.onExport(s())}
        />
        <UiButton
          testID="terminal-scheme-copy"
          label={builtin() ? "复制为自定义" : "复制"}
          icon="copy"
          variant={builtin() ? "primary" : "secondary"}
          onPress={() => props.onCopy(s())}
        />
        {!builtin() ? (
          <UiButton
            testID="terminal-scheme-edit"
            label="编辑方案"
            icon="pencil"
            variant="primary"
            onPress={() => props.onEdit(s())}
          />
        ) : null}
      </ModalFooter>
    </ModalShell>
  );
}
