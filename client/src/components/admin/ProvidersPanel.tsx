import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, u } from '../../api';
import { useI18n } from '../../i18n';
import { isDesktop } from '../../native/platform';
import type { ProviderStatusPublic, ProviderTestResultPublic } from '../../api-types';
import type { DashboardStats } from './admin-types';
import { Activity, Check, Info, Play, RefreshCw, Search, Sliders, Spinner, X } from '../Icons';
import { Modal } from '../Modal';

type ProviderFilter = 'all' | 'enabled' | 'cooldown' | 'disabled';

interface ProvidersPanelProps {
  stats: DashboardStats;
  getAuthHeaders: () => Record<string, string>;
  onStatsRefresh: () => void;
  onNotice: (message: string) => void;
}

const TEST_PRESETS: Array<{ label: string; tmdbId: string; kind: 'movie' | 'series'; season?: number; episode?: number }> = [
  { label: 'Spider-Man: Brand New Day', tmdbId: '969681', kind: 'movie' },
  { label: 'Fight Club', tmdbId: '550', kind: 'movie' },
  { label: 'Breaking Bad S1E1', tmdbId: '1396', kind: 'series', season: 1, episode: 1 },
];

export function ProvidersPanel({ stats, getAuthHeaders, onStatsRefresh, onNotice }: ProvidersPanelProps) {
  const { t, lang } = useI18n();
  const ar = lang === 'ar';
  const desktopMode = isDesktop();

  const [providers, setProviders] = useState<ProviderStatusPublic[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [isResetting, setIsResetting] = useState(false);
  const [filter, setFilter] = useState<ProviderFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Live Provider Test Suite state
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testTmdbId, setTestTmdbId] = useState('969681');
  const [testKind, setTestKind] = useState<'movie' | 'series'>('movie');
  const [testSeason, setTestSeason] = useState(1);
  const [testEpisode, setTestEpisode] = useState(1);
  const [testResult, setTestResult] = useState<ProviderTestResultPublic | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const fetchProviders = useCallback(async (signal?: AbortSignal) => {
    try {
      setLoadingList(true);
      const res = desktopMode
        ? await api.desktopProviders(signal)
        : await api.getProviders(signal);
      setProviders(res.providers);
    } catch {
      // Fallback gracefully to stats.providers if detailed endpoint fails
    } finally {
      if (!signal?.aborted) setLoadingList(false);
    }
  }, [desktopMode]);

  useEffect(() => {
    const ac = new AbortController();
    void fetchProviders(ac.signal);
    return () => ac.abort();
  }, [fetchProviders]);

  // Merge detailed provider metadata with latest stats counters
  const mergedProviders = useMemo<ProviderStatusPublic[]>(() => {
    if (providers.length > 0) {
      const statsMap = new Map(stats.providers.map((p) => [p.id, p]));
      return providers.map((p) => {
        const live = statsMap.get(p.id);
        if (!live) return p;
        return {
          ...p,
          isEnabled: live.enabled,
          inCooldown: live.inCooldown,
          healthScore: Math.round(live.healthScore * (live.healthScore <= 1 ? 100 : 1)),
          totalAttempts: live.totalAttempts || p.totalAttempts,
        };
      });
    }
    return stats.providers.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.id,
      isSupported: true,
      isEnabled: p.enabled,
      basePriority: 0,
      supportedTypes: ['movie', 'series'] as const,
      inCooldown: p.inCooldown,
      healthScore: Math.round(p.healthScore * (p.healthScore <= 1 ? 100 : 1)),
      totalAttempts: p.totalAttempts,
      successfulAttempts: Math.round(p.totalAttempts * (p.successRate || 0)),
      successRate: `${Math.round((p.successRate || 0) * 100)}%`,
      lastSuccess: null,
      lastFailure: null,
    }));
  }, [providers, stats.providers]);

  const counts = useMemo(() => {
    const supported = mergedProviders.filter((p) => p.isSupported);
    return {
      total: mergedProviders.length,
      active: supported.filter((p) => p.isEnabled).length,
      cooldown: supported.filter((p) => p.inCooldown).length,
      disabled: supported.filter((p) => !p.isEnabled).length,
    };
  }, [mergedProviders]);

  const filteredProviders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return mergedProviders.filter((p) => {
      if (filter === 'enabled' && (!p.isSupported || !p.isEnabled)) return false;
      if (filter === 'cooldown' && !p.inCooldown) return false;
      if (filter === 'disabled' && (!p.isSupported || p.isEnabled)) return false;
      if (q && !`${p.name} ${p.id} ${p.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [mergedProviders, filter, searchQuery]);

  const handleToggle = async (provider: ProviderStatusPublic) => {
    if (!provider.isSupported) return;
    const nextEnabled = !provider.isEnabled;
    try {
      setTogglingId(provider.id);
      setProviders((prev) => prev.map((p) => (p.id === provider.id ? { ...p, isEnabled: nextEnabled } : p)));

      if (desktopMode) {
        const res = await api.desktopToggleProvider(provider.id, nextEnabled);
        if (res.status) setProviders((prev) => prev.map((p) => (p.id === provider.id ? res.status : p)));
      } else {
        const res = await fetch(u(`/api/streaming/providers/${encodeURIComponent(provider.id)}/toggle`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({ enabled: nextEnabled }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data.status) setProviders((prev) => prev.map((p) => (p.id === provider.id ? data.status : p)));
      }
      onNotice(
        ar
          ? `تم ${nextEnabled ? 'تفعيل' : 'تعطيل'} مزود ${provider.name}`
          : `Provider ${provider.name} ${nextEnabled ? 'enabled' : 'disabled'}`,
      );
      onStatsRefresh();
    } catch (err: any) {
      setProviders((prev) => prev.map((p) => (p.id === provider.id ? { ...p, isEnabled: provider.isEnabled } : p)));
      onNotice(err?.message || (ar ? 'تعذر تحديث حالة المزود' : 'Failed to toggle provider'));
    } finally {
      setTogglingId(null);
    }
  };

  const handleResetCooldowns = async () => {
    try {
      setIsResetting(true);
      if (desktopMode) {
        const res = await api.desktopResetProviderCooldowns();
        if (res.providers) setProviders(res.providers);
      } else {
        const res = await fetch(u('/api/streaming/providers/reset-cooldowns'), {
          method: 'POST',
          headers: getAuthHeaders(),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data.providers) setProviders(data.providers);
      }
      onNotice(ar ? 'تم تصفير فترات التبريد وسجل الأعطال' : 'All provider cooldowns reset');
      onStatsRefresh();
    } catch (err: any) {
      onNotice(err?.message || (ar ? 'تعذر تصفير فترات التبريد' : 'Failed to reset cooldowns'));
    } finally {
      setIsResetting(false);
    }
  };

  const handleRunTest = async (providerId: string) => {
    try {
      setTestingId(providerId);
      setTestResult(null);
      const tmdbId = parseInt(testTmdbId, 10) || 969681;
      const payload = {
        tmdbId,
        kind: testKind,
        season: testKind === 'series' ? testSeason : undefined,
        episode: testKind === 'series' ? testEpisode : undefined,
      };
      let res: ProviderTestResultPublic;
      if (desktopMode) {
        res = await api.desktopTestProvider(providerId, payload);
      } else {
        const r = await fetch(u(`/api/streaming/providers/${encodeURIComponent(providerId)}/test`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify(payload),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        res = await r.json();
      }
      setTestResult(res);
    } catch (err: any) {
      setTestResult({
        providerId,
        providerName: providerId,
        success: false,
        durationMs: 0,
        sourceCount: 0,
        sources: [],
        diagnostics: [err?.message || 'Test resolution failed'],
        error: err?.message,
      });
    } finally {
      setTestingId(null);
    }
  };

  const segCacheMb = Math.round((stats.streaming?.segmentCache?.bytes ?? 0) / 1024 / 1024);
  const segMaxMb = Math.round((stats.streaming?.segmentCache?.maxBytes ?? 268435456) / 1024 / 1024);

  return (
    <div className="space-y-6">
      {/* Unified Summary & Controls Header */}
      <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-bone">
              {ar ? 'إدارة مزودات البث ومحرك السنيفر' : 'Streaming Providers & Sniffer Engine'}
            </h2>
            <p className="mt-1 text-xs text-dust">
              {ar
                ? 'تحكم فوري في المزودات، مراقبة نقاط الصحة، واختبار جلب الروابط الحية.'
                : 'Control provider availability, inspect live reliability scores, and run resolution diagnostics.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void fetchProviders()}
              disabled={loadingList}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-bone transition hover:border-gilt/50 hover:bg-white/[0.08] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
            >
              <RefreshCw className={`size-3.5 text-gilt ${loadingList ? 'animate-spin' : ''}`} />
              <span>{ar ? 'تحديث القائمة' : 'Refresh Providers'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleResetCooldowns()}
              disabled={isResetting}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
            >
              {isResetting ? <Spinner className="size-3.5" /> : <Activity className="size-3.5" />}
              <span>{ar ? 'تصفير التبريد والأعطال' : 'Reset Cooldowns'}</span>
            </button>
          </div>
        </div>

        {/* Compact Summary Metrics Strip */}
        <div className="mt-5 grid grid-cols-2 divide-y divide-white/10 rounded-xl border border-white/10 bg-black/35 sm:grid-cols-4 sm:divide-x sm:divide-y-0 rtl:sm:divide-x-reverse">
          <div className="p-3.5">
            <span className="text-[11px] text-dust block">{t('totalProviders')}</span>
            <span className="mt-1 block font-mono text-lg font-bold tabular-nums text-bone">{counts.total}</span>
          </div>
          <div className="p-3.5">
            <span className="text-[11px] text-dust block">{t('activeProviders')}</span>
            <span className="mt-1 block font-mono text-lg font-bold tabular-nums text-emerald-400">{counts.active}</span>
          </div>
          <div className="p-3.5">
            <span className="text-[11px] text-dust block">{ar ? 'في تبريد مؤقت' : 'In Cooldown'}</span>
            <span className={`mt-1 block font-mono text-lg font-bold tabular-nums ${counts.cooldown > 0 ? 'text-amber-300' : 'text-bone'}`}>
              {counts.cooldown}
            </span>
          </div>
          <div className="p-3.5">
            <span className="text-[11px] text-dust block">{ar ? 'معطل يدويًا' : 'Disabled'}</span>
            <span className="mt-1 block font-mono text-lg font-bold tabular-nums text-dust">{counts.disabled}</span>
          </div>
        </div>

        {/* Failover Info Note */}
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-white/10 bg-black/25 px-3.5 py-2.5 text-xs text-dust">
          <Info className="size-4 text-gilt shrink-0 mt-0.5" />
          <p className="leading-relaxed">{t('autoFailoverNotice')}</p>
        </div>

        {/* Filter & Search Toolbar */}
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={ar ? 'تصفية المزودات' : 'Filter providers'}>
            {(
              [
                { id: 'all', label: ar ? 'الكل' : 'All', n: counts.total },
                { id: 'enabled', label: ar ? 'مفعل' : 'Enabled', n: counts.active },
                { id: 'cooldown', label: ar ? 'في تبريد' : 'Cooldown', n: counts.cooldown },
                { id: 'disabled', label: ar ? 'معطل' : 'Disabled', n: counts.disabled },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt ${
                  filter === item.id
                    ? 'border-gilt bg-gilt/15 text-bone'
                    : 'border-white/10 bg-white/[0.02] text-dust hover:border-white/25 hover:text-bone'
                }`}
              >
                <span>{item.label}</span>
                <span className="font-mono text-[10px] tabular-nums opacity-80">{item.n}</span>
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <label htmlFor="provider-filter-search" className="sr-only">
              {ar ? 'بحث في المزودات' : 'Search providers'}
            </label>
            <Search className="pointer-events-none absolute start-3 top-1/2 size-3.5 -translate-y-1/2 text-dust" />
            <input
              id="provider-filter-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={ar ? 'ابحث باسم المزود...' : 'Filter providers...'}
              className="min-h-[36px] w-full rounded-lg border border-white/10 bg-black/45 ps-8 pe-3 py-1.5 text-xs text-bone placeholder:text-dust/70 focus:border-gilt focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Providers Grid */}
      {filteredProviders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-crypt/40 p-10 text-center text-xs text-dust">
          <p>{ar ? 'لا توجد مزودات تطابق التصفية الحالية.' : 'No providers match the current filter.'}</p>
          <button
            type="button"
            onClick={() => {
              setFilter('all');
              setSearchQuery('');
            }}
            className="mt-3 rounded-lg border border-gilt/40 px-3.5 py-1.5 text-xs font-medium text-gilt hover:bg-gilt/10"
          >
            {ar ? 'إظهار الكل' : 'Show all providers'}
          </button>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {filteredProviders.map((p) => {
            const isToggling = togglingId === p.id;
            const isTesting = testingId === p.id;
            return (
              <div
                key={p.id}
                className={`flex flex-col justify-between rounded-2xl border p-5 transition ${
                  !p.isSupported
                    ? 'border-rose-500/25 bg-rose-950/10 opacity-80'
                    : !p.isEnabled
                    ? 'border-white/10 bg-crypt/45 opacity-80'
                    : 'border-white/15 bg-crypt/85 hover:border-gilt/40'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-base font-bold text-bone">{p.name}</h3>
                        <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] text-dust">
                          {p.id}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-dust">{p.description}</p>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {p.isSupported ? (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={p.isEnabled}
                          disabled={isToggling}
                          onClick={() => void handleToggle(p)}
                          aria-label={`${p.name}: ${p.isEnabled ? t('toggleOff') : t('toggleOn')}`}
                          className={`relative inline-flex h-7 w-12 items-center rounded-full p-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt ${
                            p.isEnabled ? 'bg-emerald-500' : 'bg-white/15'
                          } ${isToggling ? 'cursor-wait opacity-60' : 'cursor-pointer'}`}
                        >
                          <span
                            className={`inline-block size-5 transform rounded-full bg-white shadow transition-transform ${
                              p.isEnabled ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      ) : (
                        <span className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                          {t('providerUnsupported')}
                        </span>
                      )}
                      <span className="text-[10px] text-dust">
                        {p.isSupported ? (p.isEnabled ? t('providerActive') : t('providerDisabled')) : ''}
                      </span>
                    </div>
                  </div>

                  {/* Badges */}
                  <div className="mt-3.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {p.isSupported && (
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-medium ${
                          p.inCooldown
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                            : p.isEnabled
                            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                            : 'border-white/10 bg-white/5 text-dust'
                        }`}
                      >
                        <span
                          className={`size-1.5 rounded-full ${
                            p.inCooldown ? 'bg-amber-400' : p.isEnabled ? 'bg-emerald-400' : 'bg-dust'
                          }`}
                          aria-hidden="true"
                        />
                        {p.inCooldown ? t('providerCooldown') : p.isEnabled ? t('providerActive') : t('providerDisabled')}
                      </span>
                    )}
                    <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono tabular-nums text-dust">
                      {t('priority')}: <strong className="text-bone">{p.basePriority}</strong>
                    </span>
                    {p.supportedTypes.map((type) => (
                      <span
                        key={type}
                        className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-dust"
                      >
                        {type === 'movie' ? (ar ? 'أفلام' : 'Movies') : ar ? 'مسلسلات' : 'Series'}
                      </span>
                    ))}
                  </div>

                  {/* Health Meter */}
                  {p.isSupported ? (
                    <div className="mt-3.5 rounded-xl border border-white/10 bg-black/35 p-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-dust">{t('healthScore')}</span>
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            p.healthScore >= 70
                              ? 'text-emerald-400'
                              : p.healthScore >= 40
                              ? 'text-amber-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {p.healthScore}%
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className={`h-full transition-all duration-300 ${
                            p.healthScore >= 70
                              ? 'bg-emerald-400'
                              : p.healthScore >= 40
                              ? 'bg-amber-400'
                              : 'bg-rose-400'
                          }`}
                          style={{ width: `${Math.max(4, p.healthScore)}%` }}
                        />
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-2 font-mono text-[11px] tabular-nums text-dust">
                        <span>
                          {t('successRate')}: <strong className="text-bone">{p.successRate}</strong>
                        </span>
                        <span>
                          {t('totalRequests')}:{' '}
                          <strong className="text-bone">
                            {p.successfulAttempts} / {p.totalAttempts}
                          </strong>
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-3.5 rounded-xl border border-rose-500/25 bg-rose-950/20 p-3 text-xs leading-relaxed text-rose-200">
                      {p.unsupportedReason || 'No authorized public API or embed integration available.'}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between gap-3 border-t border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={() => void handleRunTest(p.id)}
                    disabled={!p.isSupported || isTesting}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-bone transition hover:border-gilt hover:text-gilt disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                  >
                    {isTesting ? <Spinner className="size-3.5 text-gilt" /> : <Play className="size-3 text-gilt" />}
                    <span>{isTesting ? t('testing') : t('testProvider')}</span>
                  </button>
                  <span className="text-[11px] text-dust">
                    {p.isEnabled ? (ar ? 'جاهز للبث' : 'Ready') : ar ? 'مستبعد' : 'Excluded'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Chromium Sniffer & Segment Cache Overview */}
      <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
        <div className="mb-4 flex items-center gap-2.5">
          <Sliders className="size-4 text-gilt" />
          <h3 className="font-display text-base font-bold text-bone">
            {ar ? 'سنيفر البث التلقائي وكاش القطع (RAM)' : 'Chromium Stream Sniffer & Segment Cache'}
          </h3>
        </div>
        <div className="grid gap-3 sm:grid-cols-4 font-mono">
          <div className="rounded-xl border border-white/10 bg-black/35 p-3.5">
            <span className="text-[11px] text-dust block">{ar ? 'جلسات المتصفح النشطة' : 'Browser Sessions'}</span>
            <p className="mt-1 text-xl font-bold tabular-nums text-emerald-400">
              {stats.streaming?.activeBrowserSessions ?? 0} / {stats.streaming?.maxBrowserSessions ?? 3}
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/35 p-3.5">
            <span className="text-[11px] text-dust block">{ar ? 'استخراجات قيد التنفيذ' : 'Pending Sniffs'}</span>
            <p className="mt-1 text-xl font-bold tabular-nums text-bone">
              {stats.streaming?.pendingResolutions ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/35 p-3.5">
            <span className="text-[11px] text-dust block">{ar ? 'روابط في الكاش' : 'Cached Streams'}</span>
            <p className="mt-1 text-xl font-bold tabular-nums text-gilt">
              {stats.streaming?.cachedStreams ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/35 p-3.5">
            <span className="text-[11px] text-dust block">{ar ? 'كاش القطع (RAM)' : 'Segment RAM Cache'}</span>
            <p className="mt-1 text-xl font-bold tabular-nums text-sky-400">
              {segCacheMb} <span className="text-xs font-normal text-dust">/ {segMaxMb} MB</span>
            </p>
          </div>
        </div>
      </div>

      {/* Live Provider Testing Suite */}
      <div className="rounded-2xl border border-white/15 bg-crypt/90 p-5">
        <div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-display text-base font-bold text-bone">
              {ar ? 'مختبر فحص مزودات البث المباشر' : 'Live Provider Testing Suite'}
            </h3>
            <p className="mt-0.5 text-xs text-dust">
              {ar
                ? 'اختبر أي TMDB ID على أي مزود مع قياس الزمن، فحص التتبّع، ومعاينة البث.'
                : 'Test any TMDB movie or episode across individual providers with timing & diagnostics.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {TEST_PRESETS.map((preset) => (
              <button
                key={preset.tmdbId}
                type="button"
                onClick={() => {
                  setTestTmdbId(preset.tmdbId);
                  setTestKind(preset.kind);
                  if (preset.season) setTestSeason(preset.season);
                  if (preset.episode) setTestEpisode(preset.episode);
                }}
                className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11px] text-dust transition hover:border-gilt/40 hover:text-bone"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div>
            <label htmlFor="admin-provider-test-tmdb" className="mb-1 block text-xs font-medium text-dust">
              TMDB ID
            </label>
            <input
              id="admin-provider-test-tmdb"
              type="text"
              value={testTmdbId}
              onChange={(e) => setTestTmdbId(e.target.value)}
              dir="ltr"
              className="w-full rounded-xl border border-white/15 bg-black/45 px-3 py-2 font-mono text-sm text-bone focus:border-gilt focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="admin-provider-test-kind" className="mb-1 block text-xs font-medium text-dust">
              {ar ? 'النوع' : 'Kind'}
            </label>
            <select
              id="admin-provider-test-kind"
              value={testKind}
              onChange={(e) => setTestKind(e.target.value as 'movie' | 'series')}
              className="w-full rounded-xl border border-white/15 bg-ink px-3 py-2 text-sm text-bone focus:border-gilt focus:outline-none"
            >
              <option value="movie">{ar ? 'فيلم (Movie)' : 'Movie'}</option>
              <option value="series">{ar ? 'مسلسل (Series)' : 'Series'}</option>
            </select>
          </div>
          {testKind === 'series' && (
            <>
              <div>
                <label htmlFor="admin-provider-test-season" className="mb-1 block text-xs font-medium text-dust">
                  {ar ? 'الموسم' : 'Season'}
                </label>
                <input
                  id="admin-provider-test-season"
                  type="number"
                  min={1}
                  value={testSeason}
                  onChange={(e) => setTestSeason(parseInt(e.target.value, 10) || 1)}
                  className="w-full rounded-xl border border-white/15 bg-black/45 px-3 py-2 font-mono text-sm text-bone focus:border-gilt focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="admin-provider-test-episode" className="mb-1 block text-xs font-medium text-dust">
                  {ar ? 'الحلقة' : 'Episode'}
                </label>
                <input
                  id="admin-provider-test-episode"
                  type="number"
                  min={1}
                  value={testEpisode}
                  onChange={(e) => setTestEpisode(parseInt(e.target.value, 10) || 1)}
                  className="w-full rounded-xl border border-white/15 bg-black/45 px-3 py-2 font-mono text-sm text-bone focus:border-gilt focus:outline-none"
                />
              </div>
            </>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-xs text-dust">{ar ? 'تشغيل الفحص على:' : 'Run test on:'}</span>
          {mergedProviders
            .filter((p) => p.isSupported)
            .map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => void handleRunTest(p.id)}
                disabled={testingId === p.id}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-bone transition hover:border-gilt hover:text-gilt disabled:opacity-50"
              >
                {testingId === p.id ? <Spinner className="size-3 text-gilt" /> : null}
                <span>{p.name}</span>
              </button>
            ))}
        </div>

        {testResult && (
          <div className="mt-5 rounded-xl border border-white/15 bg-black/45 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                {testResult.success ? (
                  <Check className="size-4 text-emerald-400" />
                ) : (
                  <X className="size-4 text-rose-400" />
                )}
                <span className="text-sm font-bold text-bone">{testResult.providerName}</span>
                <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-xs tabular-nums text-dust">
                  {testResult.durationMs}ms
                </span>
              </div>
              {testResult.success && testResult.sources[0]?.url && (
                <button
                  type="button"
                  onClick={() => setPreviewUrl(testResult.sources[0].url)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gilt/40 bg-gilt/15 px-3 py-1 text-xs font-medium text-gilt hover:bg-gilt/25"
                >
                  <Play className="size-3" />
                  <span>{t('previewEmbed')}</span>
                </button>
              )}
            </div>

            <div className="mt-3 text-xs">
              {testResult.success ? (
                <div className="space-y-2">
                  <p className="font-medium text-emerald-400">{t('testSuccess', { ms: testResult.durationMs })}</p>
                  {testResult.sources.map((s, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-2 rounded-lg border border-white/5 bg-white/[0.03] p-2.5 font-mono text-[11px] text-bone break-all"
                      dir="ltr"
                    >
                      <span>{s.url}</span>
                      <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-gilt">
                        {s.quality} · {s.type}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2 text-rose-300">
                  <p className="font-medium">{t('testFailed', { error: testResult.error || 'No sources found' })}</p>
                  {testResult.diagnostics.length > 0 && (
                    <ul className="list-inside list-disc space-y-0.5 text-[11px] text-dust" dir="ltr">
                      {testResult.diagnostics.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Live Embed Iframe Preview Modal */}
      <Modal
        open={!!previewUrl}
        onClose={() => setPreviewUrl(null)}
        label="Provider Preview"
        className="relative w-full max-w-4xl overflow-hidden rounded-2xl border border-white/20 bg-noir shadow-2xl"
      >
        {previewUrl && (
          <>
            <div className="flex items-center justify-between border-b border-white/10 bg-black/60 px-4 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="size-2 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
                <span className="max-w-md truncate font-mono text-xs text-dust" dir="ltr">
                  {previewUrl}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewUrl(null)}
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-dust transition hover:bg-white/10 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                aria-label={t('closePreview')}
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="relative aspect-video w-full bg-black">
              <iframe
                src={previewUrl}
                title="Provider Preview"
                className="size-full border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                allowFullScreen
              />
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
