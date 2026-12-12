import { useState } from 'react';
import { useAuth, type WatchLaterItem } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { Check, Clock, Plus } from '../components/Icons';

interface Props {
  item: Omit<WatchLaterItem, 'addedAt'>;
  className?: string;
  compact?: boolean;
}

/** A profile-scoped save button used on title pages. */
export function WatchLaterButton({ item, className = '', compact = false }: Props) {
  const { lang } = useI18n();
  const auth = useAuth();
  const ar = lang === 'ar';
  const [busy, setBusy] = useState(false);
  const saved = auth.watchLater.some((x) => x.id === item.id);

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
    <button
      type="button"
      onClick={() => void toggle()}
      aria-pressed={saved}
      disabled={busy}
      className={`inline-flex h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold backdrop-blur-md transition-all duration-200 active:scale-[0.98] disabled:opacity-50 sm:h-12 ${
        saved
          ? 'border-gilt/45 bg-gilt/10 text-gilt'
          : 'border-white/15 bg-white/[0.08] text-bone hover:border-white/30 hover:bg-white/[0.14]'
      } ${className}`}
    >
      {saved ? <Check className="size-4" /> : <Clock className="size-4" />}
      <span>{label}</span>
    </button>
  );
}
