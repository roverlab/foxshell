// Terminal font preference shared by Settings → 终端 and the app root. Windows
// and macOS keep separate family/size values, stored in native UI preferences
// (foxshell.terminal.font) and never in the encrypted sync files.
export interface TerminalFontSetting {
  family: string;
  size: number;
}

export interface TerminalFontPref {
  windows: TerminalFontSetting;
  macos: TerminalFontSetting;
}

export const TERMINAL_FONT_MIN = 8;
export const TERMINAL_FONT_MAX = 32;
export const TERMINAL_FONT_DEFAULT_SIZE = 14.5;

export const DEFAULT_TERMINAL_FONT_PREF: TerminalFontPref = {
  windows: { family: "Consolas", size: TERMINAL_FONT_DEFAULT_SIZE },
  macos: { family: "", size: TERMINAL_FONT_DEFAULT_SIZE },
};

export const TERMINAL_FONT_OS_OPTIONS = [
  { value: "windows", label: "Windows", testID: "terminal-font-os-windows" },
  { value: "macos", label: "macOS", testID: "terminal-font-os-macos" },
];

export function normalizeTerminalFont(raw: unknown): TerminalFontPref {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const one = (v: unknown, fallback: TerminalFontSetting): TerminalFontSetting => {
    const item = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    const family = typeof item.family === "string" ? item.family.trim().slice(0, 100) : fallback.family;
    const num = Number(item.size);
    const size =
      item.size === undefined || item.size === null || num === 0
        ? fallback.size
        : Number.isFinite(num) && num >= TERMINAL_FONT_MIN && num <= TERMINAL_FONT_MAX
          ? num
          : fallback.size;
    return { family, size };
  };
  return {
    windows: one(obj.windows, DEFAULT_TERMINAL_FONT_PREF.windows),
    macos: one(obj.macos, DEFAULT_TERMINAL_FONT_PREF.macos),
  };
}
