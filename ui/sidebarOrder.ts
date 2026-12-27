// Sidebar root ordering. Root items are ungrouped sessions and named groups
// interleaved in one order (a named group can sit between two ungrouped
// sessions). The effective order is reconciled from the saved token list,
// the current ungrouped sessions and the current named groups.
import type { Session } from "./data";

export const ROOT_ORDER_KEY = "foxshell.rootOrder";

export function groupToken(name: string): string {
  return `g:${name}`;
}

export function sessionToken(id: string): string {
  return `s:${id}`;
}

export function groupNameFromToken(token: string): string {
  return token.startsWith("g:") ? token.slice(2) : "";
}

export function sessionIdFromToken(token: string): string {
  return token.startsWith("s:") ? token.slice(2) : "";
}

export function normalizeRootOrder(value: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(value)) return out;
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const name = raw.startsWith("g:") ? raw.slice(2) : "";
    const id = raw.startsWith("s:") ? raw.slice(2) : "";
    if (name === "" && id === "") continue;
    if (out.indexOf(raw) < 0) out.push(raw);
  }
  return out;
}

/** Named groups in their stable order: explicit groups first, then groups
 *  that only arrived with sessions (for example from a cloud sync). */
export function namedGroupOrder(sessions: Session[], extraGroups: string[]): string[] {
  const out: string[] = [];
  for (const g of extraGroups) {
    if (g && out.indexOf(g) < 0) out.push(g);
  }
  for (const s of sessions) {
    if (s.group && out.indexOf(s.group) < 0) out.push(s.group);
  }
  return out;
}

/** Resolve the saved token order against the current data. Stale tokens are
 *  ignored; groups missing from the saved order are appended in group order;
 *  newly seen ungrouped sessions go to the top so a freshly saved or synced
 *  ungrouped session stays visible (matching the pre-mixed default). */
export function effectiveRootOrder(stored: string[], sessions: Session[], groups: string[]): string[] {
  const groupSet = new Set(groups);
  const ungrouped = sessions.filter((s) => s.group === "");
  const ungroupedIds = new Set(ungrouped.map((s) => s.id));
  const placedGroups = new Set<string>();
  const placedSessions = new Set<string>();
  const middle: string[] = [];
  for (const raw of stored) {
    const name = raw.startsWith("g:") ? raw.slice(2) : "";
    const id = raw.startsWith("s:") ? raw.slice(2) : "";
    if (name !== "") {
      if (!groupSet.has(name) || placedGroups.has(name)) continue;
      placedGroups.add(name);
      middle.push(groupToken(name));
    } else if (id !== "") {
      if (!ungroupedIds.has(id) || placedSessions.has(id)) continue;
      placedSessions.add(id);
      middle.push(sessionToken(id));
    }
  }
  const leading = ungrouped.filter((s) => !placedSessions.has(s.id)).map((s) => sessionToken(s.id));
  const trailing = groups.filter((g) => !placedGroups.has(g)).map((g) => groupToken(g));
  return [...leading, ...middle, ...trailing];
}
