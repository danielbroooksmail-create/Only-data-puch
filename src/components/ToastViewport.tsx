import { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import {
  dismissToast,
  subscribeToasts,
  type ToastItem,
} from '../utils/toast.ts';

export function ToastViewport() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    return subscribeToasts(setToasts);
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-atomic="true"
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[100] flex flex-col items-center gap-2 px-4 pointer-events-none max-w-[95vw]"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className="pointer-events-auto toast-enter flex items-center gap-3 rounded-lg bg-slate-900 dark:bg-slate-800 text-white border border-slate-700/80 shadow-xl px-4 py-2.5 min-w-[280px] max-w-md"
        >
          <span
            aria-hidden="true"
            className="h-5 w-5 rounded-full bg-emerald-500 text-slate-950 flex items-center justify-center shrink-0"
          >
            <Check className="h-3.5 w-3.5 stroke-[2.5]" />
          </span>
          <span className="text-xs sm:text-sm font-medium text-white flex-1">
            {toast.message}
          </span>
          <button
            type="button"
            onClick={() => dismissToast(toast.id)}
            aria-label="Dismiss notification"
            className="p-0.5 rounded text-slate-400 hover:text-white transition-colors shrink-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
