import { useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems?: number;
  pageSize?: number;
  pageSizeOptions?: number[];
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextSize: number) => void;
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  pageSize,
  pageSizeOptions,
  onPageChange,
  onPageSizeChange
}: PaginationBarProps) {
  const [jumpText, setJumpText] = useState('');

  if (totalPages <= 1 && !onPageSizeChange) return null;

  const go = (next: number) => {
    const clamped = Math.max(1, Math.min(totalPages, next));
    if (clamped !== page) {
      onPageChange(clamped);
      const scroller = document.querySelector('[data-main-scroll]') as HTMLElement | null;
      if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number.parseInt(jumpText, 10);
    if (Number.isFinite(n)) {
      go(n);
      setJumpText('');
    }
  };

  return (
    <div className="oled-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-xs">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => go(1)}
          disabled={page <= 1}
          className="rounded-lg border border-white/[0.08] bg-black p-1.5 text-zinc-300 disabled:opacity-35 hover:bg-white/[0.06] cursor-pointer"
          title="First page"
          aria-label="First page"
        >
          <ChevronsLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => go(page - 1)}
          disabled={page <= 1}
          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-zinc-300 disabled:opacity-35 hover:bg-white/[0.06] cursor-pointer"
        >
          <ChevronLeft className="w-3.5 h-3.5" /> Prev
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3 font-mono text-zinc-400">
        <span>
          Page <strong className="text-zinc-200">{page}</strong> / {totalPages}
          {totalItems !== undefined ? ` (${totalItems.toLocaleString()} total)` : ''}
        </span>
        {totalPages > 2 && (
          <form onSubmit={handleJump} className="inline-flex items-center gap-1">
            <input
              type="number"
              min={1}
              max={totalPages}
              value={jumpText}
              onChange={(e) => setJumpText(e.target.value)}
              placeholder="Go #"
              className="w-16 rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-200 placeholder-zinc-600 outline-none focus:border-sky-500/60"
            />
          </form>
        )}
        {onPageSizeChange && pageSizeOptions && pageSize && (
          <select
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-300 outline-none"
            aria-label="Items per page"
          >
            {pageSizeOptions.map((n) => (
              <option key={n} value={n}>
                {n} / page
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => go(page + 1)}
          disabled={page >= totalPages}
          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-zinc-300 disabled:opacity-35 hover:bg-white/[0.06] cursor-pointer"
        >
          Next <ChevronRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => go(totalPages)}
          disabled={page >= totalPages}
          className="rounded-lg border border-white/[0.08] bg-black p-1.5 text-zinc-300 disabled:opacity-35 hover:bg-white/[0.06] cursor-pointer"
          title="Last page"
          aria-label="Last page"
        >
          <ChevronsRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
