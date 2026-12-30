// Session and tab shapes. Saved sessions live on disk (see sessions.go) and
// are loaded at startup; nothing is seeded here.

export interface Session {
  id: string;
  name: string;
  group: string;
  host: string;
  port: number;
  protocol: string;
  username: string;
  password: string;
  /** "password" (default) or "key" — which credential the login uses. */
  authType: string;
  /** The saved SSH key used when authType is "key" (see SSHKey.id). */
  keyId: string;
}

/** One saved private key for public-key authentication (stored in keys.json). */
export interface SSHKey {
  id: string;
  name: string;
  /** The private key's raw text (PEM / OpenSSH format), stored inline. */
  privateKey: string;
  /** Optional passphrase that decrypts the key. */
  passphrase: string;
  /** SHA-256 fingerprint of the key, filled in when the key was validated. */
  fingerprint: string;
}

export const AUTH_PASSWORD = "password";
export const AUTH_KEY = "key";

export function normalizeAuthType(v: unknown): string {
  return v === AUTH_KEY ? AUTH_KEY : AUTH_PASSWORD;
}

/**
 * Human-readable slug used only for runtime/test labels (tab ids, testIDs).
 * Persisted entity ids are UUIDs and never derive from display names.
 */
export function uiKey(name: string, fallback = "item"): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\w\u4e00-\u9fa5.-]/g, "");
  return slug || fallback;
}

export interface Tab {
  /** Unique per open tab within this run (not persisted). */
  id: string;
  num: number;
  title: string;
  sessionId: string;
  /** Runtime terminal connection owned by this tab. */
  connId: string;
  connected: boolean;
  /** New shell output arrived while this tab was in the background. */
  hasUnreadOutput: boolean;
  /** Bumped to remount the terminal and reconnect after credentials change. */
  connectKey: number;
  /** Bumped only for an explicit SFTP re-authentication of this tab. */
  fileConnectKey: number;
  /** Whether the SSH shell has been started for this tab. Opening files from
   *  the sidebar creates an SFTP-only workspace until the terminal is needed. */
  shellStarted: boolean;
  /** The SFTP connection is created lazily on the first file action. */
  fileOpened: boolean;
  /** File panel state owned independently by this connection tab. */
  fileMode: FilePanelMode;
  /** Dual local/remote pane visibility in the right-side file column. */
  fileLocalRight: boolean;
  /** AI panel visibility owned independently by this connection tab. */
  aiOpen: boolean;
}

export type FilePanelMode = "collapsed" | "right";
