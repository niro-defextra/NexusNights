import { useEffect, useRef, useState } from 'react';
import { BASE, u } from '../api';
import { useAuth } from '../auth/AuthContext';
import { apiFetch } from '../auth/token';
import { useI18n } from '../i18n';
import { go } from '../router';

export interface EpisodeAlert {
  id: string;
  tmdbId: number;
  title: string;
  season: number;
  episode: number;
  episodeName: string | null;
  airDate: string;
  posterUrl: string | null;
  watchId: string;
}

const SEEN_STORAGE_KEY = 'nexusnight_seen_episodes_v1';

function loadSeen(scope: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(`${SEEN_STORAGE_KEY}:${scope}`) ?? '[]');
    return Array.isArray(raw) ? new Set(raw.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function saveSeen(scope: string, seen: Set<string>): void {
  try {
    localStorage.setItem(`${SEEN_STORAGE_KEY}:${scope}`, JSON.stringify([...seen].slice(-100)));
  } catch { /* ignore */ }
}

export function EpisodeNotifications() {
  const { lang } = useI18n();
  const auth = useAuth();
  const ar = lang === 'ar';
  const scope = auth.activeProfile?.id || auth.user?.id || '';

  const [open, setOpen] = useState(false);
  const [alerts, setAlerts] = useState<EpisodeAlert[]>([]);
  const [seen, setSeen] = useState<Set<string>>(() => (scope ? loadSeen(scope) : new Set()));
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scope || auth.mode !== 'account') {
      setAlerts([]);
      return;
    }
    setSeen(loadSeen(scope));
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch(`${BASE}/api/notifications/episodes?lang=${encodeURIComponent(lang)}`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data.notifications)) {
          setAlerts(data.notifications);
        }
      } catch { /* best effort */ }
    })();
    return () => { cancelled = true; };
  }, [scope, auth.mode, lang]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  if (!scope || auth.mode !== 'account') return null;

  const unseenCount = alerts.filter((a) => !seen.has(a.id)).length;

  const markAllSeen = () => {
    const next = new Set(seen);
    for (const a of alerts) next.add(a.id);
    setSeen(next);
    saveSeen(scope, next);
  };

  const openAlert = (a: EpisodeAlert) => {
    const next = new Set(seen);
    next.add(a.id);
    setSeen(next);
    saveSeen(scope, next);
    setOpen(false);
    go.watch(a.watchId);
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={ar ? 'إشعارات الحلقات الجديدة' : 'New episode alerts'}
        title={ar ? 'حلقات جديدة' : 'New episodes'}
        className="relative flex min-h-[28px] min-w-[28px] items-center justify-center rounded-full border border-white/10 bg-white/5 text-dust transition-colors hover:border-gilt/30 hover:bg-gilt/15 hover:text-gilt"
      >
        <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unseenCount > 0 && (
          <span className="absolute -end-1 -top-1 flex min-w-[14px] items-center justify-center rounded-full bg-blood px-1 text-[0.55rem] font-bold leading-4 text-white">
            {unseenCount > 9 ? '9+' : unseenCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute end-0 top-[calc(100%+0.6rem)] z-50 w-[min(21rem,90vw)] overflow-hidden rounded-2xl border border-white/10 bg-coal/95 shadow-2xl backdrop-blur-xl animate-fade">
          <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5">
            <h3 className="font-display text-xs font-semibold uppercase tracking-[0.16em] text-bone">
              {ar ? 'حلقات جديدة' : 'New Episodes'}
            </h3>
            {unseenCount > 0 && (
              <button
                type="button"
                onClick={markAllSeen}
                className="text-[0.68rem] font-medium text-gilt hover:underline"
              >
                {ar ? 'تحديد الكل كمقروء' : 'Mark all read'}
              </button>
            )}
          </div>

          <ul className="max-h-72 overflow-y-auto p-1.5">
            {alerts.length === 0 ? (
              <li className="px-3 py-6 text-center text-xs text-dust">
                {ar ? 'لا توجد حلقات جديدة لمسلسلاتك المتابعة حالياً.' : 'No new episodes for your followed series right now.'}
              </li>
            ) : (
              alerts.map((a) => {
                const unread = !seen.has(a.id);
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      onClick={() => openAlert(a)}
                      className={`flex w-full items-center gap-2.5 rounded-xl p-2 text-start transition hover:bg-white/[0.06] ${
                        unread ? 'bg-blood/[0.08]' : ''
                      }`}
                    >
                      {a.posterUrl ? (
                        <img src={u(a.posterUrl)} alt="" className="h-12 w-8 shrink-0 rounded object-cover ring-1 ring-white/10" />
                      ) : (
                        <div className="h-12 w-8 shrink-0 rounded bg-white/10" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p dir="auto" className="truncate text-xs font-semibold text-bone">
                          {a.title}
                        </p>
                        <p className="mt-0.5 truncate text-[0.68rem] text-gilt">
                          {ar ? `موسم ${a.season} · حلقة ${a.episode}` : `S${a.season} E${a.episode}`}
                          {a.episodeName ? ` · ${a.episodeName}` : ''}
                        </p>
                        <p className="text-[0.62rem] text-dust/70">{a.airDate}</p>
                      </div>
                      {unread && <span className="size-2 shrink-0 rounded-full bg-blood-hot" />}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
