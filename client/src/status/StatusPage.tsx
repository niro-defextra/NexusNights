import { useCallback, useEffect, useRef, useState } from 'react';

type ServiceState = 'operational' | 'degraded' | 'outage' | 'unknown' | 'disabled';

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
const GROUP_ORDER = ['Core services', 'Streaming providers', 'Connected platforms', 'External dependencies'];
const stateLabels: Record<ServiceState, string> = {
  operational: 'Operational',
  degraded: 'Degraded',
  outage: 'Outage',
  unknown: 'Not monitored',
  disabled: 'Disabled',
};

function formatTime(value: string | null): string {
  if (!value) return 'No activity recorded';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function formatPercent(value: number | null): string {
  return value === null ? 'No data yet' : `${value.toFixed(2).replace(/\.?0+$/, '')}%`;
}

function overallLabel(state: ServiceState): string {
  if (state === 'operational') return 'All monitored systems operational';
  if (state === 'degraded') return 'Some systems are degraded';
  if (state === 'outage') return 'Service disruption detected';
  return 'Monitoring is starting';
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

function HistoryStrip({ days, serviceName }: { days: HistoryDay[]; serviceName: string }) {
  const firstDay = days[0]?.date;
  const lastDay = days[days.length - 1]?.date;
  const observed = days.filter((day) => day.checks + day.attempts > 0);
  const countState = (state: ServiceState) => observed.filter((day) => day.state === state).length;
  const summary = `${observed.length} of ${days.length} days observed; ${countState('operational')} operational, ${countState('degraded')} degraded, ${countState('outage')} outage, ${days.length - observed.length} without observations`;
  return (
    <div className="status-history-strip" role="img" aria-label={`${serviceName} daily status for the last 90 days: ${summary}`}>
      {days.map((day) => {
        const samples = day.checks + day.attempts;
        const note = samples
          ? `${day.date}: ${stateLabels[day.state]}${day.uptimePercent === null ? '' : `, ${formatPercent(day.uptimePercent)} observed`}`
          : `${day.date}: no observations`;
        return <span key={day.date} className={`history-mark state-${day.state}`} title={note} />;
      })}
      <div className="status-history-labels" aria-hidden="true">
        <span>{firstDay ?? '90 days ago'}</span>
        <span>{lastDay ?? 'Today'}</span>
      </div>
    </div>
  );
}

function ServiceRow({ service, days }: { service: StatusService; days: HistoryDay[] }) {
  const provider = service.group === 'Streaming providers';
  const uptime = uptimeFor(days, provider);
  const sampleLabel = provider ? 'attempt' : 'check';
  return (
    <article className="service-row">
      <div className="service-main">
        <div className="service-title">
          <span className={`state-dot state-${service.state}`} aria-hidden="true" />
          <h3>{service.name}</h3>
        </div>
        <p>{service.detail}</p>
        <span className="service-activity">
          {service.lastActivity ? `Last playback activity · ${formatTime(service.lastActivity)}` : `Checked · ${formatTime(service.checkedAt)}`}
        </span>
      </div>
      <div className="service-measure">
        <span className={`state-label state-text-${service.state}`}>{stateLabels[service.state]}</span>
        <span className="measure-value">{formatPercent(uptime.percent)}</span>
        <span className="measure-caption">
          {uptime.samples
            ? `${uptime.samples.toLocaleString()} ${sampleLabel}${uptime.samples === 1 ? '' : 's'} · 90 days`
            : 'No observations / 90 days'}
        </span>
      </div>
      <HistoryStrip days={days} serviceName={service.name} />
    </article>
  );
}

export function StatusPage() {
  const [snapshot, setSnapshot] = useState<StatusSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(true);
    try {
      const response = await fetch('/api/status', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error(`Status request failed (${response.status})`);
      const next = await response.json() as StatusSnapshot;
      setSnapshot(next);
      setError(null);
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
    const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      const activeRequest = request.current;
      request.current = null;
      activeRequest?.abort();
    };
  }, [refresh]);

  const stale = snapshot ? Date.now() - Date.parse(snapshot.updatedAt) > 3 * REFRESH_INTERVAL_MS : false;
  const groups = snapshot
    ? GROUP_ORDER.map((group) => ({ name: group, services: snapshot.services.filter((service) => service.group === group) }))
      .filter((group) => group.services.length > 0)
    : [];
  const overall = snapshot?.overall ?? 'unknown';

  return (
    <div className="status-page">
      <header className="status-header">
        <a className="status-brand" href="/" aria-label="NexusNights">
          <span>NEXUS</span><strong>NIGHTS</strong>
        </a>
        <span className="status-site-label">Public service report</span>
      </header>

      <main className="status-main">
        <div className="status-heading">
          <div>
            <h1>Service status</h1>
            <p>A live view of NexusNights systems and provider activity.</p>
          </div>
          <button className="refresh-button" type="button" onClick={() => void refresh()} disabled={refreshing}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16.2 8A6.5 6.5 0 0 0 4.7 5.3L3 7m0 0V3.8M3 7h3.2M3.8 12a6.5 6.5 0 0 0 11.5 2.7L17 13m0 0v3.2M17 13h-3.2" /></svg>
            {refreshing ? 'Updating' : 'Refresh'}
          </button>
        </div>

        {error && (
          <div className={`status-notice ${snapshot ? 'notice-stale' : 'notice-error'}`} role="alert">
            <span>{snapshot ? 'Live update failed. Showing the last known report.' : 'Service status could not be loaded.'} {error}</span>
            <button type="button" onClick={() => void refresh()}>Try again</button>
          </div>
        )}

        {snapshot ? (
          <>
            <section className={`overall-status overall-${overall}`} aria-live="polite">
              <span className="overall-indicator" aria-hidden="true" />
              <div>
                <h2>{overallLabel(overall)}</h2>
                <p>{stale ? 'The report may be out of date' : `Updated ${formatTime(snapshot.updatedAt)}`}</p>
              </div>
              {stale && <span className="stale-tag">STALE REPORT</span>}
            </section>

            {snapshot.historyPersistence === 'unavailable' && (
              <p className="persistence-warning" role="status">Uptime history could not be saved. Current service checks are still shown.</p>
            )}

            <div className="roster-intro">
              <h2>Services</h2>
              <p>Provider health reflects recent playback attempts, not external probes.</p>
            </div>

            <div className="roster">
              {groups.map(({ name, services }) => (
                <section className="service-group" key={name}>
                  <div className="group-heading">
                    <h2>{name}</h2>
                    <span>{services.length} {services.length === 1 ? 'service' : 'services'}</span>
                  </div>
                  <div className="service-list">
                    {services.map((service) => (
                      <ServiceRow key={service.id} service={service} days={snapshot.history[service.id] ?? []} />
                    ))}
                  </div>
                </section>
              ))}
            </div>

            <section className="incident-section" aria-labelledby="incident-heading">
              <div className="group-heading">
                <h2 id="incident-heading">Incident history</h2>
                <span>Last 90 days</span>
              </div>
              {snapshot.incidents.length ? (
                <ol className="incident-list">
                  {snapshot.incidents.map((incident) => (
                    <li key={incident.id}>
                      <span className={`incident-impact state-text-${incident.impact}`}>{incident.impact}</span>
                      <div>
                        <strong>{incident.serviceName}</strong>
                        <p>{formatTime(incident.startedAt)}{incident.resolvedAt ? ` — resolved ${formatTime(incident.resolvedAt)}` : ' — ongoing'}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="empty-incidents">No incidents recorded during the monitoring period.</p>
              )}
            </section>

            <footer className="status-footer">
              <span>
                {snapshot.monitoringSince
                  ? `Monitoring since ${formatTime(snapshot.monitoringSince)}`
                  : 'Monitoring start time is not available'}
              </span>
              <span>History is retained for up to 90 days. Unknown means no reliable observation.</span>
            </footer>
          </>
        ) : (
          <div className="status-loading" role="status">
            <span className={`state-dot state-${error ? 'outage' : 'unknown'}`} aria-hidden="true" />
            <span>{error ? 'Waiting for a successful status check.' : 'Checking NexusNights services…'}</span>
          </div>
        )}
      </main>
    </div>
  );
}
