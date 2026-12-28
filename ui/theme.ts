// Design tokens for the native interface. The visual language follows
// shadcn/ui's zinc preset: near-black neutral surfaces, hairline borders,
// compact controls with modest radii, crisp focus rings and restrained
// monochrome primary actions. Appearance stays simple — display mode is the
// only setting and there is no configurable brand hue.
//
// Components read the `C` palette through reactive getters so every surface
// and text colour repaints live when the display mode changes.

import { colorScheme, computed, effect, signal, Storage, setColorScheme } from "nsgo";

export type Appearance = "light" | "dark";
export type AppearanceMode = "system" | "light" | "dark";

/** Fixed monochrome highlight pair; there is no user-selectable brand hue. */
export const HIGHLIGHT = { dark: "#fafafa", light: "#18181b" } as const;

export interface Palette {
  // ---- Surfaces: window chrome, panels, cards, inputs, interaction washes ----
  bgWindow: string;
  /** Title-bar band: a distinct neutral chrome step in light mode. */
  bgTitlebar: string;
  bgSidebar: string;
  bgPanel: string;
  bgCanvas: string;
  bgElevated: string;
  bgOverlay: string;
  /** Raised content card that sits on top of a content panel. */
  bgCard: string;
  bgCardHover: string;
  /** Recessed wells for segmented tracks, code blocks and quiet containers. */
  bgSunken: string;
  bgInput: string;
  bgInputHover: string;
  bgHover: string;
  bgHoverStrong: string;
  bgActive: string;
  bgSelected: string;
  scrim: string;
  bgTabHover: string;
  bgFoot: string;
  bgNav: string;

  // ---- Hairlines: the only separators the interface draws ----
  border: string;
  borderSoft: string;
  borderStrong: string;
  borderHair: string;

  // ---- Ink ----
  text: string;
  textBody: string;
  textSecondary: string;
  textMuted: string;
  textFaint: string;
  textOnAccent: string;
  link: string;
  /** Focus ring border and its translucent outer halo (shadcn `ring`). */
  ring: string;
  ringSoft: string;

  // ---- Session tab status: independent of the monochrome UI accent ----
  tabOnline: string;
  tabOffline: string;

  // ---- Accent: reserved for selection, focus and links ----
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentSoftHover: string;
  accentLine: string;

  // ---- Fills for primary / secondary controls ----
  primaryBg: string;
  primaryHover: string;
  primaryText: string;
  primaryTop: string;
  primaryBottom: string;
  secondaryBg: string;
  secondaryHover: string;
  secondaryTop: string;
  secondaryBottom: string;
  switchOff: string;
  switchKnob: string;
  /** Knob on an active (light in dark mode, dark in light mode) switch. */
  switchKnobOn: string;
  /** The raised, selected thumb of a segmented control. */
  segmentThumb: string;

  // ---- Fine material details: top-edge light and the product mark ----
  /** Inset top highlight for raised dark surfaces and tactile controls. */
  highlight: string;
  brandTop: string;
  brandBottom: string;
  brandInk: string;

  // ---- Semantic tones: each is an ink / wash / edge triple ----
  ok: string;
  okSoft: string;
  okLine: string;
  warn: string;
  warnSoft: string;
  warnLine: string;
  danger: string;
  dangerSoft: string;
  dangerLine: string;
  dangerText: string;
  dangerSolid: string;
  dangerSolidHover: string;
  info: string;
  infoSoft: string;
  infoLine: string;

  // ---- Traffic lights ----
  trafficClose: string;
  trafficMin: string;
  trafficMax: string;

  // ---- Terminal surface ----
  termBg: string;
  termText: string;
}

function rgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** mix(a, b, t): t = 0 returns a, t = 1 returns b. */
export function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = rgb(a);
  const [br, bg, bb] = rgb(b);
  return toHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

/** rgba(hex, alpha). */
export function alpha(hex: string, a: number): string {
  const [r, g, b] = rgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

// Match equivalent roles in nsgo-theme.yaml for framework-rendered controls.
function buildPalette(dark: boolean): Palette {
  if (dark) {
    // Fixed neutral zinc dark (shadcn-style): #161616 page, #202020 cards,
    // #282828/#313131 interactive steps, #a3a3a3 muted ink and #f5f5f5 ink.
    // Terminal colours stay independent.
    const canvas = "#161616";
    const text = "#f5f5f5";
    const accent = HIGHLIGHT.dark;
    return {
      bgWindow: canvas,
      bgTitlebar: canvas,
      bgSidebar: canvas,
      bgPanel: "#1b1b1b",
      bgCanvas: canvas,
      bgElevated: "#202020",
      bgOverlay: "#202020",
      bgCard: "#202020",
      bgCardHover: "#282828",
      bgSunken: "#161616",
      bgInput: "#1b1b1b",
      bgInputHover: "#222222",
      bgHover: "rgba(255,255,255,0.055)",
      bgHoverStrong: "rgba(255,255,255,0.09)",
      bgActive: "rgba(255,255,255,0.09)",
      bgSelected: "#282828",
      scrim: "rgba(0,0,0,0.72)",
      bgTabHover: "rgba(255,255,255,0.045)",
      bgFoot: canvas,
      bgNav: canvas,

      border: "#313131",
      borderSoft: "#282828",
      borderStrong: "#454545",
      borderHair: "#52525b",

      text,
      textBody: "#e4e4e7",
      textSecondary: "#d4d4d8",
      textMuted: "#a3a3a3",
      textFaint: "#737373",
      textOnAccent: "#161616",
      link: "#f5f5f5",
      ring: "#d4d4d8",
      ringSoft: "rgba(212,212,216,0.18)",

      tabOnline: "#4ade80",
      tabOffline: "#737373",

      accent,
      accentHover: "#ffffff",
      accentSoft: "rgba(250,250,250,0.07)",
      accentSoftHover: "rgba(250,250,250,0.11)",
      accentLine: "rgba(250,250,250,0.22)",

      primaryBg: accent,
      primaryHover: "#e4e4e7",
      primaryText: "#161616",
      primaryTop: accent,
      primaryBottom: accent,
      secondaryBg: "#202020",
      secondaryHover: "#282828",
      secondaryTop: "#202020",
      secondaryBottom: "#202020",
      switchOff: "#313131",
      switchKnob: "#fafafa",
      switchKnobOn: "#161616",
      segmentThumb: "#161616",

      highlight: "rgba(255,255,255,0.06)",
      brandTop: "#fafafa",
      brandBottom: "#fafafa",
      brandInk: "#161616",

      ok: "#4ade80",
      okSoft: "rgba(74,222,128,0.12)",
      okLine: "rgba(74,222,128,0.26)",
      warn: "#fbbf24",
      warnSoft: "rgba(251,191,36,0.12)",
      warnLine: "rgba(251,191,36,0.28)",
      danger: "#f87171",
      dangerSoft: "rgba(248,113,113,0.12)",
      dangerLine: "rgba(248,113,113,0.28)",
      dangerText: "#fafafa",
      dangerSolid: "#dc2626",
      dangerSolidHover: "#b91c1c",
      info: "#60a5fa",
      infoSoft: "rgba(96,165,250,0.12)",
      infoLine: "rgba(96,165,250,0.28)",

      trafficClose: "#ff5f57",
      trafficMin: "#febc2e",
      trafficMax: "#28c840",

      termBg: "#000000",
      termText: "#e5e5e5",
    };
  }

  // Fixed neutral zinc light: #f4f4f4 title bar, #f7f7f7 sidebars,
  // #fafafa canvas, pure white cards and near-black actions.
  const text = "#18181b";
  const accent = HIGHLIGHT.light;
  return {
    bgWindow: "#ffffff",
    bgTitlebar: "#f4f4f4",
    bgSidebar: "#f7f7f7",
    bgPanel: "#ffffff",
    bgCanvas: "#fafafa",
    bgElevated: "#ffffff",
    bgOverlay: "#ffffff",
    bgCard: "#ffffff",
    bgCardHover: "#f7f7f7",
    bgSunken: "#f4f4f5",
    bgInput: "#ffffff",
    bgInputHover: "#f7f7f7",
    bgHover: "rgba(24,24,27,0.055)",
    bgHoverStrong: "rgba(24,24,27,0.08)",
    bgActive: "rgba(24,24,27,0.085)",
    bgSelected: "#ebebed",
    scrim: "rgba(9,9,11,0.42)",
    bgTabHover: "rgba(24,24,27,0.04)",
    bgFoot: "#fafafa",
    bgNav: "#f7f7f7",

    border: "#e4e4e7",
    borderSoft: "#ececef",
    borderStrong: "#d4d4d8",
    borderHair: "#a1a1aa",

    text,
    textBody: "#27272a",
    textSecondary: "#3f3f46",
    textMuted: "#71717a",
    textFaint: "#8a8a93",
    textOnAccent: "#fafafa",
    link: "#18181b",
    ring: "#18181b",
    ringSoft: "rgba(24,24,27,0.14)",

    tabOnline: "#16a34a",
    tabOffline: "#a1a1aa",

    accent,
    accentHover: "#27272a",
    accentSoft: "rgba(24,24,27,0.06)",
    accentSoftHover: "rgba(24,24,27,0.10)",
    accentLine: "rgba(24,24,27,0.20)",

    primaryBg: accent,
    primaryHover: "#27272a",
    primaryText: "#fafafa",
    primaryTop: accent,
    primaryBottom: accent,
    secondaryBg: "#ffffff",
    secondaryHover: "#f4f4f5",
    secondaryTop: "#ffffff",
    secondaryBottom: "#ffffff",
    switchOff: "#e4e4e7",
    switchKnob: "#ffffff",
    switchKnobOn: "#ffffff",
    segmentThumb: "#ffffff",

    highlight: "rgba(255,255,255,0.9)",
    brandTop: "#18181b",
    brandBottom: "#18181b",
    brandInk: "#fafafa",

    ok: "#16a34a",
    okSoft: "rgba(22,163,74,0.10)",
    okLine: "rgba(22,163,74,0.24)",
    warn: "#d97706",
    warnSoft: "rgba(217,119,6,0.10)",
    warnLine: "rgba(217,119,6,0.24)",
    danger: "#dc2626",
    dangerSoft: "rgba(220,38,38,0.08)",
    dangerLine: "rgba(220,38,38,0.22)",
    dangerText: "#fafafa",
    dangerSolid: "#dc2626",
    dangerSolidHover: "#b91c1c",
    info: "#2563eb",
    infoSoft: "rgba(37,99,235,0.08)",
    infoLine: "rgba(37,99,235,0.22)",

    trafficClose: "#ff5f57",
    trafficMin: "#febc2e",
    trafficMax: "#28c840",

    // GitHub Light is the default light terminal scheme (backend fallback).
    termBg: "#ffffff",
    termText: "#1f2328",
  };
}

// ---- Reactive appearance state -------------------------------------------

const state = {
  mode: signal<AppearanceMode>("dark"),
};

/** Live appearance setting; writes apply immediately and are persisted. */
export const appearance = {
  mode: state.mode,
  setMode: (value: AppearanceMode) => state.mode.set(value === "light" || value === "system" ? value : "dark"),
};

const activeAppearance = computed<Appearance>(() => {
  const mode = state.mode();
  if (mode === "system") return colorScheme() === "light" ? "light" : "dark";
  return mode;
});
const activePalette = computed<Palette>(() =>
  buildPalette(activeAppearance() === "dark"),
);

/** Reactive design tokens: every property reads the active palette. */
export const C: Palette = new Proxy({} as Palette, {
  get(_target, key) {
    return (activePalette() as any)[key as string];
  },
});

/** Current effective appearance (resolves "system"). */
export function currentAppearance(): Appearance {
  return activeAppearance();
}

/** The elevated neutral surface used for cards and nested panels. */
export function cardSurface(): string {
  return C.bgCard;
}

/**
 * Composer material shared by the empty-workspace card and the AI input.
 * shadcn surfaces are flat: hierarchy comes from a crisp hairline border and
 * one subtle elevation step instead of gloss or gradients.
 */
export function composerSurface(): string {
  return C.bgCard;
}

/**
 * Workspace hero material. The shadcn empty state relies on a clean canvas,
 * a muted icon tile and a bordered action card rather than spotlight glows.
 */
export function heroSurface(): { gradient: string; composer: string; composerGradient: string; feature: string } {
  return {
    gradient: C.bgCanvas,
    composer: C.bgCard,
    composerGradient: C.bgCard,
    feature: C.bgElevated,
  };
}

/** Flat inverse-ink tile used by the FoxShell product mark. */
export function brandSurface(): string {
  return C.brandTop;
}

/** Flat muted tile behind the assistant glyph in the empty AI panel. */
export function glyphTileSurface(): string {
  return C.bgElevated;
}

/** Primary action material: flat inverse ink (shadcn default button). */
export function primarySurface(hover: boolean): string {
  return hover ? C.primaryHover : C.primaryBg;
}

/** Secondary action material: flat surface with a hairline outline. */
export function secondarySurface(hover: boolean): string {
  return hover ? C.secondaryHover : C.secondaryBg;
}

/** Dialog surface: popover surface with a crisp border from ModalShell. */
export function dialogSurface(): string {
  return C.bgOverlay;
}

/** Page surface beside the settings navigation rail. */
export function settingsSurface(): string {
  return C.bgCanvas;
}

/** Quiet identity card surface in About. */
export function showcaseSurface(): string {
  return C.bgCard;
}

export interface AppearancePrefs {
  mode: AppearanceMode;
}

export interface LayoutPrefs {
  sidebarWidth: number;
  aiWidth: number;
  sidebarOpen?: boolean;
  /** 会话分组名 → 是否已收拢；只保存收拢的分组。 */
  collapsedGroups?: Record<string, boolean>;
}

/** Bounds for the draggable sidebar and AI panel splits. */
export const LAYOUT_LIMITS = {
  sidebarMin: 200,
  sidebarMax: 420,
  aiMin: 300,
  aiMax: 580,
};

function clampWidth(value: number, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSavedWidth(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * parseLayoutPrefs validates a persisted layout as a whole. Any malformed,
 * out-of-range or stale field rejects the entire snapshot (null) so the caller
 * resets every layout value instead of mixing old and default geometry.
 */
export function parseLayoutPrefs(raw: string): LayoutPrefs | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainRecord(data)) return null;
  const { sidebarWidth, aiWidth, sidebarOpen, collapsedGroups } = data;
  if (!isSavedWidth(sidebarWidth, LAYOUT_LIMITS.sidebarMin, LAYOUT_LIMITS.sidebarMax)) return null;
  if (!isSavedWidth(aiWidth, LAYOUT_LIMITS.aiMin, LAYOUT_LIMITS.aiMax)) return null;
  if (sidebarOpen !== undefined && typeof sidebarOpen !== "boolean") return null;
  const collapsed: Record<string, boolean> = {};
  if (collapsedGroups !== undefined) {
    if (!isPlainRecord(collapsedGroups)) return null;
    for (const [name, value] of Object.entries(collapsedGroups)) {
      // Only named groups collapse. An unnamed/whitespace key is stale layout
      // data (the old ungrouped pseudo-group) and invalidates the snapshot.
      if (typeof value !== "boolean" || name.trim() === "") return null;
      if (value) collapsed[name] = true;
    }
  }
  return {
    sidebarWidth,
    aiWidth,
    sidebarOpen: sidebarOpen ?? true,
    collapsedGroups: collapsed,
  };
}

// Defaults mirror M.sidebarW / M.aiW (236px / 372px), declared below.
const DEFAULT_LAYOUT_PREFS: LayoutPrefs = {
  sidebarWidth: 236,
  aiWidth: 372,
  sidebarOpen: true,
  collapsedGroups: {},
};

const layoutState = {
  sidebarWidth: signal<number>(DEFAULT_LAYOUT_PREFS.sidebarWidth),
  aiWidth: signal<number>(DEFAULT_LAYOUT_PREFS.aiWidth),
  sidebarOpen: signal<boolean>(DEFAULT_LAYOUT_PREFS.sidebarOpen ?? true),
  collapsedGroups: signal<Record<string, boolean>>({ ...DEFAULT_LAYOUT_PREFS.collapsedGroups }),
};

/** Live layout sizes and sidebar expansion (including collapsed session groups); writes apply immediately and persist to Storage. */
export const layout = {
  sidebarWidth: layoutState.sidebarWidth,
  aiWidth: layoutState.aiWidth,
  sidebarOpen: layoutState.sidebarOpen,
  collapsedGroups: layoutState.collapsedGroups,
  setSidebarWidth: (value: number) =>
    layoutState.sidebarWidth.set(
      clampWidth(value, LAYOUT_LIMITS.sidebarMin, LAYOUT_LIMITS.sidebarMax, M.sidebarW),
    ),
  setAiWidth: (value: number) =>
    layoutState.aiWidth.set(clampWidth(value, LAYOUT_LIMITS.aiMin, LAYOUT_LIMITS.aiMax, M.aiW)),
  setSidebarOpen: (value: boolean) => layoutState.sidebarOpen.set(value),
  toggleGroupCollapsed: (group: string) => {
    const current = layoutState.collapsedGroups();
    const next = { ...current };
    if (current[group] === true) delete next[group];
    else next[group] = true;
    layoutState.collapsedGroups.set(next);
  },
  forgetCollapsedGroup: (group: string) => {
    const current = layoutState.collapsedGroups();
    if (current[group] !== true) return;
    const next = { ...current };
    delete next[group];
    layoutState.collapsedGroups.set(next);
  },
  renameCollapsedGroup: (from: string, to: string) => {
    const current = layoutState.collapsedGroups();
    if (from === to || current[from] !== true) return;
    const next = { ...current };
    delete next[from];
    next[to] = true;
    layoutState.collapsedGroups.set(next);
  },
};

const PREFS_KEY = "foxshell.appearance";
const LAYOUT_KEY = "foxshell.layout";
let appearanceStarted = false;

function applyLayoutPrefs(prefs: LayoutPrefs): void {
  layoutState.sidebarWidth.set(prefs.sidebarWidth);
  layoutState.aiWidth.set(prefs.aiWidth);
  layoutState.sidebarOpen.set(prefs.sidebarOpen ?? true);
  layoutState.collapsedGroups.set({ ...(prefs.collapsedGroups ?? {}) });
}

function layoutSnapshot(): LayoutPrefs {
  return {
    sidebarWidth: layoutState.sidebarWidth(),
    aiWidth: layoutState.aiWidth(),
    sidebarOpen: layoutState.sidebarOpen(),
    collapsedGroups: layoutState.collapsedGroups(),
  };
}

function persistLayout(prefs: LayoutPrefs = layoutSnapshot()): void {
  try {
    void Storage.setItem(LAYOUT_KEY, JSON.stringify(prefs)).catch(() => {});
  } catch {
    // Persistence is best-effort (e.g. disabled in sandboxes).
  }
}

/** initAppearance loads saved preferences and keeps them in sync. Call once. */
export function initAppearance(): void {
  if (appearanceStarted) return;
  appearanceStarted = true;

  let hydrated = false;
  let layoutHydrated = false;
  try {
    void Storage.getItem(PREFS_KEY)
      .then((raw) => {
        if (!raw) return;
        try {
          const data = JSON.parse(raw) as Partial<AppearancePrefs> & Record<string, unknown>;
          if (data.mode === "system" || data.mode === "light" || data.mode === "dark") state.mode.set(data.mode);
        } catch {
          // Ignore a corrupt preference blob; defaults stay active.
        }
      })
      .catch(() => {})
      .finally(() => {
        hydrated = true;
      });
    void Storage.getItem(LAYOUT_KEY)
      .then((raw) => {
        if (raw === null || raw === undefined) return;
        const prefs = parseLayoutPrefs(raw);
        if (prefs === null) {
          // A layout that cannot be trusted is discarded as a whole: reset
          // every value and immediately overwrite the bad persisted snapshot.
          applyLayoutPrefs(DEFAULT_LAYOUT_PREFS);
          persistLayout(DEFAULT_LAYOUT_PREFS);
          return;
        }
        applyLayoutPrefs(prefs);
      })
      .catch(() => {})
      .finally(() => {
        layoutHydrated = true;
      });
  } catch {
    hydrated = true;
    layoutHydrated = true;
  }

  effect(() => {
    setColorScheme(state.mode());
  });
  effect(() => {
    const snapshot: AppearancePrefs = { mode: state.mode() };
    if (!hydrated) return;
    try {
      void Storage.setItem(PREFS_KEY, JSON.stringify(snapshot)).catch(() => {});
    } catch {
      // Persistence is best-effort (e.g. disabled in sandboxes).
    }
  });
  effect(() => {
    const snapshot = layoutSnapshot();
    if (!layoutHydrated) return;
    persistLayout(snapshot);
  });
}

export const FONT_UI = "Microsoft YaHei UI";
export const FONT_TITLE = "Microsoft YaHei UI";
export const FONT_MONO = "Cascadia Mono";

/** Integer-only type scale shared by every surface. */
export const FS = {
  xs: 11,
  sm: 12,
  md: 13,
  lg: 14,
  xl: 16,
  title: 22,
} as const;

// Vertical bands of the main window: 42px title bar, 40px workspace bars,
// 236px sidebar and 372px AI panel, keeping the existing workstation layout.
export const M = {
  titleH: 42,
  infoH: 32,
  tabH: 40,
  statusH: 30,
  fieldH: 32,
  controlH: 30,
  toolbarControlH: 28,
  sidebarW: 236,
  aiW: 372,
  gap: 6,
};

// shadcn radius scale (--radius 0.5rem): controls 6px, cards 10px, dialogs 14px.
export const R = {
  sm: 4,
  md: 6,
  control: 6,
  lg: 8,
  xl: 10,
  xxl: 14,
  pill: 999,
};

/** Standard input / select / button field height across all dialogs and settings. */
export const FIELD_H = 36;

export const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/** Unified interactive transition timing. */
export function motion(): "170ms" {
  return "170ms";
}

/** Slower timing reserved for continuous status indicators. */
export function motionSlow(): "300ms" {
  return "300ms";
}

// shadcn's restrained elevation: shadow-xs for controls, shadow-sm for cards
// and shadow-lg for floating panels. No glossy insets or coloured glows.
/** Contact shadow for compact raised controls (buttons, knobs, chips). */
export function shadowXs(): any[] {
  const light = activeAppearance() === "light";
  return light
    ? [
        { x: 0, y: 1, blur: 2, spread: 0, color: "rgba(9,9,11,0.06)" },
      ]
    : [
        { x: 0, y: 1, blur: 2, spread: 0, color: "rgba(0,0,0,0.36)" },
      ];
}

/** Subtle card elevation. */
export function shadowSm(): any[] {
  const light = activeAppearance() === "light";
  return light
    ? [
        { x: 0, y: 1, blur: 2, spread: 0, color: "rgba(9,9,11,0.05)" },
      ]
    : [
        { x: 0, y: 1, blur: 2, spread: 0, color: "rgba(0,0,0,0.30)" },
      ];
}

/** Floating shadow for modals, menus and sheets. */
export function shadowLg(): any[] {
  const light = activeAppearance() === "light";
  return light
    ? [
        { x: 0, y: 20, blur: 50, spread: -12, color: "rgba(9,9,11,0.22)" },
        { x: 0, y: 4, blur: 12, spread: 0, color: "rgba(9,9,11,0.06)" },
      ]
    : [
        { x: 0, y: 24, blur: 64, spread: -12, color: "rgba(0,0,0,0.72)" },
        { x: 0, y: 4, blur: 16, spread: 0, color: "rgba(0,0,0,0.40)" },
      ];
}

/** Menu / dropdown shadow. */
export function shadowMenu(): any[] {
  const light = activeAppearance() === "light";
  return light
    ? [
        { x: 0, y: 8, blur: 24, spread: 0, color: "rgba(9,9,11,0.10)" },
        { x: 0, y: 2, blur: 6, spread: 0, color: "rgba(9,9,11,0.05)" },
      ]
    : [
        { x: 0, y: 12, blur: 32, spread: 0, color: "rgba(0,0,0,0.55)" },
        { x: 0, y: 2, blur: 8, spread: 0, color: "rgba(0,0,0,0.36)" },
      ];
}

/** Thin themed scrollbar configuration for the explicit Scroll views that
 *  opt in (session tree, AI conversation, SFTP file tables). Passed as the
 *  Scroll `scrollbar` prop instead of a global theme so platform-backed
 *  views such as the terminal keep their fast native indicator. */
export function scrollTheme(): any {
  const thumb = alpha(C.text, 0.26);
  return {
    mode: "scrolling",
    motion: { idle: 900, enter: 80, exit: 160, entrance: "fade", thumbHoverEntrance: "fade" },
    minThumbLength: 28,
    vertical: {
      style: {
        position: "absolute",
        top: 0,
        bottom: 0,
        right: 0,
        width: 8,
        paddingTop: 2,
        paddingBottom: 2,
        paddingLeft: 2,
        paddingRight: 2,
      },
      thumbStyle: { borderRadius: 999, backgroundColor: thumb },
    },
    horizontal: {
      style: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: 8,
        paddingTop: 2,
        paddingBottom: 2,
        paddingLeft: 2,
        paddingRight: 2,
      },
      thumbStyle: { borderRadius: 999, backgroundColor: thumb },
    },
  };
}
