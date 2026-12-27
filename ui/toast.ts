// A single lightweight toast shown at the top center of the window.
// Every success copy/save/delete action reports through this store, and the
// last message auto-dismisses after a short pause.
import { signal } from "nsgo";

export type ToastTone = "success" | "error" | "info";

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

/** How long a toast stays on screen before it dismisses itself. */
export const TOAST_DURATION = 3200;

const current = signal<ToastItem | null>(null);
let seq = 0;
let timer: number | null = null;

function stopTimer() {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

export const toast = {
  current,
  show(message: string, tone: ToastTone = "success") {
    const text = message.trim();
    if (text === "") return;
    seq += 1;
    const item: ToastItem = { id: seq, message: text, tone };
    current.set(item);
    stopTimer();
    timer = setTimeout(() => {
      timer = null;
      const cur = current();
      if (cur && cur.id === item.id) current.set(null);
    }, TOAST_DURATION) as unknown as number;
  },
  dismiss() {
    stopTimer();
    current.set(null);
  },
};
