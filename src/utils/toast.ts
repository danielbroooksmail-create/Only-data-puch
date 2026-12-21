export interface ToastItem {
  id: string;
  message: string;
}

type ToastListener = (toasts: ToastItem[]) => void;

let currentToasts: ToastItem[] = [];
const listeners = new Set<ToastListener>();
const timers = new Map<string, number>();

function emit() {
  for (const listener of listeners) {
    listener(currentToasts);
  }
}

export function dismissToast(id: string): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(id);
  }
  const next = currentToasts.filter((t) => t.id !== id);
  if (next.length !== currentToasts.length) {
    currentToasts = next;
    emit();
  }
}

export function showToast(message: string, durationMs = 4000): string {
  const trimmed = message.trim();
  if (!trimmed) return '';

  // Clear existing timers so only the latest confirmation displays cleanly at bottom-center
  for (const timer of timers.values()) {
    window.clearTimeout(timer);
  }
  timers.clear();

  const id = `toast_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  currentToasts = [{ id, message: trimmed }];
  emit();

  if (durationMs > 0 && typeof window !== 'undefined') {
    const timer = window.setTimeout(() => {
      dismissToast(id);
    }, durationMs);
    timers.set(id, timer);
  }

  return id;
}

export function subscribeToasts(listener: ToastListener): () => void {
  listeners.add(listener);
  listener(currentToasts);
  return () => {
    listeners.delete(listener);
  };
}
