// Pure helpers for the terminal rz/sz (ZMODEM) transfer bar. The Go side
// streams these states as JSON through the terminal's OnZmodem event.

export type ZmodemKind = "upload" | "download";
export type ZmodemPhase = "picking" | "active" | "done" | "error" | "cancelled";

export interface ZmodemState {
  id: number;
  kind: ZmodemKind;
  phase: ZmodemPhase;
  name: string;
  done: number;
  total: number;
  filesDone: number;
  filesTotal: number;
  speed: number;
  message?: string;
  folder?: string;
  saved?: string[];
  skipped?: string[];
}

const PHASES: ZmodemPhase[] = ["picking", "active", "done", "error", "cancelled"];

function amount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function names(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((x): x is string => typeof x === "string");
}

/** parseZmodemState validates one event payload; malformed data is ignored. */
export function parseZmodemState(raw: unknown): ZmodemState | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (!data || typeof data !== "object") return null;
    const kind = data.kind === "upload" || data.kind === "download" ? data.kind : null;
    const phase = PHASES.includes(data.phase as ZmodemPhase) ? (data.phase as ZmodemPhase) : null;
    if (!kind || !phase) return null;
    return {
      id: amount(data.id),
      kind,
      phase,
      name: typeof data.name === "string" ? data.name : "",
      done: amount(data.done),
      total: amount(data.total),
      filesDone: amount(data.filesDone),
      filesTotal: amount(data.filesTotal),
      speed: amount(data.speed),
      message: typeof data.message === "string" && data.message !== "" ? data.message : undefined,
      folder: typeof data.folder === "string" && data.folder !== "" ? data.folder : undefined,
      saved: names(data.saved),
      skipped: names(data.skipped),
    };
  } catch {
    return null;
  }
}

export function zmodemIsRunning(state: ZmodemState): boolean {
  return state.phase === "active" || state.phase === "picking";
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function zmodemPercent(state: ZmodemState): number {
  if (state.total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((state.done / state.total) * 100)));
}

export function zmodemTitle(state: ZmodemState): string {
  if (state.phase === "picking") return state.kind === "upload" ? "选择要上传的文件…" : "选择保存位置…";
  return state.kind === "upload" ? "正在上传" : "正在接收";
}

export function zmodemDetail(state: ZmodemState): string {
  if (state.phase !== "active") return "";
  const parts: string[] = [];
  if (state.total > 0) parts.push(`${formatBytes(state.done)} / ${formatBytes(state.total)} · ${zmodemPercent(state)}%`);
  else if (state.done > 0) parts.push(formatBytes(state.done));
  if (state.speed > 0) parts.push(`${formatBytes(state.speed)}/s`);
  if (state.filesTotal > 1) parts.push(`${Math.min(state.filesDone + 1, state.filesTotal)}/${state.filesTotal}`);
  else if (state.filesTotal === 0 && state.filesDone > 0) parts.push(`#${state.filesDone + 1}`);
  return parts.join(" · ");
}
