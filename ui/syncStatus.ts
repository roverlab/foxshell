// Shared cloud-sync status shown by the title-bar sync button. It only turns
// green after a real push/pull succeeds; failures stay visible as an error
// state until the next successful sync or configuration change.
import { signal, Storage } from "nsgo";
import { loadSyncConfig } from "xshell";
import { syncConfigReady } from "./syncConfig";

export type SyncTone = "idle" | "busy" | "ok" | "danger";

const META_KEY = "foxshell.sync-meta";

let started = false;
let lastSuccessAt = 0;
let lastError = "";

const labelSig = signal("尚未同步");
const toneSig = signal<SyncTone>("idle");

function relativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

function saveMeta() {
  try {
    void Storage.setItem(META_KEY, JSON.stringify({ lastSuccessAt, lastError })).catch(() => {});
  } catch {
    // Best-effort only.
  }
}

function configured(): { ok: boolean; broken: boolean } {
  try {
    const cfg = loadSyncConfig();
    return { ok: syncConfigReady(cfg), broken: false };
  } catch {
    return { ok: false, broken: true };
  }
}

function recompute() {
  const c = configured();
  if (c.broken) {
    toneSig.set("danger");
    labelSig.set("同步配置读取失败");
    return;
  }
  if (!c.ok) {
    toneSig.set("idle");
    labelSig.set("未配置同步");
    return;
  }
  if (lastError !== "") {
    toneSig.set("danger");
    labelSig.set("同步失败");
    return;
  }
  if (lastSuccessAt > 0) {
    toneSig.set("ok");
    labelSig.set(`已同步 · ${relativeTime(lastSuccessAt)}`);
    return;
  }
  toneSig.set("idle");
  labelSig.set("尚未同步");
}

export const syncStatus = {
  label: labelSig,
  tone: toneSig,
  /** Load the persisted meta once and reflect the current local config. */
  init() {
    if (started) return;
    started = true;
    recompute();
    try {
      void Storage.getItem(META_KEY)
        .then((raw) => {
          if (!raw) {
            recompute();
            return;
          }
          try {
            const meta = JSON.parse(raw) as { lastSuccessAt?: unknown; lastError?: unknown };
            lastSuccessAt = Number(meta.lastSuccessAt) || 0;
            lastError = String(meta.lastError ?? "");
          } catch {
            // Ignore corrupt meta; config state still shows.
          }
          if (toneSig() !== "busy") recompute();
        })
        .catch(() => recompute());
    } catch {
      // Storage unavailable.
    }
  },
  /** Re-read the local sync config (after saving settings or a config change). */
  refresh() {
    if (toneSig() === "busy") return;
    recompute();
  },
  setBusy(text = "同步中…") {
    toneSig.set("busy");
    labelSig.set(text);
  },
  succeed() {
    lastSuccessAt = Date.now();
    lastError = "";
    toneSig.set("ok");
    labelSig.set("已同步 · 刚刚");
    saveMeta();
  },
  fail() {
    lastError = "failed";
    toneSig.set("danger");
    labelSig.set("同步失败");
    saveMeta();
  },
};
