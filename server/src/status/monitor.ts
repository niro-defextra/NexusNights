import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LibraryService } from '../library/service';
import { roomRegistry } from '../realtime/room-registry';
import { providerHealth } from '../streaming/provider-health';
import { providerRegistry } from '../streaming/provider-registry';

export type ServiceState = 'operational' | 'degraded' | 'outage' | 'unknown' | 'disabled';
type ServiceGroup = 'Core services' | 'Streaming providers' | 'Connected platforms' | 'External dependencies';

export interface StatusService {
  id: string;
  name: string;
  group: ServiceGroup;
  state: ServiceState;
  detail: string;
  checkedAt: string;
  lastActivity: string | null;
  attempts: number | null;
  successRate: number | null;
}

export interface StatusHistoryDay {
  date: string;
  state: ServiceState;
  uptimePercent: number | null;
  checks: number;
  successfulChecks: number;
  attempts: number;
  successfulAttempts: number;
}

export interface StatusIncident {
  id: string;
  serviceId: string;
  serviceName: string;
  impact: 'degraded' | 'outage';
  startedAt: string;
  resolvedAt: string | null;
}

export interface PublicStatusSnapshot {
  overall: ServiceState;
  updatedAt: string;
  monitoringSince: string | null;
  historyPersistence: 'available' | 'unavailable';
  services: StatusService[];
  history: Record<string, StatusHistoryDay[]>;
  incidents: StatusIncident[];
}

interface DailyCounts {
  checks: number;
  operational: number;
  degraded: number;
  outage: number;
  attempts: number;
  successes: number;
}

interface PersistedHistory {
  days: Record<string, Record<string, DailyCounts>>;
  incidents: StatusIncident[];
  lastStates: Record<string, ServiceState>;
  monitoringSince: string | null;
}

interface ProviderTotals {
  attempts: number;
  successes: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 90;
const SAMPLE_INTERVAL_MS = 60 * 1000;
const SAVE_INTERVAL_MS = 5 * 60 * 1000;
const PROVIDER_ACTIVITY_WINDOW_MS = 30 * 60 * 1000;

function emptyCounts(): DailyCounts {
  return { checks: 0, operational: 0, degraded: 0, outage: 0, attempts: 0, successes: 0 };
}

function isKnownState(state: ServiceState): boolean {
  return state !== 'unknown' && state !== 'disabled';
}

function isPersistedHistory(value: unknown): value is PersistedHistory {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<PersistedHistory>;
  return Boolean(
    data.days &&
    typeof data.days === 'object' &&
    Array.isArray(data.incidents) &&
    data.lastStates &&
    typeof data.lastStates === 'object' &&
    (data.monitoringSince === null || typeof data.monitoringSince === 'string'),
  );
}

export class StatusMonitor {
  private readonly filePath: string;
  private history: PersistedHistory = {
    days: {},
    incidents: [],
    lastStates: {},
    monitoringSince: null,
  };
  private previousProviderTotals = new Map<string, ProviderTotals>();
  private realtimeReady = false;
  private currentServices: StatusService[] = [];
  private lastCollectedAt = 0;
  private lastSavedAt = 0;
  private dirty = false;
  private collecting = false;
  private timer: NodeJS.Timeout | null = null;
  private saveChain: Promise<void> = Promise.resolve();
  private persistenceUnavailable = false;

  private constructor(private readonly svc: LibraryService) {
    this.filePath = path.join(svc.cfg.dataDir, 'status-history.json');
  }

  static async create(svc: LibraryService): Promise<StatusMonitor> {
    const monitor = new StatusMonitor(svc);
    await monitor.load();
    return monitor;
  }

  setRealtimeReady(ready: boolean): void {
    this.realtimeReady = ready;
  }

  async start(): Promise<void> {
    if (this.timer) return;
    await this.collect();
    this.timer = setInterval(() => {
      void this.collect().catch((error: unknown) => {
        console.error('[StatusMonitor] Status collection failed:', error);
      });
    }, SAMPLE_INTERVAL_MS);
    this.timer.unref();
  }

  async refresh(): Promise<void> {
    await this.collect();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.persist(true);
  }

  getSnapshot(): PublicStatusSnapshot {
    const services = this.currentServices.length ? this.currentServices : this.readServices(Date.now());
    const history: Record<string, StatusHistoryDay[]> = {};
    for (const service of services) {
      history[service.id] = this.historyFor(service);
    }

    return {
      overall: this.overallState(services),
      updatedAt: new Date(this.lastCollectedAt || Date.now()).toISOString(),
      monitoringSince: this.history.monitoringSince,
      historyPersistence: this.persistenceUnavailable ? 'unavailable' : 'available',
      services,
      history,
      incidents: [...this.history.incidents].sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    };
  }

  private async load(): Promise<void> {
    let raw: string;
    try {
      raw = await fsp.readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.persistenceUnavailable = true;
        console.error('[StatusMonitor] Could not access persisted status history:', error);
      }
      return;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isPersistedHistory(parsed)) throw new Error('Invalid status history format');
      this.history = parsed;
      this.pruneHistory(Date.now());
    } catch (error) {
      console.error('[StatusMonitor] Could not load persisted status history:', error);
      this.persistenceUnavailable = true;
    }
  }

  private readServices(now: number): StatusService[] {
    const checkedAt = new Date(now).toISOString();
    const clientIndex = path.join(this.svc.cfg.clientDir, 'index.html');
    const statusPage = path.join(this.svc.cfg.clientDir, 'status.html');
    const webAvailable = !this.svc.cfg.isProd || (fs.existsSync(clientIndex) && fs.existsSync(statusPage));

    const core: StatusService[] = [
      {
        id: 'web',
        name: 'Web application',
        group: 'Core services',
        state: webAvailable ? 'operational' : 'outage',
        detail: webAvailable ? 'The web client is available' : 'The production web client build is missing',
        checkedAt,
        lastActivity: null,
        attempts: null,
        successRate: null,
      },
      {
        id: 'api',
        name: 'NexusNights API',
        group: 'Core services',
        state: 'operational',
        detail: 'Responding to status requests',
        checkedAt,
        lastActivity: null,
        attempts: null,
        successRate: null,
      },
      {
        id: 'rooms',
        name: 'Watch rooms',
        group: 'Core services',
        state: this.realtimeReady ? 'operational' : 'unknown',
        detail: this.realtimeReady ? 'Real-time service is attached' : 'Waiting for the real-time service',
        checkedAt,
        lastActivity: null,
        attempts: null,
        successRate: null,
      },
      {
        id: 'library',
        name: 'Catalog & local library',
        group: 'Core services',
        state: 'operational',
        detail: this.svc.status.state === 'scanning' ? 'Library scan in progress' : 'Library index is available',
        checkedAt,
        lastActivity: this.svc.store.scannedAt,
        attempts: null,
        successRate: null,
      },
    ];

    const providers = providerRegistry.getStatuses().map((provider): StatusService => {
      const stats = providerHealth.getStats(provider.id);
      const lastActivityMs = Math.max(stats?.lastSuccess ?? 0, stats?.lastFailure ?? 0);
      const lastActivity = lastActivityMs ? new Date(lastActivityMs).toISOString() : null;
      const recent = lastActivityMs > 0 && now - lastActivityMs <= PROVIDER_ACTIVITY_WINDOW_MS;
      const rate = stats && stats.totalAttempts > 0
        ? (stats.successfulAttempts / stats.totalAttempts) * 100
        : null;
      const enabled = this.svc.cfg.streaming.enabled && provider.isEnabled && provider.isSupported;
      let state: ServiceState;
      let detail: string;

      if (!enabled) {
        state = 'disabled';
        detail = 'Not enabled for this deployment';
      } else if (!recent || !stats?.totalAttempts) {
        state = 'unknown';
        detail = stats?.totalAttempts ? 'No playback activity in the last 30 minutes' : 'No playback attempts recorded yet';
      } else if (provider.inCooldown || (rate !== null && rate < 60)) {
        state = 'degraded';
        detail = 'Recent playback attempts show failures';
      } else {
        state = 'operational';
        detail = 'Recent playback attempts are succeeding';
      }

      return {
        id: `provider-${provider.id}`,
        name: provider.name,
        group: 'Streaming providers',
        state,
        detail,
        checkedAt,
        lastActivity,
        attempts: stats?.totalAttempts ?? 0,
        successRate: rate,
      };
    });

    const platforms: StatusService[] = [
      ['desktop', 'Desktop app'],
      ['android', 'Android app'],
      ['tv', 'Samsung TV app'],
      ['discord', 'Discord Activity'],
    ].map(([id, name]) => ({
      id: `platform-${id}`,
      name,
      group: 'Connected platforms',
      state: 'unknown',
      detail: 'Availability is not monitored separately',
      checkedAt,
      lastActivity: null,
      attempts: null,
      successRate: null,
    }));

    const dependencies: StatusService[] = [
      {
        id: 'metadata',
        name: 'TMDB metadata',
        group: 'External dependencies',
        state: this.svc.tmdb.enabled ? 'unknown' : 'disabled',
        detail: this.svc.tmdb.enabled ? 'External availability is not actively probed' : 'External metadata is not enabled',
        checkedAt,
        lastActivity: null,
        attempts: null,
        successRate: null,
      },
      {
        id: 'identity',
        name: 'External sign-in',
        group: 'External dependencies',
        state: 'unknown',
        detail: 'Discord and Google sign-in availability is not actively probed',
        checkedAt,
        lastActivity: null,
        attempts: null,
        successRate: null,
      },
      {
        id: 'rooms-active',
        name: 'Active watch rooms',
        group: 'Core services',
        state: this.realtimeReady ? 'operational' : 'unknown',
        detail: this.realtimeReady
          ? `${roomRegistry.getAllRooms().length} active room${roomRegistry.getAllRooms().length === 1 ? '' : 's'}`
          : 'Real-time service is not ready',
        checkedAt,
        lastActivity: null,
        attempts: null,
        successRate: null,
      },
    ];

    return [...core, ...providers, ...platforms, ...dependencies];
  }

  private async collect(): Promise<void> {
    if (this.collecting) return;
    this.collecting = true;
    try {
      const now = Date.now();
      const services = this.readServices(now);
      const stateChanges = this.recordSample(services, now);
      this.currentServices = services;
      this.lastCollectedAt = now;
      if (stateChanges) this.dirty = true;
      if (this.dirty && (stateChanges || now - this.lastSavedAt >= SAVE_INTERVAL_MS)) {
        try {
          await this.persist(stateChanges);
        } catch (error) {
          console.error('[StatusMonitor] Could not persist status history:', error);
        }
      }
    } finally {
      this.collecting = false;
    }
  }

  private recordSample(services: StatusService[], now: number): boolean {
    const date = new Date(now).toISOString().slice(0, 10);
    const day = this.history.days[date] ?? (this.history.days[date] = {});
    const firstSample = !this.history.monitoringSince;
    if (!this.history.monitoringSince) this.history.monitoringSince = new Date(now).toISOString();
    let stateChanged = firstSample;

    for (const service of services) {
      const counts = day[service.id] ?? (day[service.id] = emptyCounts());
      if (service.group === 'Core services' && isKnownState(service.state)) {
        counts.checks += 1;
        if (service.state === 'operational') counts.operational += 1;
        if (service.state === 'degraded') counts.degraded += 1;
        if (service.state === 'outage') counts.outage += 1;
      }

      if (service.group === 'Streaming providers') {
        const providerId = service.id.slice('provider-'.length);
        const stats = providerHealth.getStats(providerId);
        const totals = {
          attempts: stats?.totalAttempts ?? 0,
          successes: stats?.successfulAttempts ?? 0,
        };
        const previous = this.previousProviderTotals.get(providerId);
        if (previous && totals.attempts >= previous.attempts && totals.successes >= previous.successes) {
          counts.attempts += totals.attempts - previous.attempts;
          counts.successes += totals.successes - previous.successes;
        }
        this.previousProviderTotals.set(providerId, totals);
      }

      if (service.group !== 'Core services' && service.group !== 'Streaming providers') continue;
      const previousState = this.history.lastStates[service.id];
      if (previousState !== service.state) {
        const transitionFrom = previousState && isKnownState(previousState) ? previousState : 'operational';
        stateChanged = this.updateIncident(service, transitionFrom, now) || stateChanged;
      }
      this.history.lastStates[service.id] = service.state;
    }

    this.pruneHistory(now);
    this.dirty = true;
    return stateChanged;
  }

  private updateIncident(service: StatusService, previous: ServiceState, now: number): boolean {
    if (!isKnownState(previous)) return false;
    const active = this.history.incidents.find((incident) => incident.serviceId === service.id && !incident.resolvedAt);

    if (service.state === 'degraded' || service.state === 'outage') {
      if (active) {
        if (active.impact === service.state) return false;
        active.impact = service.state;
        return true;
      }
      this.history.incidents.push({
        id: randomUUID(),
        serviceId: service.id,
        serviceName: service.name,
        impact: service.state,
        startedAt: new Date(now).toISOString(),
        resolvedAt: null,
      });
      return true;
    }

    if (service.state === 'operational' && active) {
      active.resolvedAt = new Date(now).toISOString();
      return true;
    }
    return false;
  }

  private historyFor(service: StatusService): StatusHistoryDay[] {
    const now = Date.now();
    return Array.from({ length: RETENTION_DAYS }, (_, index) => {
      const date = new Date(Date.UTC(
        new Date(now).getUTCFullYear(),
        new Date(now).getUTCMonth(),
        new Date(now).getUTCDate() - (RETENTION_DAYS - 1 - index),
      )).toISOString().slice(0, 10);
      const counts = this.history.days[date]?.[service.id];
      const isProvider = service.group === 'Streaming providers';
      const denominator = isProvider ? counts?.attempts ?? 0 : counts?.checks ?? 0;
      const numerator = isProvider ? counts?.successes ?? 0 : counts?.operational ?? 0;
      const uptimePercent = denominator > 0 ? (numerator / denominator) * 100 : null;
      let state: ServiceState = 'unknown';

      if (denominator > 0) {
        if (isProvider) {
          state = uptimePercent === 0 ? 'outage' : uptimePercent !== null && uptimePercent < 60 ? 'degraded' : 'operational';
        } else if ((counts?.outage ?? 0) > 0) {
          state = counts?.operational ? 'degraded' : 'outage';
        } else if ((counts?.degraded ?? 0) > 0) {
          state = 'degraded';
        } else {
          state = 'operational';
        }
      }

      return {
        date,
        state,
        uptimePercent,
        checks: counts?.checks ?? 0,
        successfulChecks: counts?.operational ?? 0,
        attempts: counts?.attempts ?? 0,
        successfulAttempts: counts?.successes ?? 0,
      };
    });
  }

  private overallState(services: StatusService[]): ServiceState {
    const monitored = services.filter((service) => service.state !== 'unknown' && service.state !== 'disabled');
    if (monitored.some((service) => service.state === 'outage')) return 'outage';
    if (monitored.some((service) => service.state === 'degraded')) return 'degraded';
    return monitored.length ? 'operational' : 'unknown';
  }

  private pruneHistory(now: number): void {
    const cutoff = new Date(now - (RETENTION_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
    for (const date of Object.keys(this.history.days)) {
      if (date < cutoff) delete this.history.days[date];
    }
    const incidentCutoff = now - RETENTION_DAYS * DAY_MS;
    this.history.incidents = this.history.incidents.filter((incident) =>
      !incident.resolvedAt || Date.parse(incident.resolvedAt) >= incidentCutoff,
    );
  }

  private async persist(force: boolean): Promise<void> {
    if (!force && (!this.dirty || Date.now() - this.lastSavedAt < SAVE_INTERVAL_MS)) return;
    const revisionAtSave = JSON.stringify(this.history);
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    const write = this.saveChain.catch(() => undefined).then(async () => {
      await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
      await fsp.writeFile(tempPath, revisionAtSave, 'utf8');
      await fsp.rename(tempPath, this.filePath);
      this.lastSavedAt = Date.now();
      if (JSON.stringify(this.history) === revisionAtSave) this.dirty = false;
      this.persistenceUnavailable = false;
    });
    this.saveChain = write;
    try {
      await write;
    } catch (error) {
      this.persistenceUnavailable = true;
      throw error;
    }
  }
}
