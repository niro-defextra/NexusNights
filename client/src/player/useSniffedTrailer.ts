import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { u } from '../api';

export type TrailerPhase = 'idle' | 'backdrop' | 'immersive';

interface UseSniffedTrailerOptions {
  kind: 'movie' | 'series';
  tmdbId: number | null | undefined;
  idleBackdropMs?: number;
  idleImmersiveMs?: number;
}

export interface SniffedTrailerState {
  videoRef: React.RefObject<HTMLVideoElement>;
  trailerStreamUrl: string | null;
  hasTrailer: boolean;
  sniffing: boolean;
  videoReady: boolean;
  trailerPhase: TrailerPhase;
  isImmersive: boolean;
  showBackdropVideo: boolean;
  playTrailerNow: () => void;
  exitTrailer: () => void;
  onVideoReady: () => void;
  onVideoError: () => void;
}

/**
 * Fetches a title's YouTube trailer key from TMDB, sniffs a direct playable
 * stream via `/api/trailer/stream/:key` (never embedding a YouTube iframe),
 * and manages HLS/MP4 playback across hero-backdrop and immersive theater modes.
 */
export function useSniffedTrailer({
  kind,
  tmdbId,
  idleBackdropMs = 5000,
  idleImmersiveMs = 10000,
}: UseSniffedTrailerOptions): SniffedTrailerState {
  const [trailerStreamUrl, setTrailerStreamUrl] = useState<string | null>(null);
  const [hasTrailer, setHasTrailer] = useState(false);
  const [sniffing, setSniffing] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [trailerPhase, setTrailerPhase] = useState<TrailerPhase>('idle');

  const trailerStreamUrlRef = useRef<string | null>(null);
  trailerStreamUrlRef.current = trailerStreamUrl;
  const trailerPhaseRef = useRef<TrailerPhase>('idle');
  trailerPhaseRef.current = trailerPhase;

  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const immersiveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPhaseChangeRef = useRef<number>(0);
  const lastMousePosRef = useRef<{ x: number; y: number } | null>(null);

  const clearTimers = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (immersiveTimerRef.current) {
      clearTimeout(immersiveTimerRef.current);
      immersiveTimerRef.current = null;
    }
  }, []);

  const scheduleIdle = useCallback(() => {
    clearTimers();
    if (!trailerStreamUrlRef.current) return;

    idleTimerRef.current = setTimeout(() => {
      setTrailerPhase('backdrop');
      lastPhaseChangeRef.current = Date.now();

      immersiveTimerRef.current = setTimeout(() => {
        setTrailerPhase('immersive');
        lastPhaseChangeRef.current = Date.now();
      }, idleImmersiveMs);
    }, idleBackdropMs);
  }, [clearTimers, idleBackdropMs, idleImmersiveMs]);

  const exitTrailer = useCallback(() => {
    if (trailerPhaseRef.current !== 'idle') {
      setTrailerPhase('idle');
      lastPhaseChangeRef.current = Date.now();
    }
    scheduleIdle();
  }, [scheduleIdle]);

  const handleUserActivity = useCallback((e?: Event) => {
    if (trailerPhaseRef.current === 'immersive') {
      if (Date.now() - lastPhaseChangeRef.current < 600) {
        return;
      }
    }

    if (e instanceof MouseEvent && e.type === 'mousemove') {
      if (lastMousePosRef.current) {
        const dx = e.clientX - lastMousePosRef.current.x;
        const dy = e.clientY - lastMousePosRef.current.y;
        if (Math.hypot(dx, dy) < 12) {
          return;
        }
      }
      lastMousePosRef.current = { x: e.clientX, y: e.clientY };
    }

    if (trailerPhaseRef.current !== 'idle') {
      setTrailerPhase('idle');
      lastPhaseChangeRef.current = Date.now();
    }
    scheduleIdle();
  }, [scheduleIdle]);

  // Fetch trailer keys from TMDB and sniff a native stream URL
  useEffect(() => {
    clearTimers();
    setTrailerPhase('idle');
    setTrailerStreamUrl(null);
    setHasTrailer(false);
    setSniffing(false);
    setVideoReady(false);

    if (!tmdbId || tmdbId <= 0) return;

    let isSubscribed = true;
    const ac = new AbortController();
    const kindParam = kind === 'series' ? 'tv' : 'movie';

    fetch(u(`/api/tmdb/videos/${kindParam}/${tmdbId}`), { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(async (d) => {
        if (!isSubscribed) return;
        const candidates: string[] = Array.isArray(d?.results)
          ? d.results.map((item: any) => item?.key).filter((k: unknown): k is string => typeof k === 'string' && k.length > 0).slice(0, 2)
          : [];

        if (candidates.length === 0) return;

        setHasTrailer(true);
        setSniffing(true);

        for (const key of candidates) {
          if (!isSubscribed) return;
          try {
            const snifferRes = await fetch(u(`/api/trailer/stream/${key}`), { signal: ac.signal });
            if (!isSubscribed) return;
            if (snifferRes.ok) {
              const snifferData = await snifferRes.json();
              if (snifferData?.ok && snifferData?.streamUrl) {
                setTrailerStreamUrl(snifferData.streamUrl);
                setSniffing(false);
                return;
              }
            }
          } catch (err: any) {
            if (err?.name === 'AbortError') return;
          }
        }

        if (isSubscribed) {
          setSniffing(false);
          setHasTrailer(false);
        }
      })
      .catch(() => {
        if (isSubscribed) setSniffing(false);
      });

    return () => {
      isSubscribed = false;
      ac.abort();
      clearTimers();
    };
  }, [kind, tmdbId, clearTimers]);

  // Attach Hls.js or native MP4/HLS source to <video>
  useEffect(() => {
    const v = videoRef.current;
    setVideoReady(false);
    if (!v || !trailerStreamUrl) return;

    const resolvedUrl = u(trailerStreamUrl);
    const isHls = trailerStreamUrl.includes('.m3u8');

    if (isHls && Hls.isSupported()) {
      let recoveredMedia = false;
      let recoveredNetwork = false;
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 30,
        maxBufferHole: 0.8,
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !recoveredNetwork) {
          recoveredNetwork = true;
          hls.startLoad();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
          recoveredMedia = true;
          hls.recoverMediaError();
          return;
        }
        console.warn('[Trailer] Fatal HLS error:', data.type, data.details);
      });

      hls.loadSource(resolvedUrl);
      hls.attachMedia(v);
      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    v.src = resolvedUrl;
    return () => {
      v.pause();
      v.removeAttribute('src');
      v.load();
    };
  }, [trailerStreamUrl]);

  // Drive playback state seamlessly as phase changes
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !trailerStreamUrl) return;

    if (trailerPhase === 'idle') {
      v.pause();
      v.muted = true;
    } else if (trailerPhase === 'backdrop') {
      v.muted = true;
      v.play().catch(() => {});
    } else if (trailerPhase === 'immersive') {
      v.muted = false;
      v.volume = 1;
      v.play().catch(() => {
        // Fallback if browser autoplay policy blocks unmuted playback without user click
        v.muted = true;
        v.play().catch(() => {});
      });
    }
  }, [trailerPhase, trailerStreamUrl]);

  // Global user activity listeners for AFK backdrop / immersive exit
  useEffect(() => {
    if (!trailerStreamUrl) return;

    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'] as const;
    const listener = (e: Event) => handleUserActivity(e);

    events.forEach((e) => window.addEventListener(e, listener, { passive: true }));
    scheduleIdle();

    return () => {
      events.forEach((e) => window.removeEventListener(e, listener));
      clearTimers();
    };
  }, [trailerStreamUrl, handleUserActivity, scheduleIdle, clearTimers]);

  const playTrailerNow = useCallback(() => {
    if (!trailerStreamUrlRef.current) return;
    clearTimers();
    lastPhaseChangeRef.current = Date.now();
    setTrailerPhase('immersive');
  }, [clearTimers]);

  const onVideoReady = useCallback(() => {
    setVideoReady(true);
  }, []);

  const onVideoError = useCallback(() => {
    setVideoReady(false);
  }, []);

  return {
    videoRef,
    trailerStreamUrl,
    hasTrailer,
    sniffing,
    videoReady,
    trailerPhase,
    isImmersive: trailerPhase === 'immersive',
    showBackdropVideo: trailerPhase === 'backdrop',
    playTrailerNow,
    exitTrailer,
    onVideoReady,
    onVideoError,
  };
}
