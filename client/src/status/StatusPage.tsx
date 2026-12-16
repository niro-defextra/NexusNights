import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type ServiceState = 'operational' | 'degraded' | 'outage' | 'unknown' | 'disabled';
type StatusLang = 'en' | 'ar';
type GroupFilter = 'all' | 'core' | 'providers' | 'issues';

interface StatusService {
  id: string;
  name: string;
  group: string;
  state: ServiceState;
  detail: string;
  checkedAt: string;
  lastActivity: string | null;
  attempts: number | null;
  successRate: number | null;
}

interface HistoryDay {
  date: string;
  state: ServiceState;
  uptimePercent: number | null;
  checks: number;
  successfulChecks: number;
  attempts: number;
  successfulAttempts: number;
}

interface StatusIncident {
  id: string;
  serviceId: string;
  serviceName: string;
  impact: 'degraded' | 'outage';
  startedAt: string;
  resolvedAt: string | null;
}

interface StatusSnapshot {
  overall: ServiceState;
  updatedAt: string;
  monitoringSince: string | null;
  historyPersistence: 'available' | 'unavailable';
  services: StatusService[];
  history: Record<string, HistoryDay[]>;
  incidents: StatusIncident[];
}

const REFRESH_INTERVAL_MS = 60_000;
const LANG_STORAGE_KEY = 'nexusnight_status_lang';
const GROUP_ORDER = ['Core services', 'Streaming providers', 'Connected platforms', 'External dependencies'] as const;

const COPY = {
  en: {
    siteLabel: 'System Status',
    backToApp: 'Open App',
    title: 'Service status',
    subtitle: 'Real-time operational health across NexusNights infrastructure and streaming providers.',
    refresh: 'Refresh',
    updating: 'Updating',
    pauseAuto: 'Auto',
    paused: 'Paused',
    nextSync: (s: number) => `Sync in ${s}s`,
    staleBanner: 'Live update failed. Showing the last known report.',
    errorBanner: 'Service status could not be loaded.',
    retry: 'Try again',
    staleTag: 'STALE REPORT',
    persistenceWarning: 'Uptime history could not be saved. Current service checks are still shown.',
    metrics: {
      operational: 'Operational',
      issues: 'Issues',
      incidents: 'Active incidents',
      uptime: '90-day observed',
    },
    filters: {
      all: 'All services',
      core: 'Infrastructure',
      providers: 'Providers',
      issues: 'Issues only',
      searchPlaceholder: 'Filter services or providers…',
      clear: 'Clear',
      noMatches: 'No services match the current filter.',
    },
    groups: {
      'Core services': 'Core services',
      'Streaming providers': 'Streaming providers',
      'Connected platforms': 'Connected platforms',
      'External dependencies': 'External dependencies',
    } as Record<string, string>,
    states: {
      operational: 'Operational',
      degraded: 'Degraded',
      outage: 'Outage',
      unknown: 'Not monitored',
      disabled: 'Disabled',
    } as Record<ServiceState, string>,
    overall: {
      operational: 'All monitored systems operational',
      degraded: 'Some systems are experiencing degradation',
      outage: 'Service disruption detected',
      unknown: 'Monitoring is starting',
      disabled: 'Systems paused',
    } as Record<ServiceState, string>,
    rosterTitle: 'Service roster',
    rosterNote: 'Provider health reflects observed playback attempts, not synthetic probes.',
    incidentsTitle: 'Incident history',
    incidentsWindow: 'Last 90 days',
    incidentsEmpty: 'No incidents recorded during the monitoring period.',
    resolvedAt: (t: string) => `Resolved ${t}`,
    ongoing: 'Ongoing',
    noData: 'No data yet',
    noObs: 'No observations / 90 days',
    daysAgo: '90 days ago',
    today: 'Today',
    lastActivity: (t: string) => `Last playback · ${t}`,
    checkedAt: (t: string) => `Checked · ${t}`,
    monitoringSince: (t: string) => `Monitoring since ${t}`,
    monitoringUnknown: 'Monitoring start time unavailable',
    footerNote: 'History is retained up to 90 days. Unknown means no reliable observation.',
    waitingTitle: 'Waiting for a successful status check.',
    loadingTitle: 'Checking NexusNights services…',
    serviceSingular: 'service',
    servicePlural: 'services',
    attemptLabel: (n: number) => (n === 1 ? 'attempt' : 'attempts'),
    checkLabel: (n: number) => (n === 1 ? 'check' : 'checks'),
    noObsDay: 'no observations',
  },
  ar: {
    siteLabel: 'حالة النظام',
    backToApp: 'فتح التطبيق',
    title: 'حالة الخدمات والمزودات',
    subtitle: 'مراقبة مباشرة لحالة البنية التحتية لـ NexusNights ومزودات البث.',
    refresh: 'تحديث',
    updating: 'جاري التحديث',
    pauseAuto: 'تلقائي',
    paused: 'متوقف',
    nextSync: (s: number) => `تحديث خلال ${s}ث`,
    staleBanner: 'تعذر التحديث المباشر. يتم عرض آخر تقرير محفوظ.',
    errorBanner: 'تعذر تحميل حالة الخدمات.',
    retry: 'إعادة المحاولة',
    staleTag: 'تقرير قديم',
    persistenceWarning: 'تعذر حفظ سجل التشغيل على القرص. الفحوصات الحالية ما زالت متاحة.',
    metrics: {
      operational: 'يعمل بكفاءة',
      issues: 'أعطال / تدهور',
      incidents: 'حوادث نشطة',
      uptime: 'معدل 90 يوم',
    },
    filters: {
      all: 'جميع الخدمات',
      core: 'الخدمات الأساسية',
      providers: 'مزودات البث',
      issues: 'الأعطال فقط',
      searchPlaceholder: 'ابحث عن خدمة أو مزود…',
      clear: 'مسح',
      noMatches: 'لا توجد خدمات تطابق التصفية الحالية.',
    },
    groups: {
      'Core services': 'الخدمات الأساسية',
      'Streaming providers': 'مزودات البث',
      'Connected platforms': 'المنصات المتصلة',
      'External dependencies': 'الخدمات الخارجية',
    } as Record<string, string>,
    states: {
      operational: 'يعمل',
      degraded: 'متدهور',
      outage: 'متوقف',
      unknown: 'غير مراقب',
      disabled: 'معطل',
    } as Record<ServiceState, string>,
    overall: {
      operational: 'جميع الأنظمة المراقبة تعمل بشكل طبيعي',
      degraded: 'بعض الأنظمة تعاني من بطء أو تدهور جزئي',
      outage: 'تم رصد انقطاع في الخدمة',
      unknown: 'جاري بدء المراقبة',
      disabled: 'الأنظمة متوقفة',
    } as Record<ServiceState, string>,
    rosterTitle: 'سجل الخدمات',
    rosterNote: 'صحة المزودات تعكس محاولات التشغيل الفعلية وليس فحوصات وهمية.',
    incidentsTitle: 'سجل الحوادث',
    incidentsWindow: 'آخر 90 يوم',
    incidentsEmpty: 'لم يتم تسجيل أي حوادث خلال فترة المراقبة.',
    resolvedAt: (t: string) => `تم الحل ${t}`,
    ongoing: 'مستمر حاليًا',
    noData: 'لا توجد بيانات بعد',
    noObs: 'بدون قياسات / 90 يوم',
    daysAgo: 'منذ 90 يوم',
    today: 'اليوم',
    lastActivity: (t: string) => `آخر تشغيل · ${t}`,
    checkedAt: (t: string) => `آخر فحص · ${t}`,
    monitoringSince: (t: string) => `بدأت المراقبة منذ ${t}`,
    monitoringUnknown: 'وقت بدء المراقبة غير متاح',
    footerNote: 'يتم الاحتفاظ بالسجل لمدة تصل إلى 90 يومًا. "غير مراقب" يعني عدم توفر قياس موثوق.',
    waitingTitle: 'في انتظار أول فحص ناجح للحالة.',
    loadingTitle: 'جاري فحص خدمات NexusNights…',
    serviceSingular: 'خدمة',
    servicePlural: 'خدمات',
    attemptLabel: () => 'محاولة',
    checkLabel: () => 'فحص',
    noObsDay: 'بدون قياسات',
  },
};

function formatTime(value: string | null, lang: StatusLang): string {
  if (!value) return lang === 'ar' ? 'لا يوجد نشاط مسجل' : 'No activity recorded';
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function formatRelative(value: string | null, lang: StatusLang): string | null {
  if (!value) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000));
  if (!Number.isFinite(diffSec)) return null;
  if (diffSec < 60) return lang === 'ar' ? 'الآن' : 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return lang === 'ar' ? `منذ ${mins} د` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return lang === 'ar' ? `منذ ${hrs} س` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return lang === 'ar' ? `منذ ${days} ي` : `${days}d ago`;
}

function formatPercent(value: number | null, emptyText: string): string {
  return value === null ? emptyText : `${value.toFixed(2).replace(/\.?0+$/, '')}%`;
}

function uptimeFor(days: HistoryDay[], provider: boolean): { percent: number | null; samples: number } {
  let samples = 0;
  let successful = 0;
  for (const day of days) {
    samples += provider ? day.attempts : day.checks;
    successful += provider ? day.successfulAttempts : day.successfulChecks;
  }
  return { percent: samples ? (successful / samples) * 100 : null, samples };
}

function HistoryStrip({
  days,
  serviceName,
  lang,
}: {
  days: HistoryDay[];
  serviceName: string;
  lang: StatusLang;
}) {
  const t = COPY[lang];
  const [activeDay, setActiveDay] = useState<HistoryDay | null>(null);
  const firstDay = days[0]?.date;
  const lastDay = days[days.length - 1]?.date;
  const observed = days.filter((day) => day.checks + day.attempts > 0);
  const countState = (state: ServiceState) => observed.filter((day) => day.state === state).length;
  const summary = `${observed.length} of ${days.length} days observed; ${countState('operational')} operational, ${countState('degraded')} degraded, ${countState('outage')} outage`;

  const describeDay = (day: HistoryDay) => {
    const samples = day.checks + day.attempts;
    if (!samples) return `${day.date} · ${t.noObsDay}`;
    const pct = day.uptimePercent === null ? '' : ` · ${formatPercent(day.uptimePercent, '')}`;
    return `${day.date} · ${t.states[day.state]}${pct}`;
  };

  return (
    <div className="history-wrap" onMouseLeave={() => setActiveDay(null)}>
      <div
        className="status-history-strip"
        role="group"
        aria-label={`${serviceName} 90-day history: ${summary}`}
      >
        {days.map((day) => {
          const note = describeDay(day);
          const isSelected = activeDay?.date === day.date;
          return (
            <button
              key={day.date}
              type="button"
              className={`history-mark state-${day.state}${isSelected ? ' is-selected' : ''}`}
              title={note}
              aria-label={note}
              onMouseEnter={() => setActiveDay(day)}
              onFocus={() => setActiveDay(day)}
              onClick={() => setActiveDay((prev) => (prev?.date === day.date ? null : day))}
            />
          );
        })}
      </div>
      <div className="status-history-labels" aria-live="polite">
        {activeDay ? (
          <span className="history-readout">{describeDay(activeDay)}</span>
        ) : (
          <>
            <span>{firstDay ?? t.daysAgo}</span>
            <span>{lastDay ?? t.today}</span>
          </>
        )}
      </div>
    </div>
  );
}

function ServiceRow({
  service,
  days,
  lang,
}: {
  service: StatusService;
  days: HistoryDay[];
  lang: StatusLang;
}) {
  const t = COPY[lang];
  const provider = service.group === 'Streaming providers';
  const uptime = uptimeFor(days, provider);
  const rel = formatRelative(service.lastActivity ?? service.checkedAt, lang);

  return (
    <article className={`service-row service-row-${service.state}`}>
      <div className="service-main">
        <div className="service-title">
          <span className={`state-dot state-${service.state}`} aria-hidden="true" />
          <h3>{service.name}</h3>
          {service.attempts !== null && service.attempts > 0 && service.successRate !== null && (
            <span className="service-live-pill">
              {Math.round(service.successRate)}% · {service.attempts.toLocaleString()}
            </span>
          )}
        </div>
        <p>{service.detail}</p>
        <span className="service-activity">
          {service.lastActivity
            ? t.lastActivity(`${formatTime(service.lastActivity, lang)}${rel ? ` (${rel})` : ''}`)
            : t.checkedAt(`${formatTime(service.checkedAt, lang)}${rel ? ` (${rel})` : ''}`)}
        </span>
      </div>

      <div className="service-measure">
        <span className={`state-pill state-pill-${service.state}`}>{t.states[service.state]}</span>
        <span className="measure-value">{formatPercent(uptime.percent, t.noData)}</span>
        <span className="measure-caption">
          {uptime.samples
            ? `${uptime.samples.toLocaleString()} ${provider ? t.attemptLabel(uptime.samples) : t.checkLabel(uptime.samples)} · 90d`
            : t.noObs}
        </span>
      </div>

      <HistoryStrip days={days} serviceName={service.name} lang={lang} />
    </article>
  );
}

export function StatusPage() {
  const [lang, setLang] = useState<StatusLang>(() => {
    try {
      const saved = localStorage.getItem(LANG_STORAGE_KEY);
      if (saved === 'ar' || saved === 'en') return saved;
      return navigator.language?.toLowerCase().startsWith('ar') ? 'ar' : 'en';
    } catch {
      return 'en';
    }
  });
  const [snapshot, setSnapshot] = useState<StatusSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [secondsToSync, setSecondsToSync] = useState(60);
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all');
  const [query, setQuery] = useState('');
  const request = useRef<AbortController | null>(null);

  const t = COPY[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      /* ignore */
    }
  }, [lang]);

  const refresh = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(true);
    try {
      const response = await fetch('/api/status', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error(`Status request failed (${response.status})`);
      const next = (await response.json()) as StatusSnapshot;
      setSnapshot(next);
      setError(null);
      setSecondsToSync(60);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setError(cause instanceof Error ? cause.message : 'Could not load service status.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!autoRefresh) return;
    const tick = window.setInterval(() => {
      setSecondsToSync((prev) => {
        if (prev <= 1) {
          void refresh();
          return 60;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(tick);
  }, [autoRefresh, refresh]);

  useEffect(() => {
    return () => {
      const activeRequest = request.current;
      request.current = null;
      activeRequest?.abort();
    };
  }, []);

  const summaryStats = useMemo(() => {
    if (!snapshot) return null;
    const services = snapshot.services;
    const operational = services.filter((s) => s.state === 'operational').length;
    const issues = services.filter((s) => s.state === 'degraded' || s.state === 'outage').length;
    const monitored = services.filter((s) => s.state !== 'unknown' && s.state !== 'disabled').length;
    const activeIncidents = snapshot.incidents.filter((i) => i.resolvedAt === null).length;

    let totalSamples = 0;
    let totalSuccess = 0;
    for (const s of services) {
      const isProv = s.group === 'Streaming providers';
      const u = uptimeFor(snapshot.history[s.id] ?? [], isProv);
      if (u.percent !== null && u.samples > 0) {
        totalSamples += u.samples;
        totalSuccess += (u.percent / 100) * u.samples;
      }
    }
    const overallUptime = totalSamples > 0 ? (totalSuccess / totalSamples) * 100 : null;
    return { operational, issues, monitored, total: services.length, activeIncidents, overallUptime };
  }, [snapshot]);

  const filteredGroups = useMemo(() => {
    if (!snapshot) return [];
    const q = query.trim().toLowerCase();
    return GROUP_ORDER.filter((groupName) => {
      if (groupFilter === 'core') return groupName !== 'Streaming providers';
      if (groupFilter === 'providers') return groupName === 'Streaming providers';
      return true;
    })
      .map((group) => ({
        name: group,
        services: snapshot.services.filter((s) => {
          if (s.group !== group) return false;
          if (groupFilter === 'issues' && s.state !== 'degraded' && s.state !== 'outage') return false;
          if (q && !`${s.name} ${s.detail} ${s.id}`.toLowerCase().includes(q)) return false;
          return true;
        }),
      }))
      .filter((g) => g.services.length > 0);
  }, [snapshot, groupFilter, query]);

  const stale = snapshot ? Date.now() - Date.parse(snapshot.updatedAt) > 3 * REFRESH_INTERVAL_MS : false;
  const overall = snapshot?.overall ?? 'unknown';

  return (
    <div className="status-page">
      <header className="status-header">
        <div className="status-header-inner">
          <a className="status-brand" href="/" aria-label="NexusNights Home">
            <span>NEXUS</span><strong>NIGHTS</strong>
          </a>
          <div className="status-header-right">
            <span className="status-site-label">{t.siteLabel}</span>
            <button
              type="button"
              className="lang-toggle"
              onClick={() => setLang((prev) => (prev === 'en' ? 'ar' : 'en'))}
              aria-label={lang === 'en' ? 'Switch to Arabic' : 'Switch to English'}
            >
              {lang === 'en' ? 'العربية' : 'EN'}
            </button>
            <a className="app-link" href="/">
              {t.backToApp}
            </a>
          </div>
        </div>
      </header>

      <main className="status-main">
        <div className="status-heading">
          <div>
            <h1>{t.title}</h1>
            <p>{t.subtitle}</p>
          </div>
          <div className="heading-actions">
            <button
              type="button"
              className={`auto-button${autoRefresh ? ' is-on' : ''}`}
              onClick={() => setAutoRefresh((v) => !v)}
              aria-pressed={autoRefresh}
            >
              <span className="auto-dot" aria-hidden="true" />
              <span>{autoRefresh ? t.nextSync(secondsToSync) : t.paused}</span>
            </button>
            <button
              className="refresh-button"
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              aria-busy={refreshing}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M16.2 8A6.5 6.5 0 0 0 4.7 5.3L3 7m0 0V3.8M3 7h3.2M3.8 12a6.5 6.5 0 0 0 11.5 2.7L17 13m0 0v3.2M17 13h-3.2" />
              </svg>
              <span>{refreshing ? t.updating : t.refresh}</span>
            </button>
          </div>
        </div>

        {error && (
          <div className={`status-notice ${snapshot ? 'notice-stale' : 'notice-error'}`} role="alert">
            <span>
              {snapshot ? t.staleBanner : t.errorBanner} ({error})
            </span>
            <button type="button" onClick={() => void refresh()}>
              {t.retry}
            </button>
          </div>
        )}

        {snapshot ? (
          <>
            <section className={`overall-status overall-${overall}`} aria-live="polite">
              <span className="overall-indicator" aria-hidden="true" />
              <div className="overall-text">
                <h2>{t.overall[overall]}</h2>
                <p>{stale ? t.staleBanner : formatTime(snapshot.updatedAt, lang)}</p>
              </div>
              {stale && <span className="stale-tag">{t.staleTag}</span>}
            </section>

            {summaryStats && (
              <div className="summary-strip" aria-label={t.rosterTitle}>
                <div className="summary-cell">
                  <span className="summary-label">{t.metrics.operational}</span>
                  <span className="summary-value state-text-operational">
                    {summaryStats.operational} / {summaryStats.monitored || summaryStats.total}
                  </span>
                </div>
                <div className="summary-cell">
                  <span className="summary-label">{t.metrics.issues}</span>
                  <span className={`summary-value ${summaryStats.issues > 0 ? 'state-text-outage' : ''}`}>
                    {summaryStats.issues}
                  </span>
                </div>
                <div className="summary-cell">
                  <span className="summary-label">{t.metrics.incidents}</span>
                  <span className={`summary-value ${summaryStats.activeIncidents > 0 ? 'state-text-degraded' : ''}`}>
                    {summaryStats.activeIncidents}
                  </span>
                </div>
                <div className="summary-cell">
                  <span className="summary-label">{t.metrics.uptime}</span>
                  <span className="summary-value">{formatPercent(summaryStats.overallUptime, t.noData)}</span>
                </div>
              </div>
            )}

            {snapshot.historyPersistence === 'unavailable' && (
              <p className="persistence-warning" role="status">
                {t.persistenceWarning}
              </p>
            )}

            <div className="roster-toolbar">
              <div className="roster-intro">
                <h2>{t.rosterTitle}</h2>
                <p>{t.rosterNote}</p>
              </div>
              <div className="roster-controls">
                <div className="filter-pills" role="group" aria-label="Filter services">
                  {(['all', 'core', 'providers', 'issues'] as GroupFilter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`filter-pill${groupFilter === f ? ' is-active' : ''}`}
                      aria-pressed={groupFilter === f}
                      onClick={() => setGroupFilter(f)}
                    >
                      {t.filters[f]}
                      {f === 'issues' && summaryStats && summaryStats.issues > 0 && (
                        <span className="pill-count">{summaryStats.issues}</span>
                      )}
                    </button>
                  ))}
                </div>
                <div className="search-wrap">
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t.filters.searchPlaceholder}
                    aria-label={t.filters.searchPlaceholder}
                    className="status-search"
                  />
                </div>
              </div>
            </div>

            {filteredGroups.length > 0 ? (
              <div className="roster">
                {filteredGroups.map(({ name, services }) => (
                  <section className="service-group" key={name}>
                    <div className="group-heading">
                      <h2>{t.groups[name] ?? name}</h2>
                      <span>
                        {services.length} {services.length === 1 ? t.serviceSingular : t.servicePlural}
                      </span>
                    </div>
                    <div className="service-list">
                      {services.map((service) => (
                        <ServiceRow
                          key={service.id}
                          service={service}
                          days={snapshot.history[service.id] ?? []}
                          lang={lang}
                        />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : (
              <div className="empty-filter">
                <p>{t.filters.noMatches}</p>
                <button
                  type="button"
                  onClick={() => {
                    setGroupFilter('all');
                    setQuery('');
                  }}
                >
                  {t.filters.clear}
                </button>
              </div>
            )}

            <section className="incident-section" aria-labelledby="incident-heading">
              <div className="group-heading">
                <h2 id="incident-heading">{t.incidentsTitle}</h2>
                <span>{t.incidentsWindow}</span>
              </div>
              {snapshot.incidents.length ? (
                <ol className="incident-list">
                  {snapshot.incidents.map((incident) => (
                    <li key={incident.id}>
                      <span className={`incident-impact state-pill state-pill-${incident.impact}`}>
                        {t.states[incident.impact]}
                      </span>
                      <div>
                        <strong>{incident.serviceName}</strong>
                        <p>
                          {formatTime(incident.startedAt, lang)} —{' '}
                          {incident.resolvedAt ? t.resolvedAt(formatTime(incident.resolvedAt, lang)) : t.ongoing}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="empty-incidents">{t.incidentsEmpty}</p>
              )}
            </section>

            <footer className="status-footer">
              <span>
                {snapshot.monitoringSince ? t.monitoringSince(formatTime(snapshot.monitoringSince, lang)) : t.monitoringUnknown}
              </span>
              <span>{t.footerNote}</span>
            </footer>
          </>
        ) : (
          <div className="status-loading" role="status">
            <span className={`state-dot state-${error ? 'outage' : 'unknown'}`} aria-hidden="true" />
            <span>{error ? t.waitingTitle : t.loadingTitle}</span>
          </div>
        )}
      </main>
    </div>
  );
}
