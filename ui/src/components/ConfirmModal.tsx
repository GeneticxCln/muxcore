import { useEffect, useState } from 'react';
import { AlertTriangle, ShieldAlert, X } from 'lucide-react';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warn' | 'primary';
}

type PendingConfirm = ConfirmOptions & {
  resolve: (accepted: boolean) => void;
};

let listener: ((req: PendingConfirm | null) => void) | null = null;
let activeResolve: ((accepted: boolean) => void) | null = null;

/**
 * Promise-based global confirmation dialog backed by <ConfirmDialogHost /> in App.tsx.
 */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (!listener) {
    return Promise.resolve(window.confirm(`${options.title}\n\n${options.message}`));
  }
  if (activeResolve) {
    activeResolve(false);
    activeResolve = null;
  }
  return new Promise<boolean>((resolve) => {
    activeResolve = resolve;
    listener?.({
      ...options,
      resolve: (val) => {
        activeResolve = null;
        listener?.(null);
        resolve(val);
      }
    });
  });
}

export function ConfirmDialogHost() {
  const [req, setReq] = useState<PendingConfirm | null>(null);

  useEffect(() => {
    listener = setReq;
    return () => {
      listener = null;
      if (activeResolve) {
        activeResolve(false);
        activeResolve = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        req.resolve(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [req]);

  if (!req) return null;

  const tone = req.tone || 'danger';
  const Icon = tone === 'danger' ? ShieldAlert : AlertTriangle;
  const confirmBtnCls =
    tone === 'danger'
      ? 'bg-rose-500 text-black hover:bg-rose-400'
      : tone === 'warn'
        ? 'bg-amber-500 text-black hover:bg-amber-400'
        : 'bg-sky-500 text-black hover:bg-sky-400';
  const iconWrapCls =
    tone === 'danger'
      ? 'border-rose-500/35 bg-rose-500/15 text-rose-300'
      : tone === 'warn'
        ? 'border-amber-500/35 bg-amber-500/15 text-amber-300'
        : 'border-sky-500/35 bg-sky-500/15 text-sky-300';

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      data-modal-layer="top"
      data-modal-id="confirm"
      onClick={() => req.resolve(false)}
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div
        className="oled-card w-full max-w-md rounded-2xl p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${iconWrapCls}`}>
              <Icon className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h3 id="confirm-dialog-title" className="text-sm font-bold text-zinc-100">
                {req.title}
              </h3>
              <p className="text-xs text-zinc-400 mt-1 leading-relaxed whitespace-pre-line">{req.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => req.resolve(false)}
            className="text-zinc-500 hover:text-zinc-200 transition cursor-pointer"
            aria-label="Cancel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => req.resolve(false)}
            className="rounded-lg border border-white/[0.1] bg-black px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/[0.06] transition cursor-pointer"
          >
            {req.cancelLabel || 'Cancel'}
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => req.resolve(true)}
            className={`rounded-lg px-4 py-1.5 text-xs font-bold transition cursor-pointer ${confirmBtnCls}`}
          >
            {req.confirmLabel || 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
}
