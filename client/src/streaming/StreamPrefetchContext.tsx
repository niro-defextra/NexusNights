import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api, u } from '../api';
import type { AniSkipTimingsPublic, PlaybackConfigPublic } from '../api-types';
import { Close, Play, Spinner } from '../components/Icons';
import { useI18n } from '../i18n';
import { go, useRoute } from '../router';

export type PrefetchStatus = 'sniffing' | 'ready' | 'error';

export interface StartPrefetchInput {
  mediaId: string;
  tmdbId: number;
  kind: 'movie' | 'series';
  season?: number;
  episode?: number;
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  lang: string;
}

export interface StreamJob {
  mediaId: string;
  tmdbId: number;
  kind: 'movie' | 'series';
  season?: number;
  episode?: number;
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  lang: string;
  status: PrefetchStatus;
  startedAt: number;
  readyAt?: number;
  playback?: PlaybackConfigPublic;
  skipTimings?: AniSkipTimingsPublic | null;
  error?: string;
}

const PREFETCH_TTL_MS = 20 * 60 * 1000;

interface StreamPrefetchApi {
  jobs: StreamJob[];
  startPrefetch: (input: StartPrefetchInput) => void;
  getJob: (mediaId: string) => StreamJob | undefined;
  getPrefetched: (mediaId: string) => { playback: PlaybackConfigPublic; skipTimings: AniSkipTimingsPublic | null } | null;
  cancelJob: (mediaId: string) => void;
  dismissJob: (mediaId: string) => void;
}

const Ctx = createContext<StreamPrefetchApi | null>(null);

export function useStreamPrefetch(): StreamPrefetchApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('StreamPrefetchProvider missing');
  return v;
}

export function StreamPrefetchProvider({ children }: { children: ReactNode }) {
  const [jobsMap, setJobsMap] = useState<Map<string, StreamJob>>(() => new Map());
  const jobsRef = useRef(jobsMap);
  jobsRef.current = jobsMap;
  const controllersRef = useRef<Map<string, AbortController>>(new Map());

  useEffect(() => {
    return () => {
      for (const ac of controllersRef.current.values()) {
        ac.abort();
      }
      controllersRef.current.clear();
    };
  }, []);

  const updateJob = useCallback((mediaId: string, updater: (prev: StreamJob | undefined) => StreamJob | undefined) => {
    setJobsMap((prev) => {
      const next = new Map(prev);
      const updated = updater(prev.get(mediaId));
      if (updated) next.set(mediaId, updated);
      else next.delete(mediaId);
      return next;
    });
  }, []);

  const cancelJob = useCallback((mediaId: string) => {
    const ac = controllersRef.current.get(mediaId);
    if (ac) {
      ac.abort();
      controllersRef.current.delete(mediaId);
    }
    updateJob(mediaId, () => undefined);
  }, [updateJob]);

  const dismissJob = useCallback((mediaId: string) => {
    const ac = controllersRef.current.get(mediaId);
    if (ac) {
      ac.abort();
      controllersRef.current.delete(mediaId);
    }
    updateJob(mediaId, () => undefined);
  }, [updateJob]);

  const startPrefetch = useCallback((input: StartPrefetchInput) => {
    const existing = jobsRef.current.get(input.mediaId);
    if (existing?.status === 'sniffing') return;
    if (existing?.status === 'ready' && existing.readyAt && Date.now() - existing.readyAt < PREFETCH_TTL_MS) {
      return;
    }

    const oldAc = controllersRef.current.get(input.mediaId);
    if (oldAc) oldAc.abort();

    const ac = new AbortController();
    controllersRef.current.set(input.mediaId, ac);

    const startedAt = Date.now();
    updateJob(input.mediaId, () => ({
      ...input,
      status: 'sniffing',
      startedAt,
    }));

    void (async () => {
      const timeoutId = window.setTimeout(() => ac.abort(), 60_000);
      try {
        const res =
          input.kind === 'movie'
            ? await api.playbackMovie(input.tmdbId, input.lang, ac.signal)
            : await api.playbackTV(input.tmdbId, input.season ?? 1, input.episode ?? 1, input.lang, ac.signal);

        if (ac.signal.aborted) return;

        let playback = res.playback;
        if (playback?.source?.url?.includes('/api/streaming/resolve-native')) {
          const candidates = [playback.source, ...(playback.alternatives ?? [])];
          for (let i = 0; i < candidates.length; i++) {
            const candidate = candidates[i];
            if (!candidate?.url?.includes('/api/streaming/resolve-native')) {
              if (i > 0) {
                const rest = candidates.filter((_, idx) => idx !== i);
                playback = { ...playback, source: candidate, alternatives: rest };
              }
              break;
            }
            try {
              const nativeRes = await fetch(u('/api/streaming/resolve-native') || '/api/streaming/resolve-native', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  tmdbId: input.tmdbId,
                  kind: input.kind,
                  season: input.season,
                  episode: input.episode,
                  provider: candidate.provider,
                  targetUrl: candidate.embedUrl || undefined,
                }),
                signal: ac.signal,
              });
              if (ac.signal.aborted) return;
              const nativeData = await nativeRes.json().catch(() => null);
              if (nativeData?.ok && nativeData?.streamUrl) {
                const resolvedSource = {
                  ...candidate,
                  url: nativeData.streamUrl,
                  ...(Array.isArray(nativeData.subtitles) && nativeData.subtitles.length > 0
                    ? { subtitles: nativeData.subtitles }
                    : {}),
                };
                const rest = candidates.filter((_, idx) => idx !== i);
                playback = { ...playback, source: resolvedSource, alternatives: rest };
                break;
              }
            } catch {
              if (ac.signal.aborted) return;
            }
          }
        }

        if (ac.signal.aborted) return;
        updateJob(input.mediaId, (prev) =>
          prev
            ? {
                ...prev,
                status: 'ready',
                readyAt: Date.now(),
                playback,
                skipTimings: res.skipTimings ?? null,
                error: undefined,
              }
            : undefined,
        );
      } catch (err: any) {
        if (ac.signal.aborted) return;
        updateJob(input.mediaId, (prev) =>
          prev
            ? {
                ...prev,
                status: 'error',
                error:
                  err instanceof Error && err.message
                    ? err.message
                    : input.lang === 'ar'
                    ? 'تعذر تجهيز البث لهذا العنوان'
                    : 'Could not prepare stream for this title',
              }
            : undefined,
        );
      } finally {
        window.clearTimeout(timeoutId);
        if (controllersRef.current.get(input.mediaId) === ac) {
          controllersRef.current.delete(input.mediaId);
        }
      }
    })();
  }, [updateJob]);

  const getJob = useCallback((mediaId: string) => jobsRef.current.get(mediaId), []);

  const getPrefetched = useCallback((mediaId: string) => {
    const job = jobsRef.current.get(mediaId);
    if (!job || job.status !== 'ready' || !job.playback) return null;
    if (job.readyAt && Date.now() - job.readyAt > PREFETCH_TTL_MS) return null;
    return {
      playback: job.playback,
      skipTimings: job.skipTimings ?? null,
    };
  }, []);

  const jobs = useMemo(() => Array.from(jobsMap.values()).sort((a, b) => b.startedAt - a.startedAt), [jobsMap]);

  const value = useMemo<StreamPrefetchApi>(
    () => ({ jobs, startPrefetch, getJob, getPrefetched, cancelJob, dismissJob }),
    [jobs, startPrefetch, getJob, getPrefetched, cancelJob, dismissJob],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <StreamPrefetchTray />
    </Ctx.Provider>
  );
}

function StreamPrefetchTray() {
  const { lang } = useI18n();
  const ar = lang === 'ar';
  const route = useRoute();
  const { jobs, cancelJob, dismissJob, startPrefetch } = useStreamPrefetch();
  const [now, setNow] = useState(() => Date.now());

  const hasSniffing = jobs.some((j) => j.status === 'sniffing');
  useEffect(() => {
    if (!hasSniffing) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasSniffing]);

  const visibleJobs = jobs.filter((job) => !(route.name === 'watch' && route.id === job.mediaId)).slice(0, 3);
  if (visibleJobs.length === 0) return null;

  return (
    <aside
      aria-live="polite"
      className="pointer-events-none fixed bottom-20 end-3 z-[65] flex w-[min(22.5rem,calc(100vw-1.5rem))] flex-col gap-2.5 sm:bottom-5 sm:end-5"
    >
      {visibleJobs.map((job) => {
        const elapsedSec = Math.max(0, Math.floor((now - job.startedAt) / 1000));
        const isReady = job.status === 'ready';
        const isError = job.status === 'error';

        return (
          <div
            key={job.mediaId}
            className={`pointer-events-auto relative overflow-hidden rounded-2xl border bg-coal/95 p-3 shadow-[0_20px_50px_-14px_rgba(0,0,0,0.92)] backdrop-blur-xl animate-toast-in transition-colors duration-300 ${
              isReady
                ? 'border-gilt/50 hover:border-gilt'
                : isError
                ? 'border-blood/55'
                : 'border-white/14'
            }`}
          >
            <div className="flex items-center gap-3">
              {/* Clickable main area when ready */}
              <button
                type="button"
                disabled={!isReady}
                onClick={() => {
                  if (!isReady) return;
                  go.watch(job.mediaId);
                }}
                className={`flex min-w-0 flex-1 items-center gap-3 text-start outline-none ${
                  isReady ? 'cursor-pointer group' : 'cursor-default'
                }`}
              >
                {job.posterUrl ? (
                  <img
                    src={u(job.posterUrl)}
                    alt=""
                    className="h-13 w-9 shrink-0 rounded-lg object-cover ring-1 ring-white/10"
                  />
                ) : (
                  <div className="flex h-13 w-9 shrink-0 items-center justify-center rounded-lg bg-crypt ring-1 ring-white/10 text-dust">
                    <Play className="size-4" />
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {job.status === 'sniffing' && <Spinner className="size-3.5 shrink-0 text-blood-hot" />}
                    {isReady && (
                      <span className="size-2 shrink-0 rounded-full bg-gilt shadow-[0_0_8px_rgba(212,175,106,0.75)]" />
                    )}
                    <p dir="auto" className="truncate text-xs font-semibold text-bone group-hover:text-gilt transition-colors">
                      {job.title}
                      {job.subtitle ? ` · ${job.subtitle}` : ''}
                    </p>
                  </div>

                  <p className="mt-1 flex items-center gap-1.5 text-[11px] leading-snug text-dust">
                    {job.status === 'sniffing' && (
                      <>
                        <span className="truncate">
                          {ar ? 'جاري استخراج البث وتخطي الإعلانات…' : 'Extracting stream, skipping ads…'}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-dust/80">
                          {elapsedSec}s
                        </span>
                      </>
                    )}
                    {isReady && (
                      <span className="font-medium text-gilt">
                        {ar ? 'البث جاهز — اضغط هنا أو على زر التشغيل' : 'Stream ready — tap here or Play'}
                      </span>
                    )}
                    {isError && (
                      <span className="line-clamp-2 text-blood-hot">
                        {job.error}
                      </span>
                    )}
                  </p>
                </div>
              </button>

              <div className="flex shrink-0 items-center gap-1">
                {isReady && (
                  <button
                    type="button"
                    onClick={() => {
                      go.watch(job.mediaId);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-blood px-2.5 text-[11px] font-bold text-white transition hover:bg-blood-hot active:scale-95"
                  >
                    <Play className="size-3 fill-current rtl:-scale-x-100" />
                    <span>{ar ? 'تشغيل' : 'Watch'}</span>
                  </button>
                )}

                {isError && (
                  <button
                    type="button"
                    onClick={() =>
                      startPrefetch({
                        mediaId: job.mediaId,
                        tmdbId: job.tmdbId,
                        kind: job.kind,
                        season: job.season,
                        episode: job.episode,
                        title: job.title,
                        subtitle: job.subtitle,
                        posterUrl: job.posterUrl,
                        lang: job.lang,
                      })
                    }
                    className="inline-flex h-8 items-center rounded-lg border border-white/15 bg-white/8 px-2.5 text-[11px] font-semibold text-bone transition hover:bg-white/14"
                  >
                    {ar ? 'إعادة' : 'Retry'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => (job.status === 'sniffing' ? cancelJob(job.mediaId) : dismissJob(job.mediaId))}
                  aria-label={ar ? 'إلغاء' : 'Cancel'}
                  title={ar ? 'إلغاء' : 'Cancel'}
                  className="inline-flex size-8 items-center justify-center rounded-lg text-dust transition hover:bg-white/10 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                >
                  <Close className="size-3.5" />
                </button>
              </div>
            </div>

            {job.status === 'sniffing' && (
              <div className="mt-2.5 h-[2px] w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full w-1/2 rounded-full bg-gradient-to-r from-blood/40 via-blood-hot to-gilt/70 animate-shimmer"
                  style={{ backgroundSize: '200% 100%' }}
                />
              </div>
            )}
          </div>
        );
      })}
    </aside>
  );
}
