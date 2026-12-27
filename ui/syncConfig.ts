// Shared sync-provider helpers for the settings page, title-bar quick sync and
// status indicator. Keeping readiness rules here makes adding a provider a
// single frontend change instead of three subtly different token checks.
import type { SyncConfig } from "xshell";

export type SyncProviderId = "github" | "webdav" | "s3";

export function syncProviderOf(cfg: SyncConfig | null | undefined): SyncProviderId {
  const provider = String(cfg?.provider ?? "");
  if (provider === "webdav") return "webdav";
  if (provider === "s3") return "s3";
  return "github";
}

/** Whether enough destination settings exist to attempt a sync. */
export function syncConfigReady(cfg: SyncConfig | null | undefined): boolean {
  switch (syncProviderOf(cfg)) {
    case "webdav":
      return String(cfg?.webDAVURL ?? "").trim() !== "";
    case "s3":
      return (
        String(cfg?.s3Bucket ?? "").trim() !== "" &&
        String(cfg?.s3AccessKey ?? "").trim() !== "" &&
        String(cfg?.s3SecretKey ?? "").trim() !== ""
      );
    default:
      return String(cfg?.token ?? "").trim() !== "";
  }
}

export function syncConfigMissingMessage(provider: SyncProviderId): string {
  switch (provider) {
    case "webdav":
      return "尚未配置 WebDAV 目录，请先在 设置 → 同步 中填写 WebDAV 地址。";
    case "s3":
      return "尚未完成 S3 配置，请先在 设置 → 同步 中填写 Bucket、Access Key ID 与 Secret Access Key。";
    default:
      return "尚未配置同步服务，请先在 设置 → 同步 中填写访问令牌。";
  }
}

export function syncSnapshotProviderLabel(provider: SyncProviderId): string {
  if (provider === "s3") return "S3";
  if (provider === "webdav") return "WebDAV";
  return "GitHub";
}
