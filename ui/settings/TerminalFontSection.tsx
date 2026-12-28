// Settings → 通用: terminal font family and size for the current system only.
// Installed fonts are enumerated by the backend and filtered in the Select's
// search field; the dropdown floats over the page without changing layout
// height. The preference lives in native UI storage and 保存 pushes it to the
// backend so mounted terminals repaint in place without reconnecting SSH.
import { signal, Text, View } from "nsgo";
import { Input } from "nsgo/base";
import { Select } from "nsgo/ui";
import { getTerminalFont, listTerminalFonts, setTerminalFont, terminalFontPlatform } from "xshell";
import { uiKey } from "../data";
import { C, FIELD_H, FONT_UI } from "../theme";
import { FieldBox, INPUT_TEXT } from "../ui";
import { toast } from "../toast";
import {
  DEFAULT_TERMINAL_FONT_PREF,
  normalizeTerminalFont,
  TERMINAL_FONT_DEFAULT_SIZE,
  TERMINAL_FONT_MAX,
  TERMINAL_FONT_MIN,
  type TerminalFontPref,
} from "../terminal/font";
import { Card, Row } from "./cards";

type FontSlot = "windows" | "macos";

interface SystemFontInfo {
  name: string;
  monospace: boolean;
}

// The backend stores one slot per desktop platform; the settings page edits
// only the slot the running system actually uses and never shows a switcher.
// terminalFontPlatform is runtime.GOOS, the same source terminalFont uses.
const currentFontSlot = (goos: string): FontSlot => (goos === "windows" ? "windows" : "macos");

const currentSystemLabel = (goos: string): string => {
  if (goos === "windows") return "Windows";
  if (goos === "darwin") return "macOS";
  if (goos === "linux") return "Linux";
  return goos;
};

function readSystemFonts(): SystemFontInfo[] {
  try {
    const parsed = JSON.parse(String(listTerminalFonts() ?? "[]")) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: SystemFontInfo[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const name = typeof rec.name === "string" ? rec.name.trim() : "";
      if (name === "") continue;
      out.push({ name, monospace: rec.monospace === true });
    }
    // Monospace families first: they suit terminal cells. Within each group
    // keep the backend's alphabetical order.
    return out.sort((a, b) => Number(b.monospace) - Number(a.monospace));
  } catch {
    return [];
  }
}

export function readTerminalFontPref(): TerminalFontPref {
  try {
    return normalizeTerminalFont(JSON.parse(String(getTerminalFont())));
  } catch {
    return DEFAULT_TERMINAL_FONT_PREF;
  }
}

export function TerminalFontSection(props: { registerSave?: (save: () => boolean) => void }) {
  const goos = String(terminalFontPlatform());
  const slot = currentFontSlot(goos);
  const initial = readTerminalFontPref();
  const pref = signal<TerminalFontPref>(initial);
  const familyInput = signal(initial[slot].family);
  const sizeInput = signal(String(initial[slot].size));
  const error = signal("");
  const systemFonts = readSystemFonts();
  // Keep a saved family selectable even when it is no longer installed, so the
  // field never hides the active value behind a placeholder.
  const activeFamily = initial[slot].family.trim();
  const allFonts: SystemFontInfo[] =
    activeFamily !== "" && !systemFonts.some((f) => f.name === activeFamily)
      ? [{ name: activeFamily, monospace: false }, ...systemFonts]
      : systemFonts;
  const fontOptions = allFonts.map((f) => ({
    value: f.name,
    label: f.name,
    group: f.monospace ? "等宽字体" : "其他字体",
    testID: `terminal-font-option-${uiKey(f.name, "font")}`,
  }));

  const save = (): boolean => {
    const family = familyInput().trim();
    const sizeText = sizeInput().trim();
    const size = Number(sizeText);
    if (!/^\d+(\.\d+)?$/.test(sizeText) || !Number.isFinite(size) || size < TERMINAL_FONT_MIN || size > TERMINAL_FONT_MAX) {
      error.set(`字号须为 ${TERMINAL_FONT_MIN} 到 ${TERMINAL_FONT_MAX} 之间的数字。`);
      return false;
    }
    const next: TerminalFontPref = {
      ...pref(),
      [slot]: { family, size },
    };
    try {
      setTerminalFont(JSON.stringify(next));
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
      return false;
    }
    pref.set(normalizeTerminalFont(next));
    familyInput.set(pref()[slot].family);
    sizeInput.set(String(pref()[slot].size));
    error.set("");
    toast.show("终端字体设置已保存", "success");
    return true;
  };

  if (props.registerSave) props.registerSave(save);

  const systemLabel = currentSystemLabel(goos);

  return (
    <View testID="terminal-font-section" style={{ flexDirection: "column" }}>
      <Text style={{ marginTop: 22, marginBottom: 10, fontFamily: FONT_UI, fontSize: 12, fontWeight: 600, lineHeight: 18, color: C.textMuted }}>
        终端字体
      </Text>
      <Card>
        <Row
          label="字体"
          desc={`当前系统（${systemLabel}）终端使用的字体；自动读取系统已安装字体，可输入名称筛选，建议使用等宽字体。仅影响本机终端，不随配置同步。`}
          testID="terminal-font-family-row"
        >
          <Select
            testID="terminal-font-family"
            accessibilityLabel="选择终端字体"
            options={fontOptions}
            value={familyInput()}
            onChange={({ value }) => {
              familyInput.set(value);
              error.set("");
            }}
            placeholder="系统默认等宽字体"
            searchable={true}
            searchPlaceholder="筛选字体…"
            empty={systemFonts.length === 0 ? "未获取到系统已安装字体" : "没有匹配的字体"}
            placement="bottom"
            align="start"
            style={{ height: FIELD_H, width: 240 }}
          />
        </Row>
        <Row
          label="字号"
          desc={`当前系统（${systemLabel}）终端字号（${TERMINAL_FONT_MIN}–${TERMINAL_FONT_MAX} pt），默认 ${TERMINAL_FONT_DEFAULT_SIZE} pt；保存后已打开的终端立即重绘。`}
          last
          testID="terminal-font-size-row"
        >
          <FieldBox height={FIELD_H} width={110}>
            <Input
              testID="terminal-font-size"
              accessibilityLabel="终端字号"
              value={sizeInput()}
              placeholder="14.5"
              onChange={(e) => {
                sizeInput.set(e.value);
                error.set("");
              }}
              style={INPUT_TEXT()}
            />
          </FieldBox>
        </Row>
        {error() !== "" ? (
          <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 10, paddingBottom: 12 }}>
            <Text testID="terminal-font-error" style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.danger }}>
              {error()}
            </Text>
          </View>
        ) : null}
      </Card>
    </View>
  );
}
