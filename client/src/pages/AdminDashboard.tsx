/**
 * Unified Admin Console, Provider Control & Runtime Telemetry
 *
 * Access via ADMIN_TOKEN or Discord Admin Session (ADMIN_DISCORD_ID)
 * Navigate to: /#/admin or /#/providers (opens directly on Providers tab)
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useI18n } from '../i18n';
import {
  Activity,
  Check,
  Clock,
  ExternalLink,
  Film,
  Globe,
  Lock,
  RefreshCw,
  Search,
  Spinner,
  TrendingUp,
  Tv,
  Users,
} from '../components/Icons';
import { u } from '../api';
import { useAuth } from '../auth/AuthContext';
import { nativeStorage } from '../native/platform';
import { registerBackHandler } from '../native/back-button';
import { go } from '../router';
import type { DashboardStats } from '../components/admin/admin-types';
import { ProvidersPanel } from '../components/admin/ProvidersPanel';
import { SystemPanel } from '../components/admin/SystemPanel';

const STORAGE_KEY = 'nexusnight_admin_token';
const DISCORD_TOKEN_KEY = 'nexusnight_token';

export type AdminTabId = 'live' | 'content' | 'providers' | 'system';
const TAB_ORDER: AdminTabId[] = ['live', 'content', 'providers', 'system'];

function useAdminToken() {
  const [token, setTokenState] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    nativeStorage
      .get(STORAGE_KEY)
      .then((saved) => {
        if (saved && saved !== token) setTokenState(saved);
      })
      .catch(() => {});
  }, []);

  const save = (t: string) => {
    try {
      if (t) {
        localStorage.setItem(STORAGE_KEY, t);
        void nativeStorage.set(STORAGE_KEY, t);
      } else {
        localStorage.removeItem(STORAGE_KEY);
        void nativeStorage.remove(STORAGE_KEY);
      }
    } catch {
      /* ignore */
    }
    setTokenState(t);
  };
  return [token, save] as const;
}

function TokenLoginScreen({ onVerified }: { onVerified: (token: string) => void }) {
  const { lang } = useI18n();
  const { user, login } = useAuth();
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const verify = async (tToVerify?: string) => {
    const t = (tToVerify ?? input).trim();
    if (!t && !user) return;
    setLoading(true);
    setError(null);
    try {
      const discordToken = localStorage.getItem(DISCORD_TOKEN_KEY);
      const headers: Record<string, string> = {};
      if (t) {
        headers['x-admin-token'] = t;
        headers['Authorization'] = `Bearer ${t}`;
      } else if (discordToken) {
        headers['Authorization'] = `Bearer ${discordToken}`;
      }

      const res = await fetch(u('/api/admin/verify'), {
        method: 'POST',
        headers,
      });

      if (res.ok) {
        onVerified(t || (discordToken ?? 'session'));
      } else {
        setError(lang === 'ar' ? 'التوكن غير صحيح أو حسابك ليس أدمن' : 'Invalid admin token or unauthorized account');
      }
    } catch {
      setError(lang === 'ar' ? 'فشل الاتصال بالخادم' : 'Failed to connect to server');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="mb-7 text-center">
          <div className="mb-4 inline-flex size-16 items-center justify-center rounded-2xl border border-gilt/30 bg-gilt/10">
            <Lock className="size-8 text-gilt" />
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-bone">
            {lang === 'ar' ? 'لوحة الإدارة والتحكم' : 'Admin Console'}
          </h1>
          <p className="mt-1.5 text-sm text-dust">
            {lang === 'ar' ? 'تسجيل الدخول بصلاحيات المسؤول' : 'Sign in with administrator credentials'}
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-crypt/90 p-7 shadow-2xl">
          <label htmlFor="admin-token-input" className="mb-2 block text-xs font-semibold text-dust">
            {lang === 'ar' ? 'رمز الأدمن (Admin Token)' : 'Admin Token'}
          </label>
          <input
            id="admin-token-input"
            ref={ref}
            type="password"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void verify();
            }}
            placeholder={lang === 'ar' ? 'أدخل رمز الإدارة...' : 'Enter admin token...'}
            className="w-full rounded-xl border border-white/15 bg-black/50 px-4 py-3 font-mono text-sm text-bone placeholder:text-dust/70 focus:border-gilt focus:outline-none"
            dir="ltr"
          />

          {error && (
            <p role="alert" className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs font-medium text-rose-300">
              {error}
            </p>
          )}

          <button
            type="button"
            onClick={() => void verify()}
            disabled={loading || !input.trim()}
            className="mt-4 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-gilt px-6 py-3 text-sm font-bold text-ink transition hover:bg-gilt/90 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bone"
          >
            {loading ? <Spinner className="size-4" /> : <span>{lang === 'ar' ? 'دخول لوحة التحكم' : 'Authenticate & Enter'}</span>}
          </button>

          <div className="mt-6 border-t border-white/10 pt-5 text-center">
            <p className="mb-3 text-xs text-dust">
              {lang === 'ar' ? 'أو الدخول المباشر بحساب ديسكورد المسجل كأدمن:' : 'Or continue with an authorized Discord admin account:'}
            </p>
            {user ? (
              <button
                type="button"
                onClick={() => void verify('')}
                disabled={loading}
                className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-gilt/35 bg-gilt/10 py-2.5 text-xs font-bold text-gilt transition hover:bg-gilt/20"
              >
                <Users className="size-4" />
                <span>{lang === 'ar' ? `المتابعة كـ ${user.name}` : `Continue as ${user.name}`}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => login()}
                className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-indigo-500/35 bg-indigo-500/10 py-2.5 text-xs font-bold text-indigo-300 transition hover:bg-indigo-500/20"
              >
                <span>{lang === 'ar' ? 'تسجيل الدخول عبر Discord' : 'Sign in with Discord'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function resolveTabFromHash(fallback: AdminTabId): AdminTabId {
  try {
    const qIndex = window.location.hash.indexOf('?');
    if (qIndex >= 0) {
      const params = new URLSearchParams(window.location.hash.slice(qIndex));
      const tab = params.get('tab') as AdminTabId | null;
      if (tab && TAB_ORDER.includes(tab)) return tab;
    }
  } catch {
    /* ignore */
  }
  return fallback;
}

export function AdminDashboard({ initialTab = 'live' }: { initialTab?: AdminTabId }) {
  const { lang } = useI18n();
  const { user, isAdmin, refreshAdmin } = useAuth();
  const [token, saveToken] = useAdminToken();
  const [verified, setVerified] = useState(false);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [activeTab, setActiveTab] = useState<AdminTabId>(() => resolveTabFromHash(initialTab));
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [watcherQuery, setWatcherQuery] = useState('');
  const tabRefs = useRef<Partial<Record<AdminTabId, HTMLButtonElement | null>>>({});

  const ar = lang === 'ar';

  useEffect(() => {
    setActiveTab(resolveTabFromHash(initialTab));
  }, [initialTab]);

  useEffect(() => {
    return registerBackHandler(() => {
      go.home();
      return true;
    });
  }, []);

  const getAuthHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (token) {
      headers['x-admin-token'] = token;
      headers['Authorization'] = `Bearer ${token}`;
    }
    const discordToken = localStorage.getItem(DISCORD_TOKEN_KEY);
    if (discordToken && !token) {
      headers['Authorization'] = `Bearer ${discordToken}`;
    }
    return headers;
  }, [token]);

  useEffect(() => {
    const verifyAuth = async () => {
      try {
        const res = await fetch(u('/api/admin/verify'), {
          method: 'POST',
          headers: getAuthHeaders(),
        });
        if (res.ok) {
          setVerified(true);
        } else if (token) {
          saveToken('');
        }
      } catch {
        /* ignore */
      }
    };

    if (token || isAdmin || user) {
      void verifyAuth();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, isAdmin, user]);

  const handleVerified = (t: string) => {
    saveToken(t);
    setVerified(true);
    void refreshAdmin();
  };

  const loadStats = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const response = await fetch(u('/api/admin/stats'), {
          headers: getAuthHeaders(),
        });
        if (!response.ok) {
          if (response.status === 401) {
            saveToken('');
            setVerified(false);
            return;
          }
          throw new Error(ar ? 'فشل تحميل بيانات لوحة التحكم' : 'Failed to fetch dashboard stats');
        }
        const data = (await response.json()) as DashboardStats;
        setStats(data);
        setError(null);
      } catch (err: any) {
        setError(err?.message || (ar ? 'خطأ في الاتصال بالخادم' : 'Server connection error'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [getAuthHeaders, ar],
  );

  useEffect(() => {
    if (!verified) return;
    void loadStats();
  }, [verified, loadStats]);

  useEffect(() => {
    if (!verified || !autoRefresh) return;
    const interval = setInterval(() => void loadStats(true), 15_000);
    return () => clearInterval(interval);
  }, [verified, autoRefresh, loadStats]);

  const showNotification = useCallback((msg: string) => {
    setActionNotice(msg);
    setTimeout(() => setActionNotice(null), 4000);
  }, []);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex = -1;
    if (e.key === 'ArrowRight') nextIndex = (currentIndex + (ar ? -1 : 1) + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === 'ArrowLeft') nextIndex = (currentIndex + (ar ? 1 : -1) + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = TAB_ORDER.length - 1;
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextTab = TAB_ORDER[nextIndex];
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  if (!verified) return <TokenLoginScreen onVerified={handleVerified} />;

  if (loading && !stats) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner className="size-9 text-gilt" />
      </div>
    );
  }

  if (error && !stats) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="max-w-md rounded-2xl border border-white/10 bg-crypt/90 p-8 text-center">
          <h1 className="mb-3 text-xl font-bold text-blood-hot">{ar ? 'خطأ في الاتصال' : 'Connection Error'}</h1>
          <p className="mb-6 text-sm leading-relaxed text-dust">{error}</p>
          <div className="flex justify-center gap-3">
            <button
              type="button"
              onClick={() => void loadStats()}
              className="rounded-xl bg-gilt px-5 py-2.5 text-xs font-bold text-ink"
            >
              {ar ? 'إعادة المحاولة' : 'Retry'}
            </button>
            <button
              type="button"
              onClick={() => {
                saveToken('');
                setVerified(false);
              }}
              className="rounded-xl border border-white/15 px-5 py-2.5 text-xs text-dust"
            >
              {ar ? 'تسجيل الخروج' : 'Logout'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!stats) return null;

  const formatDuration = (seconds: number): string => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (ar) return hours > 0 ? `${hours} س ${minutes} د` : `${minutes} د`;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  };

  const fmt = (n: number) => new Intl.NumberFormat(ar ? 'ar-EG' : 'en-US').format(n);
  const healthyProviders = stats.providers.filter((p) => p.enabled && !p.inCooldown).length;
  const filteredWatchers = watcherQuery.trim()
    ? stats.liveWatchers.filter((w) =>
        `${w.title} ${w.userName || ''} ${w.country} ${w.provider || ''}`
          .toLowerCase()
          .includes(watcherQuery.trim().toLowerCase()),
      )
    : stats.liveWatchers;

  const tabs: Array<{ id: AdminTabId; label: string; count?: number }> = [
    { id: 'live', label: ar ? 'المتابعة المباشرة' : 'Live Radar', count: stats.liveWatchers.length },
    {
      id: 'content',
      label: ar ? 'المحتوى والبحث' : 'Content & Search',
      count: stats.mostWatchedMovies.length + stats.mostWatchedSeries.length,
    },
    { id: 'providers', label: ar ? 'المزودات والسنيفر' : 'Providers & Sniffer', count: stats.providers.length },
    { id: 'system', label: ar ? 'الغرف والأداء والسجل' : 'System, Rooms & Logs', count: stats.rooms.length },
  ];

  return (
    <div className="min-h-screen bg-ink px-[var(--pad)] pb-24 pt-20">
      <div className="mx-auto max-w-7xl">
        {/* Global Notification Toast */}
        {actionNotice && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-6 end-6 z-50 flex items-center gap-2 rounded-xl border border-gilt/40 bg-noir/95 px-4 py-3 text-xs font-semibold text-bone shadow-2xl"
          >
            <Check className="size-4 shrink-0 text-emerald-400" />
            <span>{actionNotice}</span>
          </div>
        )}

        {/* Command Header */}
        <div className="mb-6 flex flex-col justify-between gap-4 rounded-2xl border border-white/10 bg-crypt/85 p-5 md:flex-row md:items-center">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="size-2.5 rounded-full bg-emerald-400" aria-hidden="true" />
              <h1 className="font-display text-2xl font-bold tracking-tight text-bone">
                {ar ? 'لوحة الإدارة ومزودات البث' : 'Admin Console & Providers'}
              </h1>
            </div>
            <p className="mt-1 text-xs text-dust">
              {ar
                ? `المسؤول: ${user?.name || 'Admin'} · مراقبة الأداء والمزودات والمشاهدات`
                : `Signed in as ${user?.name || 'Admin'} · Streaming operations, providers, and runtime health`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <a
              href="/status"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-bone transition hover:border-gilt/50 hover:text-gilt"
            >
              <ExternalLink className="size-3.5" />
              <span>{ar ? 'صفحة الحالة العامة' : 'Public Status'}</span>
            </a>

            <button
              type="button"
              aria-pressed={autoRefresh}
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                autoRefresh
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-white/15 bg-white/[0.03] text-dust'
              }`}
            >
              <span className={`size-2 rounded-full ${autoRefresh ? 'bg-emerald-400' : 'bg-dust'}`} aria-hidden="true" />
              <span>{autoRefresh ? (ar ? 'تحديث حي (15ث)' : 'Live (15s)') : ar ? 'متوقف' : 'Paused'}</span>
            </button>

            <button
              type="button"
              onClick={() => void loadStats(true)}
              disabled={refreshing}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-gilt/40 bg-gilt/10 px-3.5 py-2 text-xs font-semibold text-gilt transition hover:bg-gilt/20 disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{ar ? 'تحديث' : 'Refresh'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                saveToken('');
                setVerified(false);
              }}
              className="min-h-[38px] rounded-xl border border-white/15 px-3.5 py-2 text-xs font-medium text-dust transition hover:bg-white/10 hover:text-bone"
            >
              {ar ? 'خروج' : 'Logout'}
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="mb-6 grid grid-cols-2 divide-y divide-white/10 overflow-hidden rounded-2xl border border-white/10 bg-crypt/70 lg:grid-cols-4 lg:divide-x lg:divide-y-0 rtl:lg:divide-x-reverse">
          <SummaryCell
            icon={<Activity className="size-4 text-emerald-400" />}
            label={ar ? 'يشاهدون البث حاليًا' : 'Live Watchers'}
            value={fmt(stats.liveWatchers.length)}
            sub={ar ? `${fmt(stats.activeSessions)} جلسة نشطة` : `${fmt(stats.activeSessions)} active sessions`}
          />
          <SummaryCell
            icon={<Clock className="size-4 text-blood-hot" />}
            label={ar ? 'وقت المشاهدة الإجمالي' : 'Total Watch Time'}
            value={formatDuration(stats.totalWatchTime)}
            sub={ar ? `${fmt(stats.totalViews)} تشغيل · ${fmt(stats.totalUsers)} زائر` : `${fmt(stats.totalViews)} plays · ${fmt(stats.totalUsers)} viewers`}
          />
          <SummaryCell
            icon={<TrendingUp className="size-4 text-gilt" />}
            label={ar ? 'مزودات البث الجاهزة' : 'Healthy Providers'}
            value={`${healthyProviders} / ${stats.providers.length}`}
            sub={
              stats.runtime
                ? `Event loop p95: ${stats.runtime.eventLoop.p95Ms}ms`
                : ar
                ? 'حالة المزودات'
                : 'Provider readiness'
            }
          />
          <SummaryCell
            icon={<Film className="size-4 text-sky-400" />}
            label={ar ? 'المكتبة والغرف' : 'Library & Rooms'}
            value={`${fmt(stats.library?.total ?? 0)}`}
            sub={ar ? `${stats.activeRooms} غرف مشاهدة نشطة` : `${stats.activeRooms} active watch rooms`}
          />
        </div>

        {/* Accessible Single-Row Tablist with Underline Indicator */}
        <div
          role="tablist"
          aria-label={ar ? 'أقسام لوحة الإدارة' : 'Admin console sections'}
          className="mb-6 flex overflow-x-auto border-b border-white/10 scrollbar-none"
        >
          {tabs.map((tab, index) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                id={`admin-tab-${tab.id}`}
                type="button"
                role="tab"
                tabIndex={selected ? 0 : -1}
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                className={`relative flex shrink-0 items-center gap-2 whitespace-nowrap px-5 py-3 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gilt ${
                  selected ? 'text-bone' : 'text-dust hover:text-bone'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] tabular-nums ${
                      selected ? 'bg-gilt/20 text-gilt' : 'bg-white/10 text-dust'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
                {selected && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-3 bottom-0 border-b-2 border-gilt"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* TAB 1: LIVE RADAR & WATCHERS */}
        {activeTab === 'live' && (
          <div role="tabpanel" aria-labelledby="admin-tab-live" className="space-y-6">
            <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
              <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2.5">
                  <Activity className="size-4 text-emerald-400" />
                  <h2 className="font-display text-base font-bold text-bone">
                    {ar ? 'يشاهدون البث الآن (Live Watchers)' : 'Watching Right Now'}
                  </h2>
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-emerald-300">
                    {stats.liveWatchers.length}
                  </span>
                </div>

                {stats.liveWatchers.length > 0 && (
                  <div className="relative w-full sm:w-64">
                    <label htmlFor="admin-watcher-search" className="sr-only">
                      {ar ? 'بحث في المشاهدين' : 'Filter watchers'}
                    </label>
                    <Search className="pointer-events-none absolute start-3 top-1/2 size-3.5 -translate-y-1/2 text-dust" />
                    <input
                      id="admin-watcher-search"
                      type="search"
                      value={watcherQuery}
                      onChange={(e) => setWatcherQuery(e.target.value)}
                      placeholder={ar ? 'تصفية حسب العنوان أو الدولة...' : 'Filter by title, user, provider...'}
                      className="w-full rounded-lg border border-white/10 bg-black/45 ps-8 pe-3 py-1.5 text-xs text-bone placeholder:text-dust/70 focus:border-gilt focus:outline-none"
                    />
                  </div>
                )}
              </div>

              {filteredWatchers.length === 0 ? (
                <div className="py-10 text-center text-dust">
                  <Film className="mx-auto mb-2.5 size-9 opacity-35" />
                  <p className="text-xs">
                    {stats.liveWatchers.length === 0
                      ? ar
                        ? 'لا يوجد بث نشط في هذه اللحظة. يظهر المشاهدون فور بدء أي تشغيل.'
                        : 'No active stream playback right now. Watchers appear automatically as streams start.'
                      : ar
                      ? 'لا توجد نتائج تطابق التصفية.'
                      : 'No live watchers match the filter.'}
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {filteredWatchers.map((w) => (
                    <div key={w.sessionId} className="rounded-xl border border-white/10 bg-black/40 p-4">
                      <div className="mb-3 flex gap-3">
                        {w.posterUrl ? (
                          <img
                            src={u(w.posterUrl)}
                            alt=""
                            className="size-14 shrink-0 rounded-lg border border-white/10 object-cover"
                          />
                        ) : (
                          <div className="flex size-14 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-dust">
                            <Film className="size-5" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-sm font-bold text-bone">{w.title}</h3>
                          {w.season && w.episode && (
                            <p className="mt-0.5 font-mono text-xs text-gilt">
                              S{w.season} E{w.episode}
                            </p>
                          )}
                          <div className="mt-1.5 flex items-center gap-2 text-[11px] text-dust">
                            <span className="flex items-center gap-1 font-mono">
                              <span>{w.flag}</span>
                              <span className="max-w-[90px] truncate">{w.country}</span>
                            </span>
                            <span>·</span>
                            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-bone">{w.device}</span>
                          </div>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between font-mono text-[11px] tabular-nums text-dust">
                          <span>
                            {formatDuration(w.currentTime)} / {formatDuration(w.duration)}
                          </span>
                          <span className="font-bold text-emerald-400">{w.progressPercent}%</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                            style={{ width: `${w.progressPercent}%` }}
                          />
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-white/5 pt-2 font-mono text-[11px] text-dust">
                        <span className="truncate">{w.userName || 'Guest'}</span>
                        <span className="font-semibold text-gilt">{w.provider || 'Direct'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
                <div className="mb-4 flex items-center gap-2">
                  <Globe className="size-4 text-sky-400" />
                  <h3 className="font-display text-base font-bold text-bone">
                    {ar ? 'التوزيع الجغرافي للزوار' : 'Visitor Geography'}
                  </h3>
                </div>
                {stats.trafficSources.length === 0 ? (
                  <p className="py-6 text-center text-xs text-dust">{ar ? 'لا توجد بيانات بعد' : 'No geographic data yet'}</p>
                ) : (
                  <div className="space-y-3">
                    {stats.trafficSources.slice(0, 8).map((src) => (
                      <div key={src.countryCode} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="flex items-center gap-2 font-medium text-bone">
                            <span>{src.flag}</span>
                            <span>{src.country}</span>
                          </span>
                          <span className="font-mono tabular-nums text-dust">
                            {fmt(src.count)} ({src.percentage}%)
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-white/5">
                          <div className="h-full rounded-full bg-sky-400" style={{ width: `${src.percentage}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
                <div className="mb-4 flex items-center gap-2">
                  <Tv className="size-4 text-emerald-400" />
                  <h3 className="font-display text-base font-bold text-bone">
                    {ar ? 'توزيع الأجهزة' : 'Device Breakdown'}
                  </h3>
                </div>
                {stats.deviceBreakdown.length === 0 ? (
                  <p className="py-6 text-center text-xs text-dust">{ar ? 'لا توجد بيانات بعد' : 'No device data yet'}</p>
                ) : (
                  <div className="space-y-3">
                    {stats.deviceBreakdown.map((dev) => (
                      <div key={dev.device} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-bone">{dev.device}</span>
                          <span className="font-mono tabular-nums text-dust">
                            {fmt(dev.count)} ({dev.percentage}%)
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-white/5">
                          <div className="h-full rounded-full bg-emerald-400" style={{ width: `${dev.percentage}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
              <div className="mb-4 flex items-center gap-2">
                <TrendingUp className="size-4 text-gilt" />
                <h3 className="font-display text-base font-bold text-bone">
                  {ar ? 'أحدث الأنشطة على المنصة' : 'Recent Activity Stream'}
                </h3>
              </div>
              {stats.recentActivity.length === 0 ? (
                <p className="py-6 text-center text-xs text-dust">{ar ? 'لا يوجد نشاط مسجل بعد' : 'No activity logged yet'}</p>
              ) : (
                <div className="max-h-80 space-y-2 overflow-y-auto">
                  {stats.recentActivity.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between gap-4 rounded-xl border border-white/5 bg-white/[0.03] px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="shrink-0">{ev.flag || ''}</span>
                        <div className="min-w-0">
                          <p className="truncate font-medium text-bone">
                            <span className="font-bold text-gilt">{ev.userName}</span>: {ev.action}
                          </p>
                          <span className="font-mono text-[10px] text-dust">
                            {ev.country} · {ev.device}
                          </span>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-dust">
                        {new Date(ev.timestamp).toLocaleTimeString(ar ? 'ar-EG' : 'en-US', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: TOP CONTENT & SEARCHES */}
        {activeTab === 'content' && (
          <div role="tabpanel" aria-labelledby="admin-tab-content" className="space-y-6">
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
                <div className="mb-4 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Film className="size-4 text-gilt" />
                    <h2 className="font-display text-base font-bold text-bone">
                      {ar ? 'الأفلام الأكثر مشاهدة' : 'Most Watched Movies'}
                    </h2>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-dust">
                    {stats.mostWatchedMovies.length}
                  </span>
                </div>
                {stats.mostWatchedMovies.length === 0 ? (
                  <p className="py-8 text-center text-xs text-dust">{ar ? 'لا توجد بيانات بعد' : 'No movie watch data yet'}</p>
                ) : (
                  <div className="max-h-[460px] space-y-2.5 overflow-y-auto">
                    {stats.mostWatchedMovies.map((m, i) => (
                      <div
                        key={m.id}
                        className="flex items-center gap-3 rounded-xl border border-white/5 bg-white/[0.03] p-2.5"
                      >
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-gilt/15 font-mono text-xs font-bold tabular-nums text-gilt">
                          #{i + 1}
                        </span>
                        {m.posterUrl && (
                          <img
                            src={u(m.posterUrl)}
                            alt=""
                            className="size-11 shrink-0 rounded-lg border border-white/10 object-cover"
                            loading="lazy"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-xs font-bold text-bone">{m.title}</h3>
                          <div className="mt-1 flex items-center gap-2 font-mono text-[11px] tabular-nums text-dust">
                            <span className="font-semibold text-emerald-400">
                              {fmt(m.watchCount)} {ar ? 'مشاهدة' : 'views'}
                            </span>
                            <span>·</span>
                            <span>{formatDuration(m.totalWatchTime)}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
                <div className="mb-4 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Tv className="size-4 text-sky-400" />
                    <h2 className="font-display text-base font-bold text-bone">
                      {ar ? 'المسلسلات الأكثر مشاهدة' : 'Most Watched Series'}
                    </h2>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-dust">
                    {stats.mostWatchedSeries.length}
                  </span>
                </div>
                {stats.mostWatchedSeries.length === 0 ? (
                  <p className="py-8 text-center text-xs text-dust">{ar ? 'لا توجد بيانات بعد' : 'No series watch data yet'}</p>
                ) : (
                  <div className="max-h-[460px] space-y-2.5 overflow-y-auto">
                    {stats.mostWatchedSeries.map((s, i) => (
                      <div
                        key={s.id}
                        className="flex items-center gap-3 rounded-xl border border-white/5 bg-white/[0.03] p-2.5"
                      >
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 font-mono text-xs font-bold tabular-nums text-sky-300">
                          #{i + 1}
                        </span>
                        {s.posterUrl && (
                          <img
                            src={u(s.posterUrl)}
                            alt=""
                            className="size-11 shrink-0 rounded-lg border border-white/10 object-cover"
                            loading="lazy"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-xs font-bold text-bone">{s.title}</h3>
                          <div className="mt-1 flex items-center gap-2 font-mono text-[11px] tabular-nums text-dust">
                            <span className="font-semibold text-sky-300">
                              {fmt(s.watchCount)} {ar ? 'مشاهدة' : 'views'}
                            </span>
                            <span>·</span>
                            <span>{formatDuration(s.totalWatchTime)}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Search className="size-4 text-gilt" />
                  <h3 className="font-display text-base font-bold text-bone">
                    {ar ? 'أكثر عبارات البحث' : 'Top Search Queries'}
                  </h3>
                </div>
                <span className="font-mono text-xs tabular-nums text-dust">{stats.topSearches.length}</span>
              </div>
              {stats.topSearches.length === 0 ? (
                <p className="py-6 text-center text-xs text-dust">{ar ? 'لم يتم تسجيل عمليات بحث بعد.' : 'No search queries logged yet.'}</p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                  {stats.topSearches.map((s, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between rounded-xl border border-white/5 bg-white/[0.03] px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-bone">{s.query}</p>
                        <p className="mt-0.5 font-mono text-[10px] tabular-nums text-dust">
                          {s.resultsCount} {ar ? 'نتائج' : 'results'}
                        </p>
                      </div>
                      <span className="ms-2 shrink-0 rounded-lg bg-gilt/15 px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-gilt">
                        {fmt(s.count)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: MERGED PROVIDERS & SNIFFER CONSOLE */}
        {activeTab === 'providers' && (
          <div role="tabpanel" aria-labelledby="admin-tab-providers">
            <ProvidersPanel
              stats={stats}
              getAuthHeaders={getAuthHeaders}
              onStatsRefresh={() => void loadStats(true)}
              onNotice={showNotification}
            />
          </div>
        )}

        {/* TAB 4: SYSTEM VITALS, ROOMS, MAINTENANCE & LOGS */}
        {activeTab === 'system' && (
          <div role="tabpanel" aria-labelledby="admin-tab-system">
            <SystemPanel
              stats={stats}
              getAuthHeaders={getAuthHeaders}
              onStatsRefresh={() => void loadStats(true)}
              onNotice={showNotification}
              formatDuration={formatDuration}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function SummaryCell({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="p-4">
      <div className="flex items-center gap-2 text-xs text-dust">
        {icon}
        <span>{label}</span>
      </div>
      <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-bone">{value}</p>
      <p className="mt-0.5 text-[11px] text-dust/85">{sub}</p>
    </div>
  );
}
