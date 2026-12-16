import fs from 'node:fs';
import type { ProviderAdapter, ProviderMediaRequest, ProviderStatusInfo, ProviderTestResult } from './types';
import { writeJsonAtomic } from '../util/fsx';
import { AetherAdapter } from './adapters/aether-adapter';
import { VixSrcAdapter } from './adapters/vixsrc-adapter';
import { VidriftAdapter } from './adapters/vidrift-adapter';
import { DizibalAdapter } from './adapters/dizibal-adapter';
import { FourKHDHubAdapter } from './adapters/fourkhdhub-adapter';
import { MoviesDriveAdapter } from './adapters/moviesdrive-adapter';
import { HDHub4uAdapter } from './adapters/hdhub4u-adapter';
import { ArabAdapter } from './adapters/arab-adapter';
import { HiAnimeAdapter } from './adapters/hianime-adapter';
import { providerHealth } from './provider-health';

export class ProviderRegistry {
  private adapters = new Map<string, ProviderAdapter>();
  private disabledProviders = new Set<string>();
  private persistPath: string | null = null;

  constructor() {
    this.registerDefaults();
  }

  private registerDefaults() {
    this.register(new ArabAdapter());     // Dedicated Arabic movies & series provider
    this.register(new HiAnimeAdapter());  // Dedicated anime provider
    this.register(new MoviesDriveAdapter()); // Direct HTTP 1080p/4K WEB-DL via GDFlix & HubCloud (datacenter-resilient JSON API)
    this.register(new HDHub4uAdapter());     // Direct HTTP 1080p/4K WEB-DL via Pingora IMDb index & HubDrive/HubCloud
    this.register(new FourKHDHubAdapter());  // Direct HTTP 1080p/4K MP4/MKV streams (no sniffer overhead)
    this.register(new AetherAdapter());      // General embed provider: multi-audio & direct M3U8/MP4
    this.register(new VixSrcAdapter());      // General embed provider: fast direct HLS
    this.register(new VidriftAdapter());     // General embed provider: fast clean M3U8 proxy
    this.register(new DizibalAdapter());     // Turkish priority & English-audio fallback
  }

  initPersistence(filePath: string): void {
    this.persistPath = filePath;
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.disabled)) {
          this.disabledProviders = new Set(parsed.disabled.map((s: string) => String(s).toLowerCase()));
          console.log(`[ProviderRegistry] Loaded state from ${filePath}: ${this.disabledProviders.size} disabled provider(s)`);
        }
      }
    } catch (e) {
      console.warn('[ProviderRegistry] Could not load persisted state:', e);
    }
  }

  private savePersistence(): void {
    if (!this.persistPath) return;
    void writeJsonAtomic(this.persistPath, {
      disabled: Array.from(this.disabledProviders),
    }).catch((e) => {
      console.warn('[ProviderRegistry] Could not save persisted state:', e);
    });
  }

  register(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.id.toLowerCase(), adapter);
  }

  get(id: string): ProviderAdapter | undefined {
    return this.adapters.get(id.toLowerCase());
  }

  getAll(): ProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  getSupported(): ProviderAdapter[] {
    return this.getAll().filter((a) => a.isSupported);
  }

  isEnabled(id: string): boolean {
    return !this.disabledProviders.has(id.toLowerCase());
  }

  setEnabled(id: string, enabled: boolean): boolean {
    const key = id.toLowerCase();
    if (enabled) {
      this.disabledProviders.delete(key);
    } else {
      this.disabledProviders.add(key);
    }
    this.savePersistence();
    return this.isEnabled(key);
  }

  /**
   * Returns all providers that are both technically supported AND currently enabled by user
   */
  getActive(): ProviderAdapter[] {
    return this.getSupported().filter((a) => this.isEnabled(a.id));
  }

  getStatuses(): ProviderStatusInfo[] {
    const all = this.getAll();
    return all.map((adapter) => {
      const stats = providerHealth.getStats(adapter.id);
      const inCooldown = providerHealth.isProviderInCooldown(adapter.id);
      const healthScore = Math.round(providerHealth.getProviderScore(adapter.id) * 100);
      const total = stats?.totalAttempts || 0;
      const success = stats?.successfulAttempts || 0;
      const rate = total > 0 ? `${((success / total) * 100).toFixed(1)}%` : 'N/A';

      let description = '';
      let unsupportedReason: string | undefined = undefined;

      if (adapter.id === 'arab-media') {
        description = 'Dedicated Arabic cinema and television provider offering high-speed 1080p multi-server playback';
      } else if (adapter.id === 'aether') {
        description = 'Primary general provider (#1): multi-audio and high-speed native M3U8/MP4 playback';
      } else if (adapter.id === 'vixsrc') {
        description = 'Second general provider (#2): fast direct HLS playlist extraction with valid token';
      } else if (adapter.id === 'vidrift') {
        description = 'Third general provider (#3): fast multi-language M3U8 stream proxy';
      } else if (adapter.id === 'dizibal') {
        description = 'Turkish streaming provider with direct M3U8 sources & English-audio fallback (#4)';
      } else if (adapter.id === 'moviesdrive') {
        description = 'Direct HTTP 1080p/4K WEB-DL provider via GDFlix & HubCloud (datacenter-friendly)';
      } else if (adapter.id === 'hdhub4u') {
        description = 'Direct HTTP 1080p/4K WEB-DL provider via Pingora IMDb search & HubDrive/HubCloud';
      } else if (adapter.id === '4khdhub') {
        description = 'Direct HTTP 1080p/4K provider with fast HubCloud streams and zero sniffer overhead';
      } else if (adapter.id === 'hianime') {
        description = 'Dedicated anime provider with direct native HLS & soft subtitles';
      } else {
        description = `Streaming provider (${adapter.name})`;
      }

      return {
        id: adapter.id,
        name: adapter.name,
        description,
        isSupported: adapter.isSupported,
        isEnabled: this.isEnabled(adapter.id),
        basePriority: adapter.basePriority,
        supportedTypes: adapter.supportedTypes,
        inCooldown,
        healthScore,
        totalAttempts: total,
        successfulAttempts: success,
        successRate: rate,
        lastSuccess: stats?.lastSuccess ? new Date(stats.lastSuccess).toISOString() : null,
        lastFailure: stats?.lastFailure ? new Date(stats.lastFailure).toISOString() : null,
        unsupportedReason,
      };
    });
  }

  async testProvider(
    id: string,
    req: ProviderMediaRequest = { kind: 'movie', tmdbId: 1368337 }
  ): Promise<ProviderTestResult> {
    const adapter = this.get(id);
    if (!adapter) {
      return {
        providerId: id,
        providerName: id,
        success: false,
        durationMs: 0,
        sourceCount: 0,
        sources: [],
        diagnostics: [`Provider '${id}' not registered`],
        error: 'provider_not_found',
      };
    }

    const start = Date.now();
    try {
      const res = await Promise.race([
        adapter.resolve(req),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Provider test timed out (6000ms)')), 6000)
        ),
      ]);
      const durationMs = Date.now() - start;
      const success = res.sources.length > 0;
      return {
        providerId: adapter.id,
        providerName: adapter.name,
        success,
        durationMs,
        sourceCount: res.sources.length,
        sources: res.sources,
        diagnostics: res.diagnostics,
      };
    } catch (err: any) {
      const durationMs = Date.now() - start;
      return {
        providerId: adapter.id,
        providerName: adapter.name,
        success: false,
        durationMs,
        sourceCount: 0,
        sources: [],
        diagnostics: [err.message || 'Unknown error during provider test'],
        error: err.message,
      };
    }
  }

  async checkHealth(): Promise<Record<string, boolean>> {
    const results: Record<string, boolean> = {};
    for (const adapter of this.getSupported()) {
      results[adapter.id] = adapter.healthCheck ? await adapter.healthCheck() : true;
    }
    return results;
  }
}

// Global singleton instance
export const providerRegistry = new ProviderRegistry();
