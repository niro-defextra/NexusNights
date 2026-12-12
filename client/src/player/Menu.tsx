import type { ReactNode } from 'react';
import { Check } from '../components/Icons';

export interface MenuItem { id: string; label: string; hint?: string }

export function ControlButton({ 
  label, 
  onClick, 
  children, 
  active = false, 
  indicator = false,
  disabled = false,
  onDisabledClick,
  wide = false,
  className = '' 
}: { 
  label: string; 
  onClick: () => void; 
  children: ReactNode; 
  active?: boolean; 
  indicator?: boolean;
  disabled?: boolean;
  onDisabledClick?: () => void;
  wide?: boolean;
  className?: string 
}) {
  const handleClick = () => {
    if (disabled && onDisabledClick) {
      onDisabledClick();
    } else if (!disabled) {
      onClick();
    }
  };

  const sizeClass = wide ? 'h-11 sm:h-9 min-w-11 sm:min-w-9 px-2.5 gap-1.5' : 'size-11 sm:size-9';

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e) => { e.stopPropagation(); handleClick(); }}
      className={`relative inline-flex ${sizeClass} items-center justify-center rounded-lg transition-colors duration-150 hover:bg-white/12 active:bg-white/18 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt ${active ? 'bg-white/12 text-bone' : 'text-bone/85 hover:text-white'} ${disabled ? 'opacity-40 cursor-not-allowed' : ''} ${className}`}
    >
      {children}
      {indicator && (
        <span
          aria-hidden="true"
          className="absolute bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-gilt"
        />
      )}
    </button>
  );
}

/** Unified obsidian glass popover opening above or below its control trigger. */
export function Menu({
  title,
  items,
  selected,
  onSelect,
  headerRight,
  body,
  footer,
  placement = 'bottom',
}: {
  title: string;
  items: MenuItem[];
  selected: string;
  onSelect: (id: string) => void;
  headerRight?: ReactNode;
  body?: ReactNode;
  footer?: ReactNode;
  placement?: 'bottom' | 'top';
}) {
  const positionClass = placement === 'top'
    ? 'top-[calc(100%+0.5rem)] end-0'
    : 'bottom-[calc(100%+0.75rem)] end-0';

  return (
    <div
      role="menu"
      onClick={(e) => e.stopPropagation()}
      className={`absolute ${positionClass} z-30 max-h-[min(23rem,60cqh)] min-w-[14.5rem] max-w-[min(22rem,calc(100vw-2rem),85cqw)] overflow-y-auto scrollbar-thin rounded-xl border border-white/12 bg-coal/95 p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.88)]`}
    >
      <div className="mb-1 flex items-center justify-between gap-2 border-b border-white/10 px-2.5 pb-2 pt-2">
        <p className="text-[11px] font-semibold tracking-wide text-dust/90">{title}</p>
        {headerRight}
      </div>
      {body ?? (
        <div className="flex flex-col gap-0.5">
          {items.map((it) => (
            <button
              key={it.id}
              role="menuitemradio"
              aria-checked={it.id === selected}
              onClick={() => onSelect(it.id)}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-xs sm:text-[13px] transition-colors duration-150 ${
                it.id === selected
                  ? 'bg-white/10 text-bone font-medium'
                  : 'text-dust hover:bg-white/[0.06] hover:text-bone'
              }`}
            >
              <span className="flex size-3.5 shrink-0 items-center justify-center text-gilt">
                {it.id === selected && <Check className="size-3.5" />}
              </span>
              <span className="min-w-0 flex-1 truncate" dir="auto">{it.label}</span>
              {it.hint && <span className="shrink-0 font-mono text-[11px] tabular-nums text-dust/75">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
      {footer}
    </div>
  );
}
