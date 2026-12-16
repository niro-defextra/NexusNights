import { useEffect, useRef, useState } from 'react';
import { useAuth, type WatchLaterItem } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { Check, ChevronDown, Clock, Plus } from '../components/Icons';

interface Props {
  item: Omit<WatchLaterItem, 'addedAt'>;
  className?: string;
  compact?: boolean;
}

/** A profile-scoped save button used on title pages, with custom list picker. */
export function WatchLaterButton({ item, className = '', compact = false }: Props) {
  const { lang } = useI18n();
  const auth = useAuth();
  const ar = lang === 'ar';
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  const saved = auth.watchLater.some((x) => x.id === item.id);
  const customLists = auth.customLists ?? [];

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (saved) await auth.removeWatchLater(item.id);
      else await auth.addWatchLater(item);
    } finally {
      setBusy(false);
    }
  };

  const toggleCustomList = async (listId: string, existsInList: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (existsInList) await auth.removeFromCustomList(listId, item.id);
      else await auth.addToCustomList(listId, item);
    } finally {
      setBusy(false);
    }
  };

  const createAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || busy) return;
    setBusy(true);
    try {
      const created = await auth.createCustomList(newName);
      if (created) {
        await auth.addToCustomList(created.id, item);
        setNewName('');
      }
    } finally {
      setBusy(false);
    }
  };

  const label = saved ? (ar ? 'في قائمتي' : 'In your list') : ar ? 'قائمتي' : 'Watch later';

  if (compact) {
    return (
      <button
        type="button"
        onClick={() => void toggle()}
        aria-pressed={saved}
        title={label}
        className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition-colors ${
          saved ? 'text-gilt' : 'text-dust hover:text-bone'
        } ${className}`}
      >
        {saved ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
        <span>{label}</span>
      </button>
    );
  }

  return (
    <div ref={wrapRef} className={`relative inline-flex items-center ${className}`}>
      <button
        type="button"
        onClick={() => void toggle()}
        aria-pressed={saved}
        disabled={busy}
        className={`inline-flex h-11 items-center gap-2 border px-4 text-sm font-semibold backdrop-blur-md transition-all duration-200 active:scale-[0.98] disabled:opacity-50 sm:h-12 ${
          auth.activeProfile ? 'rounded-s-xl' : 'rounded-xl'
        } ${
          saved
            ? 'border-gilt/45 bg-gilt/10 text-gilt'
            : 'border-white/15 bg-white/[0.08] text-bone hover:border-white/30 hover:bg-white/[0.14]'
        }`}
      >
        {saved ? <Check className="size-4" /> : <Clock className="size-4" />}
        <span>{label}</span>
      </button>

      {auth.activeProfile && (
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-expanded={menuOpen}
          aria-label={ar ? 'إضافة لقائمة مخصصة' : 'Save to custom list'}
          title={ar ? 'القوائم المخصصة' : 'Custom lists'}
          className="inline-flex h-11 items-center justify-center rounded-e-xl border border-s-0 border-white/15 bg-white/[0.08] px-2.5 text-bone backdrop-blur-md transition hover:border-white/30 hover:bg-white/[0.14] sm:h-12"
        >
          <ChevronDown className="size-4" />
        </button>
      )}

      {menuOpen && (
        <div className="absolute start-0 top-full z-40 mt-2 w-64 rounded-xl border border-white/15 bg-coal/95 p-2 shadow-2xl backdrop-blur-xl">
          <p className="px-2 py-1 text-[0.65rem] font-semibold uppercase tracking-[0.16em] text-gilt/80">
            {ar ? 'القوائم المخصصة' : 'Custom lists'}
          </p>
          <div className="mt-1 max-h-48 space-y-1 overflow-y-auto">
            {customLists.map((list) => {
              const inList = list.items.some((x) => x.id === item.id);
              return (
                <button
                  key={list.id}
                  type="button"
                  onClick={() => void toggleCustomList(list.id, inList)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-start text-xs font-medium text-bone transition hover:bg-white/10"
                >
                  <span className="truncate">{list.name}</span>
                  {inList ? <Check className="size-3.5 shrink-0 text-gilt" /> : <Plus className="size-3.5 shrink-0 text-dust" />}
                </button>
              );
            })}
            {customLists.length === 0 && (
              <p className="px-2.5 py-2 text-xs text-dust">
                {ar ? 'لا توجد قوائم مخصصة بعد.' : 'No custom lists yet.'}
              </p>
            )}
          </div>
          {customLists.length < 12 && (
            <form onSubmit={(e) => void createAndAdd(e)} className="mt-2 flex items-center gap-1.5 border-t border-white/10 pt-2">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                maxLength={40}
                placeholder={ar ? 'قائمة جديدة...' : 'New list...'}
                className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/50 px-2.5 py-1.5 text-xs text-bone outline-none focus:border-gilt"
              />
              <button type="submit" className="rounded-lg bg-blood px-2.5 py-1.5 text-xs font-bold text-white hover:bg-blood-hot">
                +
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
