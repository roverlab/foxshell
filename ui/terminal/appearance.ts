// Terminal appearance schemes are independent of the app's monochrome UI. The dark and
// light appearance slots each pick one scheme from this library; edits,
// duplicates, imports and exports are local appearance preferences stored in
// NSGo Storage (never in synced secret files).
import { effect, signal, Storage } from "nsgo";
import { newUUID } from "xshell";

export interface TerminalScheme {
  id: string;
  name: string;
  builtin: boolean;
  /** Classic built-ins are grouped as dark or light; custom schemes omit it. */
  tone?: "dark" | "light";
  background: string;
  foreground: string;
  cursor: string;
  cursorText: string;
  selection: string;
  selectionText: string;
  /** The 16 colours actually rendered by NSGo, ordinary slots first. */
  palette: string[];
}

export type TerminalSchemeData = Omit<TerminalScheme, "id" | "builtin">;

export const TERMINAL_SCHEME_FORMAT = "foxshell-terminal-scheme";
export const TERMINAL_SCHEME_VERSION = 1;
export const TERMINAL_APPEARANCE_KEY = "foxshell.terminal.appearance";
export const XSHELL_XTERM2_ID = "builtin-xshell-xterm2";
export const LIGHT_DEFAULT_ID = "builtin-github-light";

// Classic Xterm schemes draw SGR-bold foregrounds with their "(bold)" colours while
// NSGo only uses Palette[i] plus a bold font, so the built-in dark scheme
// supplies those bright values in both halves (matching what ls displays).
const XSHELL_XTERM2_PALETTE = [
  "#555555",
  "#ff5555",
  "#55ff55",
  "#fff555",
  "#50beff",
  "#ff55ff",
  "#55ffff",
  "#ffffff",
  "#555555",
  "#ff5555",
  "#55ff55",
  "#fff555",
  "#50beff",
  "#ff55ff",
  "#55ffff",
  "#ffffff",
];

function classic(
  id: string,
  name: string,
  tone: "dark" | "light",
  background: string,
  foreground: string,
  cursor: string,
  cursorText: string,
  selection: string,
  selectionText: string,
  palette: string[],
): TerminalScheme {
  return { id, name, tone, builtin: true, background, foreground, cursor, cursorText, selection, selectionText, palette };
}

// Classic dark schemes. ANSI colours are the canonical values of each theme
// (Gogh / iTerm2-Color-Schemes); Xterm alone carries the classic "(bold)" values
// in both halves because its normal and bold sets are mapped as a pair.
const BUILTINS: TerminalScheme[] = [
  classic(
    XSHELL_XTERM2_ID,
    "Xterm",
    "dark",
    "#000000",
    "#e5e5e5",
    "#00ff00",
    "#000000",
    "#0b375d",
    "#e5e5e5",
    XSHELL_XTERM2_PALETTE,
  ),
  classic(
    "builtin-solarized-dark",
    "Solarized Dark",
    "dark",
    "#002b36",
    "#839496",
    "#839496",
    "#002b36",
    "#073642",
    "#eee8d5",
    [
      "#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198", "#eee8d5",
      "#002b36", "#cb4b16", "#586e75", "#657b83", "#839496", "#6c71c4", "#93a1a1", "#fdf6e3",
    ],
  ),
  classic(
    "builtin-dracula",
    "Dracula",
    "dark",
    "#282a36",
    "#f8f8f2",
    "#f8f8f2",
    "#282a36",
    "#44475a",
    "#f8f8f2",
    [
      "#21222c", "#ff5555", "#50fa7b", "#f1fa8c", "#bd93f9", "#ff79c6", "#8be9fd", "#f8f8f2",
      "#6272a4", "#ff6e6e", "#69ff94", "#ffffa5", "#d6acff", "#ff92df", "#a4ffff", "#ffffff",
    ],
  ),
  classic(
    "builtin-monokai-classic",
    "Monokai Classic",
    "dark",
    "#272822",
    "#fdfff1",
    "#c0c1b5",
    "#272822",
    "#57584f",
    "#fdfff1",
    [
      "#272822", "#f92672", "#a6e22e", "#e6db74", "#fd971f", "#ae81ff", "#66d9ef", "#fdfff1",
      "#6e7066", "#f92672", "#a6e22e", "#e6db74", "#fd971f", "#ae81ff", "#66d9ef", "#fdfff1",
    ],
  ),
  classic(
    "builtin-one-dark",
    "One Dark",
    "dark",
    "#21252b",
    "#abb2bf",
    "#528bff",
    "#21252b",
    "#323844",
    "#d7dae0",
    [
      "#21252b", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf",
      "#767676", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf",
    ],
  ),
  classic(
    "builtin-nord",
    "Nord",
    "dark",
    "#2e3440",
    "#d8dee9",
    "#eceff4",
    "#2e3440",
    "#434c5e",
    "#eceff4",
    [
      "#3b4252", "#bf616a", "#a3be8c", "#ebcb8b", "#81a1c1", "#b48ead", "#88c0d0", "#e5e9f0",
      "#596377", "#bf616a", "#a3be8c", "#ebcb8b", "#81a1c1", "#b48ead", "#8fbcbb", "#eceff4",
    ],
  ),
  classic(
    "builtin-gruvbox-dark",
    "Gruvbox Dark",
    "dark",
    "#282828",
    "#ebdbb2",
    "#ebdbb2",
    "#282828",
    "#665c54",
    "#fbf1c7",
    [
      "#282828", "#cc241d", "#98971a", "#d79921", "#458588", "#b16286", "#689d6a", "#a89984",
      "#928374", "#fb4934", "#b8bb26", "#fabd2f", "#83a598", "#d3869b", "#8ec07c", "#ebdbb2",
    ],
  ),
  // Classic light schemes. GitHub Light is the default for light appearances;
  // all of them keep dark text on a pale canvas.
  classic(
    LIGHT_DEFAULT_ID,
    "GitHub Light",
    "light",
    "#ffffff",
    "#1f2328",
    "#0969da",
    "#ffffff",
    "#b6e3ff",
    "#1f2328",
    [
      "#1f2328", "#cf222e", "#116329", "#4d2d00", "#0969da", "#8250df", "#1b7c83", "#59636e",
      "#393f46", "#a40e26", "#1a7f37", "#633c01", "#218bff", "#a475f9", "#3192aa", "#818b98",
    ],
  ),
  classic(
    "builtin-solarized-light",
    "Solarized Light",
    "light",
    "#fdf6e3",
    "#657b83",
    "#657b83",
    "#fdf6e3",
    "#eee8d5",
    "#073642",
    [
      "#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198", "#eee8d5",
      "#002b36", "#cb4b16", "#586e75", "#657b83", "#839496", "#6c71c4", "#93a1a1", "#fdf6e3",
    ],
  ),
  classic(
    "builtin-one-light",
    "One Light",
    "light",
    "#fafafa",
    "#383a42",
    "#526fff",
    "#ffffff",
    "#d0dffc",
    "#383a42",
    [
      "#000000", "#de3e35", "#3f953a", "#d2b67c", "#2f5af3", "#950095", "#0184bc", "#bbbbbb",
      "#000000", "#de3e35", "#3f953a", "#d2b67c", "#2f5af3", "#a00095", "#0184bc", "#ffffff",
    ],
  ),
  classic(
    "builtin-one-half-light",
    "One Half Light",
    "light",
    "#fafafa",
    "#383a42",
    "#a5b4e5",
    "#383a42",
    "#bfceff",
    "#383a42",
    [
      "#383a42", "#e45649", "#50a14f", "#c18401", "#0184bc", "#a626a4", "#0997b3", "#bababa",
      "#4f525e", "#e06c75", "#98c379", "#d8b36e", "#61afef", "#c678dd", "#56b6c2", "#ffffff",
    ],
  ),
  classic(
    "builtin-tomorrow",
    "Tomorrow",
    "light",
    "#ffffff",
    "#4d4d4c",
    "#4d4d4c",
    "#ffffff",
    "#d6d6d6",
    "#4d4d4c",
    [
      "#000000", "#c82829", "#718c00", "#eab700", "#4271ae", "#8959a8", "#3e999f", "#bfbfbf",
      "#000000", "#c82829", "#718c00", "#eab700", "#4271ae", "#8959a8", "#3e999f", "#ffffff",
    ],
  ),
  classic(
    "builtin-gruvbox-light",
    "Gruvbox Light",
    "light",
    "#fbf1c7",
    "#3c3836",
    "#3c3836",
    "#fbf1c7",
    "#3c3836",
    "#fbf1c7",
    [
      "#fbf1c7", "#cc241d", "#98971a", "#d79921", "#458588", "#b16286", "#689d6a", "#7c6f64",
      "#928374", "#9d0006", "#79740e", "#b57614", "#076678", "#8f3f71", "#427b58", "#3c3836",
    ],
  ),
];

export const TERMINAL_COLOR_LABELS = [
  "黑色",
  "红色",
  "绿色",
  "黄色",
  "蓝色",
  "洋红",
  "青色",
  "白色",
  "亮黑",
  "亮红",
  "亮绿",
  "亮黄",
  "亮蓝",
  "亮洋红",
  "亮青",
  "亮白",
];

/** Accepts #RRGGBB or RRGGBB and returns lowercase #rrggbb, else null. */
export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^#?([0-9a-fA-F]{6})$/.exec(raw.trim());
  return m ? "#" + m[1].toLowerCase() : null;
}

export function isBuiltinScheme(id: string): boolean {
  return BUILTINS.some((s) => s.id === id);
}

function uniqueName(base: string, existing: TerminalScheme[]): string {
  const stem = base.replace(/[\r\n\t]+/g, " ").trim() || "自定义方案";
  if (!existing.some((s) => s.name === stem)) return stem;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${stem} ${i}`;
    if (!existing.some((s) => s.name === candidate)) return candidate;
  }
  return `${stem} ${Date.now()}`;
}

function parseSchemeData(raw: unknown): TerminalSchemeData {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("配色方案内容不完整。");
  const name = typeof o.name === "string" ? o.name.replace(/[\r\n\t]+/g, " ").trim() : "";
  if (!name) throw new Error("配色方案缺少名称。");
  if (name.length > 60) throw new Error("配色方案名称不能超过 60 个字符。");
  const color = (key: string, label: string): string => {
    const value = normalizeHexColor(o[key]);
    if (!value) throw new Error(`${label}格式无效，应为 #RRGGBB。`);
    return value;
  };
  if (!Array.isArray(o.palette) || o.palette.length !== 16) {
    throw new Error("ANSI 调色板需要 16 个颜色。");
  }
  const palette = o.palette.map((item, i) => {
    const value = normalizeHexColor(item);
    if (!value) throw new Error(`ANSI 颜色「${TERMINAL_COLOR_LABELS[i]}」格式无效，应为 #RRGGBB。`);
    return value;
  });
  return {
    name,
    background: color("background", "背景色"),
    foreground: color("foreground", "默认文字色"),
    cursor: color("cursor", "光标色"),
    cursorText: color("cursorText", "光标文字色"),
    selection: color("selection", "选区背景色"),
    selectionText: color("selectionText", "选区文字色"),
    palette,
  };
}

const darkId = signal(XSHELL_XTERM2_ID);
const lightId = signal(LIGHT_DEFAULT_ID);
const custom = signal<TerminalScheme[]>([]);
const ready = signal(false);
let started = false;

function builtinById(id: string): TerminalScheme | undefined {
  return BUILTINS.find((s) => s.id === id);
}

function schemeById(id: string): TerminalScheme | undefined {
  return builtinById(id) ?? custom().find((s) => s.id === id);
}

function darkScheme(): TerminalScheme {
  return schemeById(darkId()) ?? builtinById(XSHELL_XTERM2_ID)!;
}

function lightScheme(): TerminalScheme {
  return schemeById(lightId()) ?? builtinById(LIGHT_DEFAULT_ID)!;
}

function parsedStoredCustom(raw: unknown): TerminalScheme | null {
  try {
    const o = raw as Record<string, unknown> | null;
    if (!o || typeof o !== "object" || Array.isArray(o) || o.builtin === true) return null;
    const data = parseSchemeData(o);
    const rawId = typeof o.id === "string" ? o.id : "";
    const id = rawId.startsWith("custom-") && rawId.length > "custom-".length ? rawId : `custom-${newUUID()}`;
    return { ...data, id, builtin: false };
  } catch {
    return null;
  }
}

export function terminalSchemeToWire(scheme: TerminalScheme): string {
  return JSON.stringify({
    background: scheme.background,
    foreground: scheme.foreground,
    cursor: scheme.cursor,
    cursorText: scheme.cursorText,
    selection: scheme.selection,
    selectionText: scheme.selectionText,
    palette: scheme.palette,
  });
}

export function cloneSchemeData(source: TerminalScheme, name?: string): TerminalSchemeData {
  return parseSchemeData({ ...source, name: name ?? source.name });
}

export function serializeTerminalScheme(scheme: TerminalScheme): string {
  const data = cloneSchemeData(scheme);
  return (
    JSON.stringify(
      {
        format: TERMINAL_SCHEME_FORMAT,
        version: TERMINAL_SCHEME_VERSION,
        scheme: data,
      },
      null,
      2,
    ) + "\n"
  );
}

export function parseTerminalScheme(raw: string): TerminalSchemeData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("文件不是有效的 JSON。");
  }
  const o = parsed as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("不是有效的终端配色方案文件。");
  if (o.format !== TERMINAL_SCHEME_FORMAT || o.version !== TERMINAL_SCHEME_VERSION) {
    throw new Error("不是受支持的 foxshell 终端配色方案文件（format/version 不匹配）。");
  }
  return parseSchemeData(o.scheme);
}

export function initTerminalAppearance(): void {
  if (started) return;
  started = true;
  try {
    void Storage.getItem(TERMINAL_APPEARANCE_KEY)
      .then((raw) => {
        if (!raw) return;
        try {
          const data = JSON.parse(raw) as Record<string, unknown>;
          const incoming = Array.isArray(data.custom) ? data.custom : [];
          const seen = new Set<string>();
          const list: TerminalScheme[] = [];
          for (const item of incoming) {
            const scheme = parsedStoredCustom(item);
            if (!scheme || seen.has(scheme.id) || isBuiltinScheme(scheme.id)) continue;
            seen.add(scheme.id);
            list.push(scheme);
          }
          custom.set(list);
          const known = new Set<string>([...BUILTINS.map((s) => s.id), ...list.map((s) => s.id)]);
          darkId.set(typeof data.darkId === "string" && known.has(data.darkId) ? data.darkId : XSHELL_XTERM2_ID);
          lightId.set(typeof data.lightId === "string" && known.has(data.lightId) ? data.lightId : LIGHT_DEFAULT_ID);
        } catch {
          // Ignore corrupt preferences; the default schemes stay active.
        }
      })
      .catch(() => {})
      .finally(() => ready.set(true));
  } catch {
    ready.set(true);
  }

  effect(() => {
    const snapshot = {
      version: TERMINAL_SCHEME_VERSION,
      darkId: darkId(),
      lightId: lightId(),
      custom: custom(),
    };
    if (!ready()) return;
    try {
      void Storage.setItem(TERMINAL_APPEARANCE_KEY, JSON.stringify(snapshot)).catch(() => {});
    } catch {
      // Persistence is best-effort when Storage is unavailable.
    }
  });
}

/** Reactive terminal appearance library and the two active appearance slots. */
export const terminalAppearance = {
  darkId,
  lightId,
  custom,
  ready,
  darkScheme,
  lightScheme,
  schemes(): TerminalScheme[] {
    return [...BUILTINS, ...custom()];
  },
  scheme(id: string): TerminalScheme | undefined {
    return schemeById(id);
  },
  setDark(id: string): void {
    if (schemeById(id)) darkId.set(id);
  },
  setLight(id: string): void {
    if (schemeById(id)) lightId.set(id);
  },
  addCustom(data: TerminalSchemeData, baseName?: string): TerminalScheme {
    const existing = [...BUILTINS, ...custom()];
    const created: TerminalScheme = {
      ...parseSchemeData(data),
      id: `custom-${newUUID()}`,
      name: uniqueName(baseName ?? data.name, existing),
      builtin: false,
    };
    custom.set([...custom(), created]);
    return created;
  },
  updateCustom(id: string, patch: Partial<TerminalSchemeData>): void {
    custom.set(
      custom().map((s) =>
        s.id === id && !s.builtin
          ? {
              ...s,
              ...patch,
              palette: patch.palette ? [...patch.palette] : s.palette,
            }
          : s,
      ),
    );
  },
  removeCustom(id: string): void {
    if (isBuiltinScheme(id)) return;
    custom.set(custom().filter((s) => s.id !== id));
    if (darkId() === id) darkId.set(XSHELL_XTERM2_ID);
    if (lightId() === id) lightId.set(LIGHT_DEFAULT_ID);
  },
};

export interface TerminalAppearanceDraft {
  darkId: typeof darkId;
  lightId: typeof lightId;
  custom: typeof custom;
  ready: typeof ready;
  darkScheme(): TerminalScheme;
  lightScheme(): TerminalScheme;
  schemes(): TerminalScheme[];
  scheme(id: string): TerminalScheme | undefined;
  setDark(id: string): void;
  setLight(id: string): void;
  addCustom(data: TerminalSchemeData, baseName?: string): TerminalScheme;
  updateCustom(id: string, patch: Partial<TerminalSchemeData>): void;
  removeCustom(id: string): void;
  /** Commit the whole draft to the live appearance (Storage + real shell). */
  commit(): void;
}

/**
 * A settings session edits an isolated snapshot of the terminal appearance
 * library and its dark/light slots. Selecting a preset, creating/editing/importing
 * or deleting a scheme updates only this draft (and its previews); the live
 * terminal palette and persisted preferences change only on commit (Save).
 */
export function createTerminalAppearanceDraft(): TerminalAppearanceDraft {
  const draftDark = signal(darkId());
  const draftLight = signal(lightId());
  const draftCustom = signal(custom().map((s) => ({ ...s, palette: [...s.palette] })));
  const draftReady = signal(ready());
  const byId = (id: string): TerminalScheme | undefined =>
    builtinById(id) ?? draftCustom().find((s) => s.id === id);
  const darkScheme = (): TerminalScheme =>
    byId(draftDark()) ?? builtinById(XSHELL_XTERM2_ID)!;
  const lightScheme = (): TerminalScheme =>
    byId(draftLight()) ?? builtinById(LIGHT_DEFAULT_ID)!;
  return {
    darkId: draftDark,
    lightId: draftLight,
    custom: draftCustom,
    ready: draftReady,
    darkScheme,
    lightScheme,
    schemes: () => [...BUILTINS, ...draftCustom()],
    scheme: byId,
    setDark(id: string): void {
      if (byId(id)) draftDark.set(id);
    },
    setLight(id: string): void {
      if (byId(id)) draftLight.set(id);
    },
    addCustom(data: TerminalSchemeData, baseName?: string): TerminalScheme {
      const existing = [...BUILTINS, ...draftCustom()];
      const created: TerminalScheme = {
        ...parseSchemeData(data),
        id: `custom-${newUUID()}`,
        name: uniqueName(baseName ?? data.name, existing),
        builtin: false,
      };
      draftCustom.set([...draftCustom(), created]);
      return created;
    },
    updateCustom(id: string, patch: Partial<TerminalSchemeData>): void {
      draftCustom.set(
        draftCustom().map((s) =>
          s.id === id && !s.builtin
            ? { ...s, ...patch, palette: patch.palette ? [...patch.palette] : s.palette }
            : s,
        ),
      );
    },
    removeCustom(id: string): void {
      if (isBuiltinScheme(id)) return;
      draftCustom.set(draftCustom().filter((s) => s.id !== id));
      if (draftDark() === id) draftDark.set(XSHELL_XTERM2_ID);
      if (draftLight() === id) draftLight.set(LIGHT_DEFAULT_ID);
    },
    commit(): void {
      const chosenDark = draftDark();
      const chosenLight = draftLight();
      const chosenCustom = draftCustom().map((s) => ({ ...s, palette: [...s.palette] }));
      const known = new Set<string>([...BUILTINS.map((s) => s.id), ...chosenCustom.map((s) => s.id)]);
      custom.set(chosenCustom);
      darkId.set(known.has(chosenDark) ? chosenDark : XSHELL_XTERM2_ID);
      lightId.set(known.has(chosenLight) ? chosenLight : LIGHT_DEFAULT_ID);
    },
  };
}
