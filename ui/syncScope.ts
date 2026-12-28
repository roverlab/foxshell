// Sync scope selection: connections, keys and AI models. All default to true
// when absent so existing configs keep full sync. Restore scope is chosen
// separately at restore time with the same default of all three.
export interface SyncScope {
  sessions: boolean;
  keys: boolean;
  models: boolean;
}

export const FULL_SYNC_SCOPE: SyncScope = { sessions: true, keys: true, models: true };

export function normalizeSyncScope(raw: unknown): SyncScope {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    sessions: obj.sessions === undefined ? true : !!obj.sessions,
    keys: obj.keys === undefined ? true : !!obj.keys,
    models: obj.models === undefined ? true : !!obj.models,
  };
}

export const SYNC_SCOPE_ITEMS: Array<{ key: keyof SyncScope; label: string; getTestID: string }> = [
  { key: "sessions", label: "连接", getTestID: "sync-scope-sessions" },
  { key: "keys", label: "密钥", getTestID: "sync-scope-keys" },
  { key: "models", label: "模型", getTestID: "sync-scope-models" },
];
