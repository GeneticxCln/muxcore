import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const GROUPS: Array<{ title: string; items: Array<{ keys: string[]; label: string }> }> = [
  {
    title: 'Global Navigation & Search',
    items: [
      { keys: ['Ctrl', 'K'], label: 'Open Global Search & Command Palette (channels, VOD, EPG)' },
      { keys: ['/'], label: 'Quick-open Global Search (outside inputs)' },
      { keys: ['?'], label: 'Toggle this Keyboard Shortcuts overlay' },
      { keys: ['Esc'], label: 'Close active dialog or theater player' }
    ]
  },
  {
    title: 'Theater & Docked Mini-Player',
    items: [
      { keys: ['I'], label: 'Dock / Expand Mini-Player (watch while browsing)' },
      { keys: ['['], label: 'Zap to Previous channel in queue' },
      { keys: [']'], label: 'Zap to Next channel in queue' },
      { keys: ['←', '→'], label: 'Zap Previous / Next Live TV channel (theater mode)' },
      { keys: ['Space'], label: 'Play / Pause stream' },
      { keys: ['M'], label: 'Mute / Unmute audio' },
      { keys: ['F'], label: 'Toggle Fullscreen' }
    ]
  }
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-modal-id="confirm"],[data-modal-id="token"]')) return;
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      data-modal-layer="top"
      data-modal-id="shortcuts"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts"
    >
      <div
        className="oled-card w-full max-w-lg rounded-2xl p-5 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 accent-text" />
            <h3 className="text-sm font-semibold text-zinc-100">Keyboard Shortcuts</h3>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 cursor-pointer"
            aria-label="Close shortcuts"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4">
          {GROUPS.map((group) => (
            <div key={group.title} className="space-y-2">
              <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                {group.title}
              </div>
              <div className="space-y-1.5">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/60 px-3 py-2 text-xs"
                  >
                    <span className="text-zinc-300">{item.label}</span>
                    <span className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="rounded border border-white/[0.12] bg-[#0b0d12] px-1.5 py-0.5 text-[10px] font-mono text-zinc-200"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
