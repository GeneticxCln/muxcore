import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

export interface ToastItem {
  id: number;
  msg: string;
  level: 'ok' | 'warn' | 'bad' | 'info';
}

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
  onHoverChange?: (hovering: boolean) => void;
  /** Lift toasts above the docked mini-player so they never cover its controls */
  dockOffset?: boolean;
}

export function ToastStack({ toasts, onDismiss, onHoverChange, dockOffset = false }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      className={`fixed right-4 z-[65] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] sm:w-auto pointer-events-none ${
        dockOffset ? 'bottom-[18.5rem]' : 'bottom-4'
      }`}
      aria-live="polite"
      aria-atomic="false"
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
    >
      {toasts.map((t) => {
        const Icon =
          t.level === 'ok'
            ? CheckCircle2
            : t.level === 'bad'
              ? XCircle
              : t.level === 'warn'
                ? AlertTriangle
                : Info;
        const tone =
          t.level === 'ok'
            ? 'border-emerald-500/40 bg-emerald-950/92 text-emerald-100'
            : t.level === 'bad'
              ? 'border-rose-500/45 bg-rose-950/92 text-rose-100'
              : t.level === 'warn'
                ? 'border-amber-500/40 bg-amber-950/92 text-amber-100'
                : 'border-sky-500/35 bg-zinc-950/95 text-sky-100';
        const iconTone =
          t.level === 'ok'
            ? 'text-emerald-400'
            : t.level === 'bad'
              ? 'text-rose-400'
              : t.level === 'warn'
                ? 'text-amber-400'
                : 'text-sky-400';

        return (
          <div
            key={t.id}
            role={t.level === 'bad' ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur-md ${tone}`}
          >
            <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconTone}`} />
            <span className="flex-1 leading-snug break-words">{t.msg}</span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="shrink-0 text-current/60 hover:text-current transition cursor-pointer mt-0.5"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
