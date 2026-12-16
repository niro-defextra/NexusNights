import Hls from 'hls.js';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, u, type DesktopEnhancerSettings } from '../api';
import type { EpisodeDetail, PlaybackErrorCode, PlaybackConfigPublic, PlaybackSourcePublic, AniSkipTimingsPublic } from '../api-types';
import { ArrowLeft, AudioTracks, ChevronDown, Close, ExitFullscreen, Fullscreen, Lock, Next, Pause, Pip, Play, Skip, Sliders, Sparkles, Spinner, Subtitles, Tv, Volume } from '../components/Icons';
import { clamp, fmtTime } from '../format';
import { useI18n } from '../i18n';
import { ControlButton, Menu } from './Menu';
import { EnhancerMenu } from './EnhancerMenu';
import { SeekBar, type SeekMarker } from './SeekBar';
import { SubtitleOverlay } from './Subtitles';
import { SubtitleDrawer } from './SubtitleDrawer';
import {
  loadProviderSyncBias,
  loadSubtitleStyle,
  parseVtt,
  saveProviderSyncBias,
  saveSubtitleStyle,
  type Cue,
  type SubtitleStyle,
} from './vtt';
import { useToast, ToastContainer } from '../components/Toast';
import { screenManager } from '../native/screen';
import { DEFAULT_DESKTOP_ENHANCER, desktopBridge, type MpvStatePayload } from '../native/desktopBridge';
import { getApiBaseUrl, isDesktop, isNative, isWindowsDesktop } from '../native/platform';
import { go } from '../router';
import { apiFetch } from '../auth/token';
import { registerBackHandler } from '../native/back-button';
import {
  extractSortedLevels,
  formatBitrateHint,
  hasExplicitNonEnglishOnlyAudio,
  pickPreferredAudioTrack,
  qualityHeight,
  type HlsQualityLevel,
} from './hlsHelpers';

/**
 * Feed real playback outcomes back into provider health. Resolution success
 * alone cannot catch a provider that resolves a URL but hands libmpv a broken
 * payload, which is exactly how the Aether source fails.
 */
function reportSourceOutcome(
  source: Pick<PlaybackSourcePublic, 'providerId' | 'provider' | 'url'> | null | undefined,
  ok: boolean,
  failureType = 'unsupported_format',
  details?: string,
): void {
  const provider = source?.providerId;
  if (!provider) return;
  const sourceUrl = (source.url || provider).slice(0, 200);
  if (ok) {
    void api.reportPlaybackSuccess({ provider, sourceUrl }).catch(() => {});
  } else {
    void api.reportPlaybackFailure({
      provider,
      sourceUrl,
      failureType,
      errorDetails: details?.slice(0, 500),
    }).catch(() => {});
  }
}

/** Imperative API — Stage 3 drives the player from the server through this (no echo loops:
 *  handle calls never fire the onUser* callbacks, only real user input does). */
export interface PlayerHandle {
  play(): Promise<void>;
  pause(): void;
  seek(t: number): void;
  getTime(): number;
  getDuration(): number;
  isPlaying(): boolean;
  setRate(r: number): void;
  getRate(): number;
  setAudioTrack(index: number): void;
  setSubtitle(id: string | null): void;
}

interface Props {
  media: EpisodeDetail;
  streamingConfig?: PlaybackConfigPublic | null;
  streamingLoading?: boolean;
  streamingError?: string | null;
  skipTimings?: AniSkipTimingsPublic | null;
  title: string;
  subtitle?: string;
  startAt?: number;
  autoPlay?: boolean;
  /** true → user input only fires onUser* callbacks; the parent applies state via the handle. */
  controlled?: boolean;
  canControl?: boolean;
  onDisabledControlClick?: () => void;
  /** theatreMode embeds inside a layout container; hideInlineHeader avoids duplicating an outer header when not fullscreen. */
  theatreMode?: boolean;
  hideInlineHeader?: boolean;
  embedded?: boolean;
  hasNext: boolean;
  onBack: () => void;
  onNext: () => void;
  onEnded?: () => void;
  onProgress?: (t: number, d: number) => void;
  onUserPlay?: (t: number) => void;
  onUserPause?: (t: number) => void;
  onUserSeek?: (t: number) => void;
  onSubtitleChange?: (subId: string | null) => void;
  onAudioChange?: (trackIdx: number) => void;
  onSpeedChange?: (rate: number) => void;
  /** Room mode: what the room *says* is happening (so a click during a "hold" sends the right intent). */
  intentPlaying?: boolean;
  /** Called once the media is loaded and can start. */
  onReady?: () => void;
  /** Loading (first start) or stalling (network) — the room waits for everybody. */
  onBuffering?: (kind: 'load' | 'stall', value: boolean) => void;
  /** "Waiting for Alice…" pill shown while the room is on hold. */
  holdLabel?: string | null;
  hideSpeed?: boolean;
  /** Rendered inside the player root so it also shows in fullscreen (chat, reactions, toasts). */
  overlay?: ReactNode;
  /** Extra buttons in the control bar (chat, reactions, people). */
  extraControls?: ReactNode;
}

const cleanProviderLabel = (name: string) =>
  name.replace(/\s*\((?:Direct HLS|Native Sniffer)\)\s*/gi, '').trim();

const num = (k: string, d: number) => { try { const v = Number(localStorage.getItem(k)); return Number.isFinite(v) && localStorage.getItem(k) !== null ? v : d; } catch { return d; } };
const str = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const sleep = (ms: number, s: AbortSignal) => new Promise<void>((res) => { const t = setTimeout(res, ms); s.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });

/** Keep a provider switch near the viewer's position, but never open a fresh stream at/past EOF. */
const resumeAt = (at: number, duration: number) => {
  if (!Number.isFinite(at) || at <= 0.5) return 0;
  if (duration > 10 && at >= duration - 3) return 0;
  return duration > 10 ? Math.min(at, duration - 1) : at;
};

export const Player = forwardRef<PlayerHandle, Props>(function Player(props, ref) {
  const { media, title, subtitle, startAt = 0, autoPlay = true, controlled = false, canControl = true, onDisabledControlClick, theatreMode = false, hideInlineHeader = false, embedded = false, hasNext, onBack, onNext, onEnded, onProgress, onUserPlay, onUserPause, onUserSeek, onSubtitleChange, onAudioChange, intentPlaying, onReady, onBuffering, holdLabel, overlay, extraControls } = props;
  const { streamingConfig, streamingLoading, streamingError, skipTimings } = props;
  const { t, lang } = useI18n();

  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const live = useRef(false); // HLS playlist still growing (transcode in progress)
  const startRef = useRef(startAt);
  const cb = useRef({ onProgress, onEnded, onNext, onReady, onBuffering });
  cb.current = { onProgress, onEnded, onNext, onReady, onBuffering };

  // ── streaming failover state ──────────────────────────────────────────────
  // null = no explicit choice yet, so the connection-aware default below applies.
  const [sourceSelection, setSourceSelection] = useState<number | null>(null);
  const [failoverMessage, setFailoverMessage] = useState<string | null>(null);
  const attemptedSources = useRef(new Set<string>());
  const manualSourceRef = useRef(false);
  const nonEnglishFallbackIdxRef = useRef<number | null>(null);
  const lastWorkingSourceIdxRef = useRef<number | null>(null);
  const switchAbortRef = useRef<AbortController | null>(null);
  const preResolvedSourceRef = useRef<Map<string, { url: string; subtitles?: Array<{ id: string; lang: string; label: string; url: string }>; expiresAt: number }>>(new Map());

  const sourceKeyOf = (s: PlaybackSourcePublic) =>
    s.id || (s.embedUrl ? `${s.url}|${s.embedUrl}` : `${s.url}|${s.provider}`);

  const allSources = useMemo(() => {
    if (!streamingConfig) return [];
    return [streamingConfig.source, ...streamingConfig.alternatives].filter(Boolean) as PlaybackSourcePublic[];
  }, [streamingConfig]);

  // Start on the lowest-bitrate source only when the browser reports a genuinely
  // slow link. Otherwise start on the primary source (usually 1080p) and let the
  // stall watchdog drop to 720p at the same timestamp if it cannot keep up.
  const preferredSourceIndex = useMemo(() => {
    if (!allSources.length || typeof navigator === 'undefined') return 0;
    const conn = (navigator as any).connection;
    const downlink = typeof conn?.downlink === 'number' ? conn.downlink : undefined;
    const saveData = conn?.saveData === true;
    const effectiveType = typeof conn?.effectiveType === 'string' ? conn.effectiveType : '';
    const slow =
      saveData ||
      effectiveType === 'slow-2g' ||
      effectiveType === '2g' ||
      effectiveType === '3g' ||
      (downlink !== undefined && downlink > 0 && downlink < 8);
    if (!slow) return 0;

    let bestIdx = 0;
    let bestHeight = Number.POSITIVE_INFINITY;
    allSources.forEach((s, idx) => {
      const h = qualityHeight(s.quality);
      if (h <= 0) return;
      // Lowest resolution wins; on a tie a direct provider beats an embed/sniffer.
      const better =
        h < bestHeight ||
        (h === bestHeight && !s.isEmbed && allSources[bestIdx]?.isEmbed === true);
      if (better) {
        bestHeight = h;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }, [allSources]);

  const currentSourceIndex = sourceSelection ?? preferredSourceIndex;
  const currentSource = allSources[currentSourceIndex] || streamingConfig?.source || null;

  const langRef = useRef(lang);
  langRef.current = lang;

  useEffect(() => {
    setSourceSelection(null);
    attemptedSources.current.clear();
    manualSourceRef.current = false;
    nonEnglishFallbackIdxRef.current = null;
    lastWorkingSourceIdxRef.current = null;
    switchAbortRef.current?.abort();
    switchAbortRef.current = null;
    preResolvedSourceRef.current.clear();
    setPendingSwitch(null);
    // A new title/episode starts from its own saved position, not the previous failover time.
    startRef.current = startAt;
    userPickedSubRef.current = false;
    subSyncMapRef.current.clear();
    blobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    blobUrlsRef.current = [];
    cueCache.current.clear();
    rawVttCache.current.clear();
    activeStreamUrlRef.current = null;
    activeSubUrlRef.current = null;
    setSubId(null);
    setCues(null);
    setExternalSubtitles([]);
    setSniffedSubtitles([]);
    setSubDrawerOpen(false);
    let savedOffset = 0;
    let savedDrift = 1;
    try {
      const raw = str(`umbra:subsync:${media.id}`);
      if (raw) {
        const parsed = JSON.parse(raw) as { offset?: number; drift?: number };
        if (typeof parsed.offset === 'number' && Number.isFinite(parsed.offset)) savedOffset = parsed.offset;
        if (typeof parsed.drift === 'number' && Number.isFinite(parsed.drift) && parsed.drift > 0.5) savedDrift = parsed.drift;
      }
    } catch {}
    setSubOffset(savedOffset);
    setSubDrift(savedDrift);
  }, [media.id]);

  const [phase, setPhase] = useState<'preparing' | 'loading' | 'ready' | 'error'>('loading');
  const [errorCode, setErrorCode] = useState<PlaybackErrorCode>('playback_failed');
  const [prep, setPrep] = useState(0);
  const [retry, setRetry] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [time, setTime] = useState(startAt);
  const [duration, setDuration] = useState(media.runtimeSec ?? 0);
  const [bufEnd, setBufEnd] = useState(0);
  const [volume, setVolume] = useState(() => clamp(num('umbra:vol', 1), 0, 1));
  const [muted, setMuted] = useState(false);
  const [uiVisible, setUiVisible] = useState(true);
  const uiVisibleRef = useRef(true);
  uiVisibleRef.current = uiVisible;
  const lastPokeAtRef = useRef(0);
  const [menu, setMenu] = useState<null | 'subs' | 'audio' | 'quality' | 'source' | 'enhancer'>(null);
  const [pendingSwitch, setPendingSwitch] = useState<
    | null
    | { idx: number; provider: string; quality?: string | null; status: 'sniffing' }
    | {
        idx: number;
        provider: string;
        quality?: string | null;
        status: 'ready';
        secondsLeft: number;
        resolvedUrl?: string;
        resolvedSubtitles?: Array<{ id: string; lang: string; label: string; url: string }>;
      }
  >(null);
  const [subDrawerOpen, setSubDrawerOpen] = useState(false);
  const [subDrawerTab, setSubDrawerTab] = useState<'tracks' | 'sync' | 'style'>('tracks');
  const [subStyle, setSubStyle] = useState<SubtitleStyle>(() => loadSubtitleStyle());
  const [logoFailed, setLogoFailed] = useState(false);
  const [enhancerConfig, setEnhancerConfig] = useState<DesktopEnhancerSettings>(() =>
    isWindowsDesktop() ? desktopBridge.getEnhancerSettings() : { ...DEFAULT_DESKTOP_ENHANCER, enabled: false },
  );
  const [mpvActive, setMpvActive] = useState(false);
  const mpvActiveRef = useRef(false);
  mpvActiveRef.current = mpvActive;
  const mpvTimeRef = useRef(startAt);
  const mpvDurationRef = useRef(media.runtimeSec ?? 0);
  const mpvPausedRef = useRef(true);
  const mpvRateRef = useRef(1);
  const mpvFailoverRef = useRef<(() => void) | null>(null);
  const mpvTracksSigRef = useRef('');
  const mpvAutoAudioDoneRef = useRef(false);
  const mpvAutoCapDoneRef = useRef(false);
  const mpvLastProgressRef = useRef<{ time: number; at: number }>({ time: 0, at: 0 });
  const providerHlsIdRef = useRef<string | null>(null);
  const providerSeekableRef = useRef(false);
  const providerOffsetRef = useRef(0);
  const providerSeekFnRef = useRef<((sec: number) => void) | null>(null);
  const [seekNotice, setSeekNotice] = useState<string | null>(null);
  const seekNoticeTimerRef = useRef<number | undefined>(undefined);
  const volRef = useRef(volume);
  volRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const [fs, setFs] = useState(false);
  const [subId, setSubId] = useState<string | null>(null);
  const subIdRef = useRef<string | null>(null);
  subIdRef.current = subId;
  const userPickedSubRef = useRef(false);
  const subSyncMapRef = useRef(new Map<string, { offset: number; drift: number }>());
  const [subOffset, setSubOffset] = useState(0);
  const [subDrift, setSubDrift] = useState(1);
  const [cues, setCues] = useState<Cue[] | null>(null);
  const [audioIdx, setAudioIdx] = useState(0);
  const [availableAudioTracks, setAvailableAudioTracks] = useState<Array<{ id: number; label: string; lang?: string; channels?: number }>>([]);
  const [availableLevels, setAvailableLevels] = useState<HlsQualityLevel[]>([]);
  const [currentLevelIdx, setCurrentLevelIdx] = useState<number>(-1); // -1 = Auto
  const currentLevelIdxRef = useRef<number>(-1);
  currentLevelIdxRef.current = currentLevelIdx;
  const userPickedAudioRef = useRef(false);
  const [activeHlsHeight, setActiveHlsHeight] = useState<number | null>(null);
  const [preferredCapHeight, setPreferredCapHeight] = useState<number | null>(() => {
    const saved = str('umbra:qualityCap');
    if (!saved || saved === 'auto') return null;
    const n = Number(saved);
    return Number.isFinite(n) && n > 0 ? n : null;
  });
  const preferredCapRef = useRef<number | null>(preferredCapHeight);
  preferredCapRef.current = preferredCapHeight;

  const syncHlsLevels = useCallback((hls: Hls) => {
    if (!hls.levels || hls.levels.length === 0) return;
    const lvls = extractSortedLevels(hls.levels);
    setAvailableLevels(lvls);
    const cap = preferredCapRef.current;
    if (cap && lvls.length > 1) {
      const match = lvls.find((l) => (l.height ?? 0) <= cap) ?? lvls[lvls.length - 1];
      hls.currentLevel = match.id;
      hls.autoLevelCapping = match.id;
      setCurrentLevelIdx(match.id);
      setActiveHlsHeight(match.height ?? null);
    } else if (lvls.length > 1 && cap === null) {
      // Auto mode: unlock capping and start on the highest quality level so playback opens crisp.
      hls.autoLevelCapping = -1;
      hls.currentLevel = -1;
      const top = lvls[0];
      if (top) {
        hls.nextLoadLevel = top.id;
        if (top.height) setActiveHlsHeight(top.height);
      }
      setCurrentLevelIdx(-1);
    } else if (lvls.length === 1 && lvls[0].height) {
      setActiveHlsHeight(lvls[0].height);
    }
  }, []);
  const [flash, setFlash] = useState<{ kind: 'play' | 'pause' | 'back' | 'fwd'; n: number } | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const countdownRef = useRef<number | null>(null);
  countdownRef.current = countdown;
  const dismissedCountdown = useRef(false);
  const [seekRipple, setSeekRipple] = useState<{ dir: 'fwd' | 'back'; seconds: number } | null>(null);
  const seekRippleTimer = useRef<number>(0);
  const activeSkipRef = useRef<SeekMarker | null>(null);
  const activeStreamUrlRef = useRef<string | null>(null);
  const activeSubUrlRef = useRef<string | null>(null);
  const rawVttCache = useRef(new Map<string, string>());
  const [externalSubtitles, setExternalSubtitles] = useState<Array<{ id: string; lang: string; label: string; url: string }>>([]);
  const [sniffedSubtitles, setSniffedSubtitles] = useState<Array<{ id: string; lang: string; label: string; url: string }>>([]);
  const { toasts, showToast, removeToast } = useToast();

  // ── Picture-in-Picture / Desktop Mini-Player State & Handlers ──────────────
  const [isPip, setIsPip] = useState(false);
  const pipSupported =
    isDesktop() ||
    (!isNative() && typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && !!document.pictureInPictureEnabled);

  const togglePip = useCallback(async () => {
    if (isDesktop()) {
      const next = await desktopBridge.toggleMiniPlayer();
      setIsPip(next);
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        setIsPip(false);
      } else if (v.requestPictureInPicture) {
        await v.requestPictureInPicture();
        setIsPip(true);
      }
    } catch (err) {
      console.warn('[Player] PiP toggle error:', err);
    }
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onEnterPip = () => setIsPip(true);
    const onLeavePip = () => setIsPip(false);
    v.addEventListener('enterpictureinpicture', onEnterPip);
    v.addEventListener('leavepictureinpicture', onLeavePip);
    return () => {
      v.removeEventListener('enterpictureinpicture', onEnterPip);
      v.removeEventListener('leavepictureinpicture', onLeavePip);
    };
  }, []);

  const hideTimer = useRef<number>();
  const clickTimer = useRef<number>();
  const pointerType = useRef('mouse');
  const cueCache = useRef(new Map<string, Cue[]>());
  const blobUrlsRef = useRef<string[]>([]);
  const flashN = useRef(0);

  useEffect(() => {
    return () => {
      blobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      blobUrlsRef.current = [];
    };
  }, []);

  // ── helpers ────────────────────────────────────────────────────────────────
  const effDuration = useCallback(() => {
    const apiD = media.runtimeSec ?? 0;
    if (mpvActiveRef.current) {
      const md = mpvDurationRef.current;
      return md > 0 ? md : apiD;
    }
    const v = videoRef.current;
    if (!v) return apiD;
    const vd = v.duration;
    if (live.current || !Number.isFinite(vd) || vd <= 0) return apiD || (Number.isFinite(vd) ? vd : 0);
    return vd;
  }, [media.runtimeSec]);

  const maxSeek = useCallback(() => {
    if (mpvActiveRef.current) return effDuration();
    const v = videoRef.current!;
    if (live.current) {
      if (providerSeekableRef.current) return effDuration();
      const base = providerOffsetRef.current;
      return v.seekable.length ? base + v.seekable.end(v.seekable.length - 1) : base + bufEnd;
    }
    return effDuration();
  }, [effDuration, bufEnd]);

  const doFlash = (kind: 'play' | 'pause' | 'back' | 'fwd') => setFlash({ kind, n: ++flashN.current });

  // Auto-dismiss center flash indicator (play/pause/skip) after 600ms
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => {
      setFlash(null);
    }, 600);
    return () => clearTimeout(timer);
  }, [flash]);

  const syncBuffered = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    let end = 0;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.3 && v.buffered.end(i) >= v.currentTime) end = v.buffered.end(i);
    const nextBuf = providerOffsetRef.current + end;
    setBufEnd((prev) => (Math.abs(prev - nextBuf) < 0.75 ? prev : nextBuf));
  }, []);

  // ── source setup (local direct/HLS or streaming) ───────────────────────────
  useEffect(() => {
    const v = videoRef.current!;
    const ac = new AbortController();
    let hls: Hls | null = null;
    let watchdog: number | undefined;
    let autoCappedTimer: any = null;
    let dead = false;
    let failInvoked = false;
    let usingMpvHere = false;
    live.current = false;
    setPhase('loading');
    setErrorCode('playback_failed');
    setPrep(0);
    setDuration(media.runtimeSec ?? 0);
    setFailoverMessage(null);
    setAvailableLevels([]);
    setAvailableAudioTracks([]);
    setCurrentLevelIdx(-1);
    setActiveHlsHeight(null);
    userPickedAudioRef.current = false;
    mpvFailoverRef.current = null;
    mpvTracksSigRef.current = '';
    mpvAutoAudioDoneRef.current = false;
    mpvAutoCapDoneRef.current = false;
    mpvLastProgressRef.current = { time: startRef.current, at: performance.now() };
    providerHlsIdRef.current = null;
    providerSeekableRef.current = false;
    providerOffsetRef.current = 0;
    providerSeekFnRef.current = null;
    setSeekNotice(null);

    const fail = (code: PlaybackErrorCode = 'playback_failed', canFailover = false, failureDetails?: string) => {
      if (dead || failInvoked) return;
      failInvoked = true;
      
      // Try automatic failover for streaming sources
      if (canFailover && streamingConfig) {
        const failedSource = allSources[currentSourceIndex] || streamingConfig.source;
        reportSourceOutcome(
          failedSource,
          false,
          'provider_unavailable',
          failureDetails ?? `Playback failed (${code})`,
        );
        // A provider switch must resume where the viewer actually was, not at the
        // original resume point from the page load. The failed source may have
        // already torn down libmpv, so fall back to the last known position
        // instead of the hidden <video> element's 0.
        const curAt = mpvActiveRef.current
          ? mpvTimeRef.current
          : Math.max(v.currentTime || 0, startRef.current || 0, mpvTimeRef.current || 0);
        startRef.current = resumeAt(curAt, effDuration());

        const tried = attemptedSources.current;
        const curSource = allSources[currentSourceIndex];
        const currentProvider = curSource?.provider;
        const currentHeight = qualityHeight(curSource?.quality);

        // A source the viewer explicitly picked failed. Restore the last stream
        // that actually worked at the same timestamp before trying unrelated
        // providers (which may be lower quality or start at the wrong position).
        if (
          manualSourceRef.current &&
          lastWorkingSourceIdxRef.current !== null &&
          lastWorkingSourceIdxRef.current !== currentSourceIndex
        ) {
          const restoreIdx = lastWorkingSourceIdxRef.current;
          const restoreSource = allSources[restoreIdx];
          lastWorkingSourceIdxRef.current = null;
          manualSourceRef.current = false;
          if (restoreSource) {
            tried.delete(sourceKeyOf(restoreSource));
            setFailoverMessage(
              lang === 'ar'
                ? `المصدر الجديد غير متاح — جاري العودة إلى ${restoreSource.provider}...`
                : `New source unavailable — restoring ${restoreSource.provider}...`,
            );
            setSourceSelection(restoreIdx);
            setRetry(prev => prev + 1);
            return;
          }
        }

        // Smooth beats sharp: try a lower-resolution source first (720p before
        // another 1080p), then an untried different provider, then anything left.
        let nextSource: PlaybackSourcePublic | undefined = allSources
          .filter((alt) => {
            const h = qualityHeight(alt.quality);
            return !tried.has(sourceKeyOf(alt)) && h > 0 && currentHeight > 0 && h < currentHeight;
          })
          .sort((a, b) => qualityHeight(a.quality) - qualityHeight(b.quality))[0];

        if (!nextSource) {
          nextSource = allSources.find(alt => !tried.has(sourceKeyOf(alt)) && alt.provider !== currentProvider);
        }
        if (!nextSource) {
          nextSource = allSources.find(alt => !tried.has(sourceKeyOf(alt)));
        }
        
        if (nextSource) {
          tried.add(sourceKeyOf(nextSource));
          const nextIdx = allSources.indexOf(nextSource);
          const nextLabel = nextSource.quality
            ? `${nextSource.provider} · ${nextSource.quality}`
            : nextSource.provider;
          setFailoverMessage(lang === 'ar'
            ? `جاري التحويل إلى ${nextLabel}...`
            : `Switching to ${nextLabel}...`);
          setSourceSelection(nextIdx >= 0 ? nextIdx : currentSourceIndex + 1);
          setRetry(prev => prev + 1);
          return;
        }

        // If all providers lacked English audio, fall back to the first working non-English stream
        if (nonEnglishFallbackIdxRef.current !== null && nonEnglishFallbackIdxRef.current !== currentSourceIndex) {
          const fallbackIdx = nonEnglishFallbackIdxRef.current;
          nonEnglishFallbackIdxRef.current = null;
          manualSourceRef.current = true;
          setSourceSelection(fallbackIdx);
          setRetry(prev => prev + 1);
          return;
        }

        // If user switched to an alternative provider that failed (and no other source worked),
        // restore the last working stream at the exact playback timestamp instead of failing out.
        if (lastWorkingSourceIdxRef.current !== null && lastWorkingSourceIdxRef.current !== currentSourceIndex) {
          const restoreIdx = lastWorkingSourceIdxRef.current;
          const restoreSource = allSources[restoreIdx];
          lastWorkingSourceIdxRef.current = null;
          if (restoreSource) {
            tried.delete(sourceKeyOf(restoreSource));
            manualSourceRef.current = true;
            setFailoverMessage(
              lang === 'ar'
                ? `المصدر البديل غير متاح — جاري العودة إلى ${restoreSource.provider}...`
                : `Alternative provider unavailable — restoring ${restoreSource.provider}...`,
            );
            setSourceSelection(restoreIdx);
            setRetry(prev => prev + 1);
            return;
          }
        }
      }
      
      setErrorCode(code);
      setPhase('error');
      cb.current.onBuffering?.('load', false);
      cb.current.onBuffering?.('stall', false);
    };

    const begin = () => {
      if (dead) return;
      lastWorkingSourceIdxRef.current = currentSourceIndex;
      setPhase('ready');
      setFailoverMessage(null);
      cb.current.onReady?.();
      if (autoPlay) {
        v.play().catch(() => {
          // If unmuted autoplay is rejected by browser policy (common in iframes), fallback to muted autoplay
          v.muted = true;
          setMuted(true);
          v.play().catch(() => { /* user interaction required */ });
        });
      }
    };

    (async () => {
      const canUseMpv = isDesktop() && !theatreMode && !embedded;
      const tryMpv = async (rawUrl: string, canFailover: boolean, feedbackSource?: PlaybackSourcePublic | null): Promise<boolean> => {
        if (!canUseMpv) return false;
        const available = await desktopBridge.mpvIsAvailable();
        if (!available || dead) return false;

        const apiBase = getApiBaseUrl();
        const absUrl = rawUrl.startsWith('/')
          ? `${apiBase || window.location.origin}${rawUrl}`
          : rawUrl;
        mpvFailoverRef.current = () => fail('playback_failed', canFailover);
        mpvTimeRef.current = startRef.current;
        mpvPausedRef.current = !autoPlay;
        mpvDurationRef.current = media.runtimeSec ?? 0;
        mpvLastProgressRef.current = { time: startRef.current, at: performance.now() };

        // Listen for the native load result before sending the load command, so a
        // fast local stream cannot fire FILE_LOADED before the webview is ready.
        let timer: number | undefined;
        let mpvLoadOutcome: 'loaded' | 'error' | 'timeout' = 'timeout';
        const loadedPromise = new Promise<'loaded' | 'error' | 'timeout'>((resolve) => {
          let settled = false;
          const finish = (value: 'loaded' | 'error' | 'timeout') => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) window.clearTimeout(timer);
            offLoaded();
            offError();
            ac.signal.removeEventListener('abort', onAbort);
            resolve(value);
          };
          const offLoaded = desktopBridge.onMpvEvent<boolean>('mpv://loaded', () => finish('loaded'));
          const offError = desktopBridge.onMpvEvent<string>('mpv://error', () => finish('error'));
          const onAbort = () => finish('timeout');
          ac.signal.addEventListener('abort', onAbort, { once: true });
          const loadTimeoutMs = rawUrl.includes('/api/provider-stream-proxy/direct/') ? 30_000 : 15_000;
          timer = window.setTimeout(() => finish('timeout'), loadTimeoutMs);
        });

        const ok = await desktopBridge.mpvLoad({
          url: absUrl,
          startAt: startRef.current,
          volume: volRef.current,
          muted: mutedRef.current,
          rate: mpvRateRef.current,
          ...(isWindowsDesktop() ? { enhancer: desktopBridge.getEnhancerSettings() } : {}),
        });
        if (!ok || dead) {
          mpvFailoverRef.current = null;
          if (ok) void desktopBridge.mpvStop();
          return false;
        }

        mpvLoadOutcome = await loadedPromise;
        if (mpvLoadOutcome !== 'loaded' || dead) {
          mpvFailoverRef.current = null;
          void desktopBridge.mpvStop();
          if (!dead && mpvLoadOutcome === 'error' && canFailover) {
            console.warn('[Player] libmpv failed to open source; failing over to next provider.');
            fail('playback_failed', true, 'libmpv could not open the stream');
            return true;
          }
          if (!dead) {
            console.warn('[Player] libmpv did not report a loaded file in time; falling back to browser playback.');
          }
          return false;
        }

        usingMpvHere = true;
        mpvActiveRef.current = true;
        reportSourceOutcome(feedbackSource, true);
        mpvLastProgressRef.current = { time: startRef.current, at: performance.now() };
        setMpvActive(true);
        lastWorkingSourceIdxRef.current = currentSourceIndex;
        setPhase('ready');
        setFailoverMessage(null);
        cb.current.onReady?.();
        if (!autoPlay) void desktopBridge.mpvSetPaused(true);
        return true;
      };

      // LOCAL PLAYBACK: direct file
      if (media.playback?.mode === 'direct') {
        const directUrl = u(`/api/stream/${media.id}`);
        activeStreamUrlRef.current = directUrl;
        if (await tryMpv(directUrl, false)) return;
        if (isDesktop()) v.crossOrigin = 'anonymous';
        v.src = directUrl;
        v.addEventListener('loadedmetadata', () => {
          if (startRef.current > 0) v.currentTime = startRef.current;
          begin();
        }, { once: true });
        return;
      }

      // LOCAL PLAYBACK: HLS transcode
      if (media.playback) {
        setPhase('preparing');
        for (;;) {
          const s = await api.hlsStatus(media.id, ac.signal);
          if (dead) return;
          setPrep(s.progress);
          if (s.state === 'error') return fail(s.error ?? 'ffmpeg_failed');
          if (s.canStart) break;
          await sleep(900, ac.signal);
          if (dead) return;
        }
        setPhase('loading');
        const isDc = typeof window !== 'undefined' && window.location.hostname.endsWith('.discordsays.com');
        const url = (u(`/api/hls/${media.id}/master.m3u8`) || `/api/hls/${media.id}/master.m3u8`) + (isDc ? '?discord=1' : '');
        activeStreamUrlRef.current = url;

        if (await tryMpv(url, false)) return;

        if (Hls.isSupported()) {
          hls = new Hls({
            startPosition: startRef.current,
            maxBufferLength: 40,
            backBufferLength: 90,
            enableWorker: true,
            xhrSetup: (xhr) => { xhr.withCredentials = false; },
          });
          hlsRef.current = hls;
          let net = 0, mediaErr = 0;
          const syncLocalHlsTracks = () => {
            if (!hls) return;
            if (hls.audioTracks && hls.audioTracks.length > 0) {
              const tracks = hls.audioTracks.map((t: any, idx: number) => ({
                id: idx,
                label: t.name || t.lang || `Track ${idx + 1}`,
                lang: t.lang,
                channels: t.channels,
                default: !!t.default,
              }));
              setAvailableAudioTracks(tracks);
              if (!userPickedAudioRef.current) {
                const pick = pickPreferredAudioTrack(tracks, str('umbra:audiolang'), false);
                if (hls.audioTracks.length > 1) hls.audioTrack = pick;
                setAudioIdx(pick);
              }
            }
            syncHlsLevels(hls);
          };

          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            syncLocalHlsTracks();
            begin();
          });
          hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
            const lvl = hls?.levels?.[data.level];
            if (lvl?.height) setActiveHlsHeight(lvl.height);
          });
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
            syncLocalHlsTracks();
          });
          hls.on(Hls.Events.LEVEL_LOADED, (_e, d) => {
            live.current = !!d.details.live;
            setDuration(effDuration());
          });
          hls.on(Hls.Events.ERROR, (_e, d) => {
            if (!d.fatal) return;
            if (d.type === Hls.ErrorTypes.NETWORK_ERROR && net++ < 4) hls?.startLoad();
            else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaErr++ < 3) hls?.recoverMediaError();
            else fail('playback_failed', false); // Local playback doesn't have alternatives
          });
          hls.loadSource(url);
          hls.attachMedia(v);
        } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
          v.src = url;
          v.addEventListener('loadedmetadata', () => { if (startRef.current > 0) v.currentTime = startRef.current; begin(); }, { once: true });
        } else return fail();
        return;
      }

      // STREAMING PLAYBACK: wait for streaming config
      if (streamingLoading) {
        setPhase('preparing');
        setPrep(0.3);
        return; // Wait for next effect when streamingConfig arrives
      }

      if (streamingError) {
        return fail('media_not_ready');
      }

      if (!streamingConfig || !streamingConfig.source) {
        return fail(media.playbackError ?? 'media_not_ready');
      }

      // Get current streaming source
      const allSources = [streamingConfig.source, ...streamingConfig.alternatives];
      const source = allSources[currentSourceIndex] || streamingConfig.source;
      if (!source) return fail('media_not_ready');

      // Mark this source as attempted using its distinct identity
      attemptedSources.current.add(sourceKeyOf(source));

      setPhase('loading');
      let url = u(source.url) || source.url;
      if (typeof window !== 'undefined' && window.location.hostname.endsWith('.discordsays.com')) {
        url += (url.includes('?') ? '&' : '?') + 'discord=1';
      }

      // On-demand native sniffer resolution (or reuse pre-resolved background switch)
      const preResolved = preResolvedSourceRef.current.get(sourceKeyOf(source));
      if (preResolved && preResolved.expiresAt > Date.now()) {
        preResolvedSourceRef.current.delete(sourceKeyOf(source));
        url = u(preResolved.url) || preResolved.url;
        if (preResolved.subtitles && preResolved.subtitles.length > 0) {
          setSniffedSubtitles(preResolved.subtitles);
        }
        if (typeof window !== 'undefined' && window.location.hostname.endsWith('.discordsays.com')) {
          url += (url.includes('?') ? '&' : '?') + 'discord=1';
        }
      } else if (url.includes('/api/streaming/resolve-native')) {
        setPhase('preparing');
        setPrep(0.4);
        setFailoverMessage(lang === 'ar' ? `جاري الاتصال بسيرفر ${source.provider}...` : `Connecting to ${source.provider}...`);
        try {
          const res = await fetch(u('/api/streaming/resolve-native') || '/api/streaming/resolve-native', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              tmdbId: media.tmdbId,
              kind: media.kind,
              season: media.season,
              episode: media.episode,
              provider: source.provider,
              targetUrl: source.embedUrl || undefined,
            }),
            signal: ac.signal,
          });
          if (dead) return;
          const data = await res.json();
          if (!data.ok || !data.streamUrl) {
            throw new Error(data.message || 'Sniffer resolution failed');
          }
          url = u(data.streamUrl) || data.streamUrl;
          if (Array.isArray(data.subtitles) && data.subtitles.length > 0) {
            setSniffedSubtitles(data.subtitles.map((s: any, idx: number) => ({
              id: `sniffed-${idx}-${s.language || 'en'}`,
              lang: s.language || 'en',
              label: s.label || s.language || 'Subtitles',
              url: s.url,
            })));
          }
          if (typeof window !== 'undefined' && window.location.hostname.endsWith('.discordsays.com')) {
            url += (url.includes('?') ? '&' : '?') + 'discord=1';
          }
          setPhase('loading');
          setFailoverMessage(null);
        } catch (err: any) {
          if (dead) return;
          console.warn('[Player] On-demand sniffer failed, failing over:', err.message);
          return fail('playback_failed', true);
        }
      }

      // STREAMING: libmpv native playback (Desktop)
      activeStreamUrlRef.current = url;
      if ((source.type === 'hls' || url.includes('.m3u8') || source.type === 'mp4') && await tryMpv(url, true, source)) {
        return;
      }

      // Web browsers cannot decode EAC3/AC3 audio or seek 200-only MKV streams directly; upgrade
      // proxied provider direct streams to the on-demand server FFmpeg HLS remuxer when supported.
      if (!isDesktop() && source.type === 'mp4' && url.includes('/api/provider-stream-proxy/direct/') && Hls.isSupported()) {
        url = url.replace('/api/provider-stream-proxy/direct/', '/api/provider-stream-proxy/hls/');
        const qIdx = url.indexOf('?');
        const querySuffix = qIdx >= 0 ? url.slice(qIdx) : '';
        const basePath = qIdx >= 0 ? url.slice(0, qIdx) : url;
        url = `${basePath}/master.m3u8${querySuffix}`;
        const idMatch = url.match(/\/api\/provider-stream-proxy\/hls\/([^/?#]+)\//);
        if (idMatch?.[1]) {
          providerHlsIdRef.current = idMatch[1];
          try {
            const infoUrl = u(`/api/provider-stream-proxy/hls/${idMatch[1]}/info`) || `/api/provider-stream-proxy/hls/${idMatch[1]}/info`;
            const infoRes = await fetch(infoUrl, { signal: AbortSignal.any([ac.signal, AbortSignal.timeout(1500)]) });
            const info = infoRes.ok ? await infoRes.json() : null;
            if (dead) return;
            if (info?.ok) {
              providerSeekableRef.current = Boolean(info.supportsRange);
              if (providerSeekableRef.current && startRef.current > 5) {
                const startSec = Math.floor(startRef.current);
                providerOffsetRef.current = startSec;
                url = `${basePath}/seek/${startSec}/master.m3u8${querySuffix}`;
              }
            }
          } catch {
            if (dead) return;
          }
        }
      }

      // STREAMING: HLS source
      if ((source.type === 'hls' || url.includes('.m3u8')) && Hls.isSupported()) {
        const isProviderHlsRemux = url.includes('/api/provider-stream-proxy/hls/');
        const conn = (navigator as any).connection;
        const downlink = typeof conn?.downlink === 'number' ? conn.downlink : undefined;
        const saveData = conn?.saveData === true;
        const effectiveType = typeof conn?.effectiveType === 'string' ? conn.effectiveType : '';
        const lowMemory = typeof (navigator as any).deviceMemory === 'number' && (navigator as any).deviceMemory < 4;
        const normalMaxBufferSize = lowMemory ? 80 * 1000 * 1000 : 140 * 1000 * 1000;
        const pauseMaxBufferSize = lowMemory ? 120 * 1000 * 1000 : 250 * 1000 * 1000;
        const pauseBufferSeconds = lowMemory ? 120 : 240;
        const isSlowLink = saveData || (downlink !== undefined && downlink > 0 && downlink < 8) || effectiveType === '2g' || effectiveType === '3g' || effectiveType === 'slow-2g';

        hls = new Hls({
          startPosition: isProviderHlsRemux ? 0 : startRef.current,
          enableWorker: true,
          lowLatencyMode: false,
          capLevelToPlayerSize: false, // Allow 1080p/4K even on compact/mobile viewports unless user caps quality
          progressive: false,         // Demux complete segments to avoid chunk-boundary transmuxer flush errors
          // Smooth VOD buffering: fast startup with resilient cushion
          maxBufferLength: 45,           // seconds ahead to buffer
          maxMaxBufferLength: 120,       // absolute max buffer
          maxBufferSize: normalMaxBufferSize,
          backBufferLength: 45,          // seconds behind to keep for instant rewind
          maxBufferHole: 0.8,            // tolerate gaps up to 0.8s without stalling
          highBufferWatchdogPeriod: 2,
          nudgeOffset: 0.15,             // jump 150ms forward when stuck in a gap
          nudgeMaxRetry: 10,             // retry up to 10 times to jump past timestamp gaps
          maxFragLookUpTolerance: 0.3,
          fragLoadingTimeOut: 30000,
          fragLoadingMaxRetry: 4,
          fragLoadingRetryDelay: 1000,
          fragLoadingMaxRetryTimeout: 24000,
          levelLoadingTimeOut: 20000,
          levelLoadingMaxRetry: 3,
          startFragPrefetch: true,
          testBandwidth: true,
          // Start high on healthy connections so Auto opens at top quality; ABR downscales on stall if needed.
          abrEwmaDefaultEstimate: isSlowLink ? 1000000 : 10000000,
          abrBandWidthFactor: 0.75,      // 25% safety margin against jitter/latency spikes
          abrBandWidthUpFactor: 0.70,    // Only upscale when connection is solidly fast
          maxStarvationDelay: 3,         // Emergency level downswitch within 3 seconds of buffer starvation
          xhrSetup: (xhr) => { xhr.withCredentials = false; },
        });
        hlsRef.current = hls;
        if (providerHlsIdRef.current) {
          const hid = providerHlsIdRef.current;
          const isDiscord = typeof window !== 'undefined' && window.location.hostname.endsWith('.discordsays.com');
          providerSeekFnRef.current = (targetSec: number) => {
            if (dead || !hlsRef.current) return;
            const s = Math.max(0, Math.floor(targetSec));
            providerOffsetRef.current = s;
            setTime(s);
            setBuffering(true);
            const rawSeekUrl = s > 0
              ? `/api/provider-stream-proxy/hls/${hid}/seek/${s}/master.m3u8${isDiscord ? '?discord=1' : ''}`
              : `/api/provider-stream-proxy/hls/${hid}/master.m3u8${isDiscord ? '?discord=1' : ''}`;
            const nextUrl = u(rawSeekUrl) || rawSeekUrl;
            hlsRef.current.loadSource(nextUrl);
            hlsRef.current.startLoad(0);
          };
        }
        console.info('[Player] HLS init', {
          provider: source.provider,
          quality: source.quality,
          startPosition: startRef.current,
          levels: hls.levels.length,
        });
        let net = 0, mediaErr = 0, fragParseFails = 0, fragLoadFails = 0, tokenReloads = 0, corruptSkipCount = 0;
        let lastFragRecoverAt = 0;
        let started = false;
        let startedAt = 0;
        let failoverTriggered = false;
        let lastProgressAt = performance.now();
        let lastProgressTime = v.currentTime;
        let lastFragLoadingAt = performance.now();
        let lastStartLoadAt = 0;
        let stallEvents: number[] = [];
        let stallLogAt = 0;
        let pauseBufferApplied = false;
        
        const syncStreamingHlsTracks = (): boolean => {
          if (!hls) return false;
          if (hls.audioTracks && hls.audioTracks.length > 0) {
            const tracks = hls.audioTracks.map((t: any, idx: number) => ({
              id: idx,
              label: t.name || t.lang || `Track ${idx + 1}`,
              lang: t.lang,
              channels: t.channels,
              default: !!t.default,
            }));

            // If this provider only exposes non-English audio and untried alternatives exist,
            // prefer checking the next provider for English audio even if this one is higher quality.
            if (
              !manualSourceRef.current &&
              !userPickedAudioRef.current &&
              hasExplicitNonEnglishOnlyAudio(tracks)
            ) {
              const hasUntriedAlt = allSources.some((alt) => !attemptedSources.current.has(sourceKeyOf(alt)));
              if (hasUntriedAlt) {
                if (nonEnglishFallbackIdxRef.current === null) {
                  nonEnglishFallbackIdxRef.current = currentSourceIndex;
                }
                console.warn(`[Player] ${source.provider} has no English audio; checking next provider`);
                setFailoverMessage(
                  lang === 'ar'
                    ? `${source.provider} لا يدعم الصوت الإنجليزي — جاري تجربة مصدر آخر...`
                    : `No English audio on ${source.provider} — checking next provider...`,
                );
                fail('playback_failed', true);
                return true;
              }
            }

            setAvailableAudioTracks(tracks);

            if (!userPickedAudioRef.current) {
              const pick = pickPreferredAudioTrack(tracks, str('umbra:audiolang'), true);
              if (hls.audioTracks.length > 1) {
                hls.audioTrack = pick;
              }
              setAudioIdx(pick);
            }
          }

          syncHlsLevels(hls);
          return false;
        };

        hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
          const lvl = hls?.levels?.[data.level];
          if (lvl?.height) setActiveHlsHeight(lvl.height);
        });

        // While paused, hls.js keeps loading only up to maxBufferLength. Raising
        // the cap here lets a pause build a real read-ahead instead of stopping
        // after the normal 60 seconds.
        const applyPauseReadAhead = (paused: boolean) => {
          if (!hls || dead) return;
          try {
            if (paused) {
              if (pauseBufferApplied) return;
              pauseBufferApplied = true;
              hls.config.maxBufferLength = pauseBufferSeconds;
              hls.config.maxMaxBufferLength = pauseBufferSeconds;
              hls.config.maxBufferSize = pauseMaxBufferSize;
              console.info('[Player] Pause read-ahead enabled', { targetSeconds: pauseBufferSeconds });
            } else if (pauseBufferApplied) {
              pauseBufferApplied = false;
              hls.config.maxBufferLength = 45;
              hls.config.maxMaxBufferLength = 120;
              hls.config.maxBufferSize = normalMaxBufferSize;
            }
          } catch { /* config change must never break playback */ }
        };
        v.addEventListener('pause', () => applyPauseReadAhead(true), { signal: ac.signal });
        v.addEventListener('play', () => {
          lastProgressAt = performance.now();
          lastProgressTime = v.currentTime;
          stallEvents = [];
          applyPauseReadAhead(false);
        }, { signal: ac.signal });

        const bufferAhead = () => {
          try {
            const b = v.buffered;
            for (let i = 0; i < b.length; i++) {
              if (b.start(i) <= v.currentTime + 0.25 && b.end(i) >= v.currentTime) {
                return Math.max(0, b.end(i) - v.currentTime);
              }
            }
          } catch { /* ignore */ }
          return 0;
        };

        let lastDownswitchAt = 0;

        // Adaptive Quality Reduction for Slow Internet Connections
        const emergencyDownswitch = (reason: string) => {
          if (!hls || dead || !started) return;
          const now = performance.now();
          if (now - lastDownswitchAt < 4000) return;
          lastDownswitchAt = now;

          const lvls = hls.levels;
          if (!lvls || lvls.length <= 1) return;

          // Only adapt down if the user is on Auto (-1)
          if (currentLevelIdxRef.current !== -1) return;

          const sorted = extractSortedLevels(lvls); // descending: sorted[0] = highest, sorted[last] = lowest
          if (sorted.length <= 1) return;
          const activeId = hls.currentLevel >= 0 ? hls.currentLevel : (hls.loadLevel >= 0 ? hls.loadLevel : sorted[0].id);
          const curSortedIdx = sorted.findIndex((l) => l.id === activeId);
          const idx = curSortedIdx >= 0 ? curSortedIdx : 0;
          if (idx < sorted.length - 1) {
            const target = sorted[idx + 1];
            console.warn(`[Player] Adaptive Quality Downscale: dropping quality from ${sorted[idx]?.label || activeId} to ${target.label || target.id} due to ${reason}`);

            hls.nextLoadLevel = target.id;
            hls.autoLevelCapping = target.id;

            // Multiple distinct stalls: drop to lowest level to keep playback smooth
            if (stallEvents.length >= 2) {
              const lowest = sorted[sorted.length - 1];
              hls.nextLoadLevel = lowest.id;
              hls.autoLevelCapping = lowest.id;
              console.warn(`[Player] Multiple stalls! Locking quality to lowest (${lowest.label || lowest.id}) for smooth playback`);
            }

            // Restore uncap after 60 seconds of healthy playback
            if (autoCappedTimer) clearTimeout(autoCappedTimer);
            autoCappedTimer = setTimeout(() => {
              if (hls && !dead) {
                console.info('[Player] Network stabilized, lifting autoLevelCapping');
                hls.autoLevelCapping = -1;
              }
            }, 60000);
          }
        };

        // Count distinct stalls separated by >=12s so a single sustained freeze
        // waits the full 22-28s stallTimeout instead of tripping at ~12s.
        const recordStall = (reason: string) => {
          const now = performance.now();
          if (!started || v.paused || !startedAt || now - startedAt < 10000 || v.currentTime < 5) return;
          emergencyDownswitch(reason);
          if (stallEvents.length > 0 && now - stallEvents[stallEvents.length - 1] < 12000) return;
          stallEvents.push(now);
          stallEvents = stallEvents.filter((ts) => now - ts <= 90000);
          if (now - stallLogAt > 4000) {
            stallLogAt = now;
            console.warn('[Player] Playback stalled', {
              reason,
              at: Number(v.currentTime.toFixed(2)),
              noProgressSec: Number(((now - lastProgressAt) / 1000).toFixed(1)),
              bufferAhead: Number(bufferAhead().toFixed(2)),
              readyState: v.readyState,
              networkState: v.networkState,
              levels: hls?.levels?.length ?? 0,
              bandwidthEstimate: hls?.bandwidthEstimate,
              downlink,
              effectiveType,
            });
          }
        };
        v.addEventListener('waiting', () => {
          if (!v.paused && v.currentTime > 1 && bufferAhead() < 2.5) {
            recordStall('waiting');
            emergencyDownswitch('buffer_underrun');
          }
        }, { signal: ac.signal });

        const triggerFailover = (reason: string) => {
          if (dead || failoverTriggered || !started) return;
          failoverTriggered = true;
          const at = v.currentTime;
          if (at > 0.5) startRef.current = at;
          console.warn('[Player] Failover: ' + reason, {
            at: Number(at.toFixed(2)),
            bufferAhead: Number(bufferAhead().toFixed(2)),
            readyState: v.readyState,
            networkState: v.networkState,
            levels: hls?.levels?.length ?? 0,
            bandwidthEstimate: hls?.bandwidthEstimate,
            downlink,
            effectiveType,
          });
          api.reportPlaybackFailure({
            provider: source.provider,
            sourceUrl: source.url,
            failureType: 'http_timeout',
            responseStatus: 0,
            errorDetails: 'stall:' + reason,
          }).catch(() => {});
          fail('playback_failed', true);
        };

        // Time-based watchdog with active stall prevention and gap recovery
        watchdog = window.setInterval(() => {
          if (dead || !started || v.paused || failoverTriggered) return;
          const now = performance.now();
          const noProgressMs = now - lastProgressAt;
          const buf = bufferAhead();

          // Healthy playback: currentTime is moving, or we have plenty of buffer.
          if (v.readyState >= 3 && noProgressMs < 3500) return;
          if (noProgressMs < 6000) return;

          recordStall('no_progress');

          // If buffer is low and no progress, trigger emergency quality drop immediately
          if (buf < 2.0) {
            emergencyDownswitch('watchdog_low_buffer');
          }

          // Wake a genuinely idle loader at most once every 8s.
          if (buf < 1.5 && now - lastFragLoadingAt > 8000 && now - lastStartLoadAt > 8000) {
            lastStartLoadAt = now;
            console.info('[Player] No fragment activity for 8s, waking loader once');
            try { hls?.startLoad(); } catch { /* ignore */ }
          }

          // Check for tiny micro-gap when readyState is stuck
          if (v.readyState < 3 && buf > 0.1 && noProgressMs > 3000) {
            try {
              const b = v.buffered;
              const cur = v.currentTime;
              for (let i = 0; i < b.length; i++) {
                const start = b.start(i);
                if (start > cur && (start - cur) <= 0.8) {
                  console.log(`[Player] Watchdog nudging over gap (${(start - cur).toFixed(2)}s)`);
                  v.currentTime = start + 0.05;
                  v.play().catch(() => {});
                  break;
                }
              }
            } catch {}
          }

          // Sustained stall: give slow CDN segments enough headroom before switching providers
          const isSingleLevel = !hls?.levels || hls.levels.length <= 1;
          const stallTimeout = isSingleLevel ? 22000 : 28000;
          if (noProgressMs >= stallTimeout || stallEvents.length >= 3) {
            triggerFailover(noProgressMs >= stallTimeout ? `no_progress_${Math.round(stallTimeout / 1000)}s` : 'three_stalls_90s');
          }
        }, 1500);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (syncStreamingHlsTracks()) return;
          started = true;
          startedAt = performance.now();
          lastProgressAt = startedAt;
          lastProgressTime = v.currentTime;
          stallEvents = [];

          console.info('[Player] HLS manifest parsed', {
            levels: hls?.levels.map((lvl: any) => ({
              height: lvl.height,
              bitrate: lvl.bitrate,
              name: lvl.name,
            })),
            audioTracks: hls?.audioTracks?.map((t: any) => ({ lang: t.lang, name: t.name })),
            downlink,
            effectiveType,
            saveData,
          });

          // If the viewer opened the page and does not autoplay, still use the
          // larger read-ahead window instead of sitting at a 60-second cap.
          if (v.paused) applyPauseReadAhead(true);

          // Report success to backend
          reportSourceOutcome(source, true);
          
          begin();
        });

        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
          syncStreamingHlsTracks();
        });
        
        hls.on(Hls.Events.LEVEL_LOADED, (_e, d) => {
          live.current = !!d.details.live;
          setDuration(effDuration());
        });

        hls.on(Hls.Events.FRAG_LOADING, () => {
          lastFragLoadingAt = performance.now();
        });

        hls.on(Hls.Events.FRAG_LOADED, (_e, d: any) => {
          lastFragLoadingAt = performance.now();
          const stats = d?.frag?.stats;
          const start = stats?.loading?.start ?? 0;
          const end = stats?.loading?.end ?? 0;
          const loadMs = end > start ? end - start : 0;
          const bytes = stats?.loaded ?? 0;
          if (loadMs > 5000) {
            console.warn('[Player] Slow segment', {
              at: Number(v.currentTime.toFixed(2)),
              loadSec: Number((loadMs / 1000).toFixed(2)),
              bytes,
              mbps: loadMs > 0 && bytes > 0 ? Number(((bytes * 8) / loadMs / 1000).toFixed(2)) : undefined,
            });
          }
        });
        
        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          fragParseFails = 0;
          fragLoadFails = 0;
        });
        v.addEventListener('seeking', () => {
          fragLoadFails = 0;
          // A seek is a deliberate fresh start; do not count pre-seek stalls.
          stallEvents = [];
          lastProgressAt = performance.now();
          lastProgressTime = v.currentTime;
        }, { signal: ac.signal });
        v.addEventListener('timeupdate', () => {
          if (v.currentTime > lastProgressTime + 0.15) {
            lastProgressTime = v.currentTime;
            lastProgressAt = performance.now();
          }
        }, { signal: ac.signal });

        hls.on(Hls.Events.ERROR, (_e, d) => {
          const isBenignNonFatal =
            !d.fatal &&
            (d.details === Hls.ErrorDetails.BUFFER_SEEK_OVER_HOLE ||
              d.details === Hls.ErrorDetails.BUFFER_APPEND_NO_PROGRESS ||
              (d.details as string) === 'aborted');
          if (isBenignNonFatal) {
            console.debug('[Player] HLS info:', d.details, d.reason || '');
          } else {
            console.error('[Player] HLS error:', {
              type: d.type,
              details: d.details,
              fatal: d.fatal,
              networkRetries: net,
              mediaRetries: mediaErr,
              response: d.response?.code,
              fragUrl: d.frag?.url,
              reason: d.reason
            });
          }

          // bufferStalledError: nudge over micro-gap and immediately request quality drop
          if (d.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
            try {
              if (v.buffered && v.buffered.length > 0) {
                const cur = v.currentTime;
                for (let i = 0; i < v.buffered.length; i++) {
                  const start = v.buffered.start(i);
                  if (start > cur && (start - cur) <= 1.2) {
                    console.log(`[Player] Buffer hole on stall detected (${(start - cur).toFixed(2)}s). Nudging currentTime from ${cur.toFixed(2)} to ${(start + 0.05).toFixed(2)}`);
                    v.currentTime = start + 0.05;
                    v.play().catch(() => {});
                    break;
                  }
                }
              }
            } catch (err) {
              console.warn('[Player] Buffer inspection error:', err);
            }
            emergencyDownswitch('buffer_stalled_error');
            return;
          }
          if (d.details === Hls.ErrorDetails.BUFFER_SEEK_OVER_HOLE) {
            try {
              if (v.buffered && v.buffered.length > 0) {
                const cur = v.currentTime;
                for (let i = 0; i < v.buffered.length; i++) {
                  const start = v.buffered.start(i);
                  if (start > cur && (start - cur) <= 1.5) {
                    console.log(`[Player] Buffer hole detected (${(start - cur).toFixed(2)}s). Nudging currentTime from ${cur.toFixed(2)} to ${(start + 0.05).toFixed(2)}`);
                    v.currentTime = start + 0.05;
                    break;
                  }
                }
              }
            } catch (err) {
              console.warn('[Player] Buffer inspection error:', err);
            }
            return;
          }

          // fragLoadError is non-fatal by default in hls.js; 403 triggers fast failover, while
          // 410 tries one manifest/token reload first and transient 5xx gets full retry headroom.
          if (d.details === Hls.ErrorDetails.FRAG_LOAD_ERROR) {
            const status = d.response?.code || (d.context as any)?.xhr?.status;
            // Status 0 represents aborted requests (e.g. when user seeks and previous segment fetch is cancelled).
            // Do NOT count aborted requests as failures!
            if (status === 0) {
              return;
            }
            if (status === 410 && tokenReloads === 0) {
              tokenReloads++;
              if (v.currentTime > 0.5) startRef.current = v.currentTime;
              console.info('[Player] Stream token expired (410), reloading manifest once before failing over');
              hls?.loadSource(url);
              hls?.startLoad(v.currentTime > 0.5 ? v.currentTime : -1);
              return;
            }
            if (status === 403 || ++fragLoadFails >= 4) {
              console.log(`[Player] Fragment load failed (status: ${status}, count: ${fragLoadFails}), failing over`);
              if (v.currentTime > 0.5) startRef.current = v.currentTime;
              api.reportPlaybackFailure({
                provider: source.provider,
                sourceUrl: source.url,
                failureType: status === 403 ? 'http_403_forbidden' : 'http_timeout',
                responseStatus: status || 0,
                errorDetails: `${d.details} - fragLoadError`,
              }).catch(() => {});
              fail('playback_failed', true);
              return;
            }
          }

          // fragParsingError is non-fatal in hls.js; recover transmuxer, try a clean quality
          // level (e.g. 720p instead of a glitched 480p slice), or skip one bad segment
          // before giving up on the entire source.
          if (d.details === Hls.ErrorDetails.FRAG_PARSING_ERROR) {
            fragParseFails++;
            const nowMs = performance.now();

            // 1) If another quality rendition exists under Auto, switch away from the broken level
            const badLevel = typeof d.frag?.level === 'number' ? d.frag.level : -1;
            if (hls && currentLevelIdxRef.current === -1 && hls.levels.length > 1 && badLevel >= 0) {
              const altLevel = badLevel + 1 < hls.levels.length ? badLevel + 1 : badLevel - 1;
              if (altLevel >= 0 && altLevel !== badLevel) {
                console.warn(`[Player] Switching away from broken level ${badLevel} -> ${altLevel} after fragParsingError`);
                hls.nextLoadLevel = altLevel;
              }
            }

            // 2) Reset transmuxer / SourceBuffer cleanly on initial parse errors
            if (fragParseFails <= 2) {
              if (nowMs - lastFragRecoverAt > 2000 && mediaErr < 2) {
                lastFragRecoverAt = nowMs;
                mediaErr++;
                console.warn(`[Player] Recovering HLS media transmuxer after fragParsingError (attempt ${fragParseFails})`);
                try { hls?.recoverMediaError(); } catch {}
              }
              return;
            }

            // 3) Step slightly past a single corrupted TS segment if its bounds are known
            const fragStart = d.frag?.start;
            const fragDur = d.frag?.duration;
            if (
              corruptSkipCount < 2 &&
              typeof fragStart === 'number' &&
              typeof fragDur === 'number' &&
              fragDur > 0 &&
              fragDur <= 16
            ) {
              corruptSkipCount++;
              fragParseFails = 0;
              const jumpTo = Math.max(v.currentTime + 0.25, fragStart + fragDur + 0.15);
              console.warn(`[Player] Skipping corrupt segment at ${fragStart.toFixed(2)}s -> ${jumpTo.toFixed(2)}s`);
              try {
                v.currentTime = jumpTo;
                hls?.startLoad(jumpTo);
                if (nowMs - lastFragRecoverAt > 1500) {
                  lastFragRecoverAt = nowMs;
                  hls?.recoverMediaError();
                }
                v.play().catch(() => {});
                return;
              } catch {}
            }

            console.log('[Player] Repeated unrecoverable fragParsingError, failing over to alternative source');
            if (v.currentTime > 0.5) startRef.current = v.currentTime;
            api.reportPlaybackFailure({
              provider: source.provider,
              sourceUrl: source.url,
              failureType: 'invalid_manifest',
              responseStatus: 0,
              errorDetails: `${d.details} - ${d.reason || 'fragParsingError'}`,
            }).catch(() => {});
            fail('playback_failed', true);
            return;
          }

          // If manifest cannot be parsed at all (e.g. 404/HTML returned instead of M3U8), failover immediately!
          if (d.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR) {
            console.warn('[Player] Fatal manifestParsingError, failing over immediately to alternative source');
            fail('playback_failed', true);
            return;
          }
          
          // Report network errors to backend
          if (d.type === Hls.ErrorTypes.NETWORK_ERROR && d.response?.code) {
            let failureType: 'cloudflare_challenge' | 'http_403_forbidden' | 'http_404_not_found' | 'http_timeout' = 'http_timeout';
            
            if (d.response.code === 403) {
              const responseText = d.response.text || '';
              if (responseText.includes('Cloudflare') || responseText.includes('cf-ray')) {
                failureType = 'cloudflare_challenge';
              } else {
                failureType = 'http_403_forbidden';
              }
            } else if (d.response.code === 404) {
              failureType = 'http_404_not_found';
            }
            
            api.reportPlaybackFailure({
              provider: source.provider,
              sourceUrl: source.url,
              failureType,
              responseStatus: d.response.code,
              errorDetails: `${d.details} - ${d.fatal ? 'fatal' : 'recoverable'}`,
            }).catch(() => {});
          }
          
          // Report media errors ONLY when fatal (don't falsely report non-fatal buffer stalls as invalid_manifest)
          if (d.type === Hls.ErrorTypes.MEDIA_ERROR && d.fatal) {
            console.log('[Player] Reporting fatal media error:', d.details);
            api.reportPlaybackFailure({
              provider: source.provider,
              sourceUrl: source.url,
              failureType: 'invalid_manifest',
              responseStatus: 0,
              errorDetails: `${d.details} - fatal`,
            }).catch(() => {});
          }
          
          // Don't proceed with recovery if not fatal
          if (!d.fatal) {
            console.log('[Player] Non-fatal error, ignoring for now');
            return;
          }
          
          // For streaming sources, be more aggressive with failover
          if (d.type === Hls.ErrorTypes.NETWORK_ERROR && net++ < 2) {
            console.log('[Player] Network error, retrying... (attempt', net, 'of 2)');
            hls?.startLoad();
          } else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaErr++ < 1) {
            console.log('[Player] Media error, recovering... (attempt', mediaErr, 'of 1)');
            hls?.recoverMediaError();
          } else {
            console.log('[Player] Fatal error limit reached, attempting failover to alternative source');
            fail('playback_failed', true);
          }
        });
        
        hls.loadSource(url);
        hls.attachMedia(v);
      }
      // STREAMING: Native HLS (Safari)
      else if (source.type === 'hls' && v.canPlayType('application/vnd.apple.mpegurl')) {
        v.src = url;
        v.addEventListener('loadedmetadata', () => {
          if (startRef.current > 0) v.currentTime = startRef.current;
          reportSourceOutcome(source, true);
          begin();
        }, { once: true });
        v.addEventListener('error', () => fail('playback_failed', true), { once: true });
      }
      // STREAMING: Direct MP4
      else if (source.type === 'mp4') {
        if (isDesktop() && (url.startsWith('/') || url.startsWith('http://127.0.0.1') || url.startsWith(window.location.origin))) {
          v.crossOrigin = 'anonymous';
        }
        v.src = url;
        v.addEventListener('loadedmetadata', () => {
          if (startRef.current > 0) v.currentTime = startRef.current;
          reportSourceOutcome(source, true);
          begin();
        }, { once: true });
        v.addEventListener('error', () => fail('playback_failed', true), { once: true });
      }
      else {
        return fail('playback_failed', true);
      }
    })().catch(() => fail('playback_failed', true));

    return () => {
      dead = true;
      if (usingMpvHere) {
        mpvFailoverRef.current = null;
        mpvActiveRef.current = false;
        setMpvActive(false);
        void desktopBridge.mpvStop();
      }
      if (watchdog !== undefined) window.clearInterval(watchdog);
      if (autoCappedTimer) clearTimeout(autoCappedTimer);
      ac.abort();
      hls?.destroy();
      hlsRef.current = null;
      v.removeAttribute('src');
      v.load();
    };
  }, [media.id, media.playback, media.audioTracks, media.runtimeSec, autoPlay, retry, effDuration, streamingConfig, streamingLoading, streamingError, currentSourceIndex, theatreMode, embedded]);

  // ── libmpv transparent backdrop & event bridge (Desktop) ───────────────────
  useEffect(() => {
    document.documentElement.classList.toggle('is-mpv-active', mpvActive);
    return () => document.documentElement.classList.remove('is-mpv-active');
  }, [mpvActive]);

  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const enhancerWarnedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!isDesktop()) return;

    const offLoaded = desktopBridge.onMpvEvent<boolean>('mpv://loaded', () => {
      if (!mpvActiveRef.current) return;
      lastWorkingSourceIdxRef.current = currentSourceIndex;
      setPhase('ready');
      setFailoverMessage(null);
      cb.current.onReady?.();
      if (!autoPlay) {
        void desktopBridge.mpvSetPaused(true);
      }
    });

    const offEnded = desktopBridge.onMpvEvent<boolean>('mpv://ended', () => {
      if (!mpvActiveRef.current) return;
      mpvPausedRef.current = true;
      setPlaying(false);
      const d = effDuration();
      cb.current.onProgress?.(d, d);
      cb.current.onEnded?.();
      if (hasNext && !dismissedCountdown.current && countdownRef.current === null) {
        setCountdown(5);
      }
    });

    const offError = desktopBridge.onMpvEvent<string>('mpv://error', () => {
      if (!mpvActiveRef.current) return;
      mpvFailoverRef.current?.();
    });

    // Shader/filter failures are non-fatal in mpv. Surface them once instead of
    // letting the user think the enhancer silently stopped working.
    const offWarning = desktopBridge.onMpvEvent<string>('mpv://enhancer-warning', (msg) => {
      if (!mpvActiveRef.current || !msg) return;
      const key = msg.slice(0, 140);
      if (enhancerWarnedRef.current.has(key)) return;
      enhancerWarnedRef.current.add(key);
      const text = msg.length > 180 ? `${msg.slice(0, 177)}…` : msg;
      showToastRef.current(
        lang === 'ar' ? `المحسّن: ${text}` : `Enhancer: ${text}`,
        'error',
      );
    });

    const offState = desktopBridge.onMpvEvent<MpvStatePayload>('mpv://state', (st) => {
      if (!mpvActiveRef.current) return;
      mpvTimeRef.current = st.time;
      mpvDurationRef.current = st.duration;
      mpvPausedRef.current = st.paused;

      // libmpv stall watchdog: if buffering/frozen for >24s while playing, failover to next provider
      const now = performance.now();
      if (st.paused) {
        mpvLastProgressRef.current = { time: st.time, at: now };
      } else if (!st.buffering && Math.abs(st.time - mpvLastProgressRef.current.time) > 0.15) {
        mpvLastProgressRef.current = { time: st.time, at: now };
      } else if (now - mpvLastProgressRef.current.at > 24_000 && mpvFailoverRef.current) {
        mpvLastProgressRef.current = { time: st.time, at: now };
        console.warn('[Player] libmpv stalled for 24s; triggering provider failover.');
        mpvFailoverRef.current();
        return;
      }

      const nextPlaying = !st.paused;
      setPlaying((prev) => (prev === nextPlaying ? prev : nextPlaying));
      setBuffering((prev) => (prev === st.buffering ? prev : st.buffering));
      setTime((prev) => (Math.abs(prev - st.time) < 0.05 ? prev : st.time));
      if (st.duration > 0) setDuration((prev) => (Math.abs(prev - st.duration) < 0.1 ? prev : st.duration));
      const nextBuf = st.time + st.bufferedAhead;
      setBufEnd((prev) => (Math.abs(prev - nextBuf) < 0.25 ? prev : nextBuf));
      if (st.videoHeight > 0) setActiveHlsHeight((prev) => (prev === st.videoHeight ? prev : st.videoHeight));

      if (hasNext && !dismissedCountdown.current && countdownRef.current === null) {
        const d = st.duration > 0 ? st.duration : (media.runtimeSec ?? 0);
        const rem = d - st.time;
        const isOutro = activeSkipRef.current?.kind === 'outro';
        if (isOutro || (rem <= 20 && rem > 0 && d > 60)) {
          setCountdown(5);
        }
      }

      const sig = st.tracks.map((tr) => `${tr.kind}:${tr.id}:${tr.selected ? 1 : 0}`).join('|');
      if (sig !== mpvTracksSigRef.current) {
        mpvTracksSigRef.current = sig;
        const aTracks = st.tracks.filter((tr) => tr.kind === 'audio');
        if (aTracks.length > 0) {
          const normalizedAudio = aTracks.map((tr) => ({
            id: tr.id,
            label: tr.title || tr.lang || `Audio ${tr.id}`,
            lang: tr.lang || undefined,
            channels: tr.channels || undefined,
            default: tr.selected,
          }));
          if (
            !mpvAutoAudioDoneRef.current &&
            !manualSourceRef.current &&
            !userPickedAudioRef.current &&
            hasExplicitNonEnglishOnlyAudio(normalizedAudio)
          ) {
            const hasUntriedAlt = allSources.some((alt) => !attemptedSources.current.has(sourceKeyOf(alt)));
            if (hasUntriedAlt && mpvFailoverRef.current) {
              mpvAutoAudioDoneRef.current = true;
              if (nonEnglishFallbackIdxRef.current === null) {
                nonEnglishFallbackIdxRef.current = currentSourceIndex;
              }
              mpvFailoverRef.current();
              return;
            }
          }
          setAvailableAudioTracks(normalizedAudio);
          const selAudio = aTracks.find((tr) => tr.selected);
          if (!mpvAutoAudioDoneRef.current && !userPickedAudioRef.current && normalizedAudio.length > 1) {
            mpvAutoAudioDoneRef.current = true;
            const pickIdx = pickPreferredAudioTrack(normalizedAudio, str('umbra:audiolang'), true);
            const picked = normalizedAudio[pickIdx];
            if (picked && picked.id !== selAudio?.id) {
              void desktopBridge.mpvSetAudioTrack(picked.id);
              setAudioIdx(picked.id);
            } else if (selAudio) {
              setAudioIdx(selAudio.id);
            }
          } else if (selAudio) {
            setAudioIdx(selAudio.id);
          }
        }

        const vTracks = st.tracks.filter((tr) => tr.kind === 'video');
        if (vTracks.length > 1) {
          const lvls: HlsQualityLevel[] = vTracks
            .map((vt) => ({
              id: vt.id,
              height: vt.height || undefined,
              bitrate: vt.bitrate || 0,
              label: vt.height ? (vt.height >= 2160 ? `${vt.height}p (4K)` : `${vt.height}p`) : `Track ${vt.id}`,
            }))
            .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bitrate ?? 0) - (a.bitrate ?? 0));
          setAvailableLevels(lvls);
          if (!mpvAutoCapDoneRef.current && preferredCapRef.current) {
            mpvAutoCapDoneRef.current = true;
            const match = lvls.find((l) => (l.height ?? 0) <= preferredCapRef.current!) ?? lvls[lvls.length - 1];
            if (match) {
              void desktopBridge.mpvSetVideoTrack(String(match.id));
              setCurrentLevelIdx(match.id);
            }
          } else {
            const selVid = vTracks.find((vt) => vt.selected);
            if (selVid && preferredCapRef.current) setCurrentLevelIdx(selVid.id);
          }
        }
      }
    });

    return () => {
      offLoaded();
      offEnded();
      offError();
      offWarning();
      offState();
    };
  }, [autoPlay, effDuration, hasNext, media.runtimeSec, lang, currentSourceIndex]);

  // ── <video> events ─────────────────────────────────────────────────────────
  useEffect(() => {
    const v = videoRef.current!;
    const on = <K extends keyof HTMLMediaElementEventMap>(n: K, f: () => void) => { v.addEventListener(n, f); return () => v.removeEventListener(n, f); };
    const offs = [
      on('timeupdate', () => {
        const absTime = providerOffsetRef.current + v.currentTime;
        const step = uiVisibleRef.current ? 0.25 : 1;
        setTime((prev) => (Math.abs(prev - absTime) < step ? prev : absTime));
        syncBuffered();
        // Netflix-style outro auto-detection: when entering outro segment or last 20 seconds of episode
        if (hasNext && !dismissedCountdown.current && countdownRef.current === null) {
          const d = effDuration();
          const rem = d - absTime;
          const isOutro = activeSkipRef.current?.kind === 'outro';
          if ((isOutro || (rem <= 20 && rem > 0 && d > 60))) {
            setCountdown(5);
          }
        }
      }),
      on('progress', syncBuffered),
      on('play', () => setPlaying(true)),
      on('pause', () => { setPlaying(false); cb.current.onProgress?.(providerOffsetRef.current + v.currentTime, effDuration()); }),
      on('waiting', () => setBuffering(true)),
      on('playing', () => { setBuffering(false); setPlaying(true); }),
      on('canplay', () => setBuffering(false)),
      on('seeked', () => { setBuffering(false); setTime(providerOffsetRef.current + v.currentTime); }),
      on('volumechange', () => { setVolume(v.volume); setMuted(v.muted); }),
      on('durationchange', () => setDuration(effDuration())),
      on('error', () => { if (v.getAttribute('src')) setPhase('error'); }),
      on('ended', () => {
        setPlaying(false);
        cb.current.onProgress?.(effDuration(), effDuration());
        cb.current.onEnded?.();
        if (hasNext && !dismissedCountdown.current && countdownRef.current === null) {
          setCountdown(5);
        }
      }),
    ];
    v.volume = volume;
    return () => offs.forEach((f) => f());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.id, hasNext]);

  // reset countdown state on new episode
  useEffect(() => {
    dismissedCountdown.current = false;
    setCountdown(null);
  }, [media.id]);

  // ── Universal Playback Telemetry Heartbeat ─────────────────────────────────
  useEffect(() => {
    let lastReport = 0;
    const sendTelemetry = (completed = false) => {
      const v = videoRef.current;
      const cur = mpvActiveRef.current ? mpvTimeRef.current : (providerOffsetRef.current + (v?.currentTime ?? 0));
      if (!mpvActiveRef.current && !v) return;
      const dur = effDuration();
      if (cur < 2 && !completed) return;

      const tmdbId = (media as any).tmdbId ?? (media.playback as any)?.tmdbId;
      if (!tmdbId && !media.id) return;

      const providerName = currentSource?.provider || 'Aether';
      const isSeries = media.season !== undefined && media.season !== null;

      apiFetch(u('/api/telemetry/playback'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tmdbId: tmdbId || 1,
          kind: isSeries ? 'series' : 'movie',
          title: title || 'Title',
          season: media.season ?? undefined,
          episode: media.episode ?? undefined,
          posterUrl: (media as any).posterUrl || undefined,
          provider: providerName,
          currentTime: Math.floor(cur),
          duration: Math.floor(dur),
          completed,
        }),
        keepalive: true,
      }).catch(() => {});
    };

    const interval = setInterval(() => {
      const v = videoRef.current;
      const activePlaying = mpvActiveRef.current ? !mpvPausedRef.current : Boolean(v && !v.paused && !v.ended);
      if (activePlaying) {
        const now = Date.now();
        if (now - lastReport >= 15000) {
          lastReport = now;
          sendTelemetry(false);
        }
      }
    }, 5000);

    return () => {
      clearInterval(interval);
      sendTelemetry(false);
    };
  }, [media.id, (media as any).tmdbId, media.season, media.episode, title, currentSourceIndex]);

  // periodic progress save
  useEffect(() => {
    const id = setInterval(() => {
      const v = videoRef.current;
      if (mpvActiveRef.current) {
        if (!mpvPausedRef.current) cb.current.onProgress?.(mpvTimeRef.current, effDuration());
      } else if (v && !v.paused) {
        cb.current.onProgress?.(providerOffsetRef.current + v.currentTime, effDuration());
      }
    }, 5000);
    return () => {
      clearInterval(id);
      const v = videoRef.current;
      const tCur = mpvActiveRef.current ? mpvTimeRef.current : (providerOffsetRef.current + (v?.currentTime ?? 0));
      if (tCur > 0) cb.current.onProgress?.(tCur, effDuration());
    };
  }, [media.id, effDuration]);

  // next-episode countdown (5 seconds, auto-advances if not cancelled)
  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      cb.current.onNext();
      return;
    }
    const id = setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => clearTimeout(id);
  }, [countdown]);

  // ── subtitles (merge local + streaming + external) ───────────────────────────────────
  const allSubtitles = useMemo(() => {
    const local = media.subtitles;
    
    // Streaming subtitles
    const streaming = streamingConfig?.subtitles?.map((sub, i) => ({
      id: `stream-${i}`,
      lang: sub.language,
      label: sub.label || sub.language,
      source: 'external' as const,
      forced: false,
      url: sub.url,
    })) || [];

    // Subtitles captured live by the stream sniffer for the current source
    const sniffed = sniffedSubtitles
      .filter((sn) => !streaming.some((st) => st.url === sn.url))
      .map((sub) => ({
        id: sub.id,
        lang: sub.lang,
        label: sub.label,
        source: 'external' as const,
        forced: false,
        url: sub.url,
      }));
    
    // External OpenSubtitles / Unified Subtitles
    const external = externalSubtitles.map(sub => ({
      id: sub.id,
      lang: sub.lang || sub.id.split('-')[1] || 'en',
      label: sub.label,
      source: 'external' as const,
      forced: false,
      url: sub.url,
    }));
    
    return [...local, ...streaming, ...sniffed, ...external];
  }, [media.subtitles, streamingConfig, sniffedSubtitles, externalSubtitles]);

  const applySyncState = useCallback((nextOffset: number, nextDrift: number, persistKey?: string | null) => {
    const cleanOffset = Math.round(nextOffset * 100) / 100;
    setSubOffset(cleanOffset);
    setSubDrift(nextDrift);
    const activeTrack = persistKey ?? subIdRef.current;
    if (activeTrack) {
      subSyncMapRef.current.set(activeTrack, { offset: cleanOffset, drift: nextDrift });
    }
    put(`umbra:subsync:${media.id}`, JSON.stringify({ offset: cleanOffset, drift: nextDrift }));
    saveProviderSyncBias(media.tmdbId, currentSource?.provider, cleanOffset, nextDrift);
  }, [media.id, media.tmdbId, currentSource?.provider]);

  const selectSubtitle = useCallback(async (id: string | null, isUserAction = true) => {
    if (isUserAction) userPickedSubRef.current = true;
    const prevId = subIdRef.current;
    if (prevId && prevId !== id) {
      subSyncMapRef.current.set(prevId, { offset: subOffset, drift: subDrift });
    }
    setSubId(id);
    setMenu(null);
    onSubtitleChange?.(id);
    const tr = allSubtitles.find((s: any) => s.id === id);
    if (isUserAction) put('umbra:sublang', tr?.lang ?? (id ? '' : 'off'));
    if (id && id !== prevId) {
      const savedForTrack = subSyncMapRef.current.get(id);
      setSubOffset(savedForTrack ? savedForTrack.offset : 0);
      setSubDrift(savedForTrack ? savedForTrack.drift : 1);
    }
    if (!tr) {
      activeSubUrlRef.current = null;
      return setCues(null);
    }
    activeSubUrlRef.current = tr.url;

    // Check cache first
    const hit = cueCache.current.get(tr.url);
    if (hit) return setCues(hit);

    try {
      // For blob URLs or internal APIs, fetch directly; for remote URLs route through our CORS & encoding proxy
      const langParam = tr.lang ? `&lang=${encodeURIComponent(tr.lang)}` : '';
      const fetchUrl = tr.url.startsWith('blob:')
        ? tr.url
        : (tr.url.startsWith('/api/')
            ? u(`${tr.url}${tr.lang ? `${tr.url.includes('?') ? '&' : '?'}lang=${encodeURIComponent(tr.lang)}` : ''}`)
            : u(`/api/subtitles/proxy?url=${encodeURIComponent(tr.url)}${langParam}`));
      const r = await fetch(fetchUrl);
      if (!r.ok) throw new Error(String(r.status));
      const text = await r.text();

      // Parse VTT/SRT/ASS cleanly
      const parsed = parseVtt(text);
      cueCache.current.set(tr.url, parsed);
      rawVttCache.current.set(tr.url, text);
      setCues(parsed);
    } catch (err) {
      console.error('[Player] Subtitle load failed:', err);
      setCues(null);
    }
  }, [allSubtitles, onSubtitleChange, subOffset, subDrift]);

  // ── External Subtitles Logic ──────────────────────────────────────────────
  const handleExternalSubtitleSelect = useCallback(async (fileId: string, language: string, languageName: string): Promise<boolean> => {
    userPickedSubRef.current = true;

    try {
      console.log('[Player] Loading external subtitle:', { fileId, language, languageName });

      // Get download link
      const downloadInfo = await api.getSubtitleDownloadLink(fileId);
      console.log('[Player] Download info received:', downloadInfo);

      // Fetch the content through our proxy to avoid CORS, decode Arabic/Unicode properly, and convert SRT/ASS -> VTT
      const langParam = language ? `&lang=${encodeURIComponent(language)}` : '';
      const fetchUrl = downloadInfo.link.startsWith('http')
        ? u(`/api/subtitles/proxy?url=${encodeURIComponent(downloadInfo.link)}${langParam}`)
        : u(`${downloadInfo.link}${language ? `${downloadInfo.link.includes('?') ? '&' : '?'}lang=${encodeURIComponent(language)}` : ''}`);
      const response = await fetch(fetchUrl);
      if (!response.ok) {
        throw new Error(`Failed to download: ${response.status}`);
      }

      const vttContent = await response.text();
      const parsed = parseVtt(vttContent);
      console.log('[Player] Parsed cues count:', parsed.length);

      // Create blob URL for consistency (tracked for cleanup)
      const blob = new Blob([vttContent], { type: 'text/vtt; charset=utf-8' });
      const url = URL.createObjectURL(blob);
      blobUrlsRef.current.push(url);

      const newSubId = `external-${language}-${Date.now()}`;
      const newSubtitle = {
        id: newSubId,
        lang: language,
        label: `${languageName}`,
        url,
      };

      cueCache.current.set(url, parsed);
      rawVttCache.current.set(url, vttContent);
      activeSubUrlRef.current = downloadInfo.link;
      setSubId(newSubId);
      setCues(parsed);
      applySyncState(0, 1, newSubId);
      put('umbra:sublang', language);
      onSubtitleChange?.(newSubId);

      setExternalSubtitles(prev => [...prev, newSubtitle]);

      // Show success toast
      showToast(
        lang === 'ar'
          ? `تم تفعيل ترجمة ${languageName} (${parsed.length} سطر)`
          : `${languageName} subtitle loaded (${parsed.length} lines)`,
        'success'
      );
      return true;
    } catch (error: any) {
      console.error('[Player] Failed to load external subtitle:', error);
      showToast(
        lang === 'ar'
          ? `فشل تحميل الترجمة: ${error.message || 'خطأ غير معروف'}`
          : `Failed to load subtitle: ${error.message || 'Unknown error'}`,
        'error'
      );
      return false;
    }
  }, [lang, onSubtitleChange, showToast, applySyncState]);

  useEffect(() => {
    // Auto-apply saved subtitle language only until user picks/disables a subtitle track manually
    if (userPickedSubRef.current || subIdRef.current !== null) return;
    const pref = str('umbra:sublang');
    const match = pref && pref !== 'off' ? allSubtitles.find((s: any) => s.lang === pref && !s.forced) : undefined;
    if (match) void selectSubtitle(match.id, false);
  }, [media.id, allSubtitles, selectSubtitle]);

  const effectiveAudioTracks = useMemo(() => {
    if (availableAudioTracks.length > 0) return availableAudioTracks;
    return media.audioTracks.map((a, idx) => ({ id: idx, label: a.label, lang: a.lang, channels: a.channels }));
  }, [availableAudioTracks, media.audioTracks]);

  const selectAudio = useCallback((i: number) => {
    userPickedAudioRef.current = true;
    setAudioIdx(i);
    setMenu(null);
    onAudioChange?.(i);
    if (mpvActiveRef.current) {
      void desktopBridge.mpvSetAudioTrack(i);
    } else {
      const hls = hlsRef.current;
      if (hls && hls.audioTracks && hls.audioTracks.length > 0) hls.audioTrack = i;
    }
    const l = effectiveAudioTracks.find((tr) => tr.id === i)?.lang ?? effectiveAudioTracks[i]?.lang;
    if (l) put('umbra:audiolang', l);
  }, [effectiveAudioTracks, onAudioChange]);

  const cancelPendingSwitch = useCallback(() => {
    switchAbortRef.current?.abort();
    switchAbortRef.current = null;
    setPendingSwitch(null);
  }, []);

  useEffect(() => {
    return () => {
      switchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (pendingSwitch?.status !== 'ready') return;
    if (pendingSwitch.secondsLeft <= 0) {
      setPendingSwitch(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setPendingSwitch((prev) => {
        if (!prev || prev.status !== 'ready') return prev;
        if (prev.secondsLeft <= 1) return null;
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
      });
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [pendingSwitch]);

  const commitPendingSwitch = useCallback(() => {
    if (!pendingSwitch || pendingSwitch.status !== 'ready') return;
    const target = allSources[pendingSwitch.idx];
    if (!target) {
      setPendingSwitch(null);
      return;
    }
    const at = mpvActiveRef.current ? mpvTimeRef.current : (videoRef.current?.currentTime ?? 0);
    startRef.current = resumeAt(at, effDuration());
    manualSourceRef.current = true;
    const targetKey = sourceKeyOf(target);
    attemptedSources.current.delete(targetKey);
    if (pendingSwitch.resolvedUrl) {
      preResolvedSourceRef.current.set(targetKey, {
        url: pendingSwitch.resolvedUrl,
        subtitles: pendingSwitch.resolvedSubtitles,
        expiresAt: Date.now() + 5 * 60_000,
      });
    }
    const providerLabel = pendingSwitch.provider;
    setPendingSwitch(null);
    setSourceSelection(pendingSwitch.idx);
    setMenu(null);
    setRetry((r) => r + 1);
    showToast(
      lang === 'ar' ? `تم التبديل إلى ${providerLabel}` : `Switched to ${providerLabel}`,
      'info',
    );
  }, [allSources, effDuration, lang, pendingSwitch, showToast]);

  const selectSource = useCallback((idx: number) => {
    if (idx === currentSourceIndex) {
      setMenu(null);
      return;
    }
    const target = allSources[idx];
    if (!target) {
      setMenu(null);
      return;
    }

    // If playback has errored out, switch immediately so the viewer can recover right away.
    if (phase === 'error') {
      const at = mpvActiveRef.current ? mpvTimeRef.current : (videoRef.current?.currentTime ?? 0);
      startRef.current = resumeAt(at, effDuration());
      manualSourceRef.current = true;
      attemptedSources.current.delete(sourceKeyOf(target));
      cancelPendingSwitch();
      setSourceSelection(idx);
      setMenu(null);
      setRetry((r) => r + 1);
      return;
    }

    // Mid-playback: keep current stream running while sniffing/verifying the new server in the background.
    setMenu(null);
    switchAbortRef.current?.abort();
    const ac = new AbortController();
    switchAbortRef.current = ac;
    const providerLabel = cleanProviderLabel(target.provider);

    setPendingSwitch({
      idx,
      provider: providerLabel,
      quality: target.quality,
      status: 'sniffing',
    });

    void (async () => {
      try {
        let resolvedUrl: string | undefined;
        let resolvedSubtitles: Array<{ id: string; lang: string; label: string; url: string }> | undefined;

        const targetUrl = u(target.url) || target.url;
        if (targetUrl.includes('/api/streaming/resolve-native')) {
          const res = await fetch(u('/api/streaming/resolve-native') || '/api/streaming/resolve-native', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              tmdbId: media.tmdbId,
              kind: media.kind,
              season: media.season,
              episode: media.episode,
              provider: target.provider,
              targetUrl: target.embedUrl || undefined,
            }),
            signal: AbortSignal.any([ac.signal, AbortSignal.timeout(25_000)]),
          });
          if (ac.signal.aborted) return;
          const data = await res.json().catch(() => null);
          if (!res.ok || !data?.ok || !data?.streamUrl) {
            throw new Error(data?.message || 'Sniffer failed');
          }
          resolvedUrl = data.streamUrl;
          if (Array.isArray(data.subtitles) && data.subtitles.length > 0) {
            resolvedSubtitles = data.subtitles.map((s: any, sIdx: number) => ({
              id: `sniffed-${sIdx}-${s.language || 'en'}`,
              lang: s.language || 'en',
              label: s.label || s.language || 'Subtitles',
              url: s.url,
            }));
          }
        } else if (!target.isEmbed) {
          const isDirect = target.type === 'mp4' || targetUrl.includes('/direct/');
          const probeRes = await fetch(targetUrl, {
            method: 'GET',
            headers: isDirect ? { Range: 'bytes=0-1' } : undefined,
            signal: AbortSignal.any([ac.signal, AbortSignal.timeout(12_000)]),
          });
          void probeRes.body?.cancel().catch(() => {});
          if (ac.signal.aborted) return;
          if (!probeRes.ok) {
            throw new Error(`HTTP ${probeRes.status}`);
          }
        }

        if (ac.signal.aborted) return;
        setPendingSwitch({
          idx,
          provider: providerLabel,
          quality: target.quality,
          status: 'ready',
          secondsLeft: 15,
          resolvedUrl,
          resolvedSubtitles,
        });
      } catch {
        if (ac.signal.aborted) return;
        setPendingSwitch(null);
        showToast(
          lang === 'ar'
            ? `تعذر تجهيز ${providerLabel} — تم الإبقاء على البث الحالي`
            : `${providerLabel} unavailable — keeping current stream`,
          'error',
        );
      } finally {
        if (switchAbortRef.current === ac) {
          switchAbortRef.current = null;
        }
      }
    })();
  }, [allSources, cancelPendingSwitch, currentSourceIndex, effDuration, lang, media.episode, media.kind, media.season, media.tmdbId, phase, showToast]);

  const qualityAlternatives = useMemo(() => {
    const byHeight = new Map<number, { idx: number; h: number; provider: string }>();
    allSources.forEach((s, idx) => {
      const h = qualityHeight(s.quality);
      if (h <= 0) return;
      if (!byHeight.has(h)) {
        byHeight.set(h, { idx, h, provider: s.provider });
      }
    });
    return Array.from(byHeight.values()).sort((a, b) => b.h - a.h);
  }, [allSources]);

  const selectQualityOption = useCallback((choiceId: string) => {
    setMenu(null);
    const hls = hlsRef.current;

    if (choiceId === 'auto') {
      setPreferredCapHeight(null);
      put('umbra:qualityCap', 'auto');
      setCurrentLevelIdx(-1);
      if (mpvActiveRef.current) {
        void desktopBridge.mpvSetVideoTrack('auto');
      } else if (hls) {
        hls.autoLevelCapping = -1;
        hls.currentLevel = -1;
      }
      return;
    }

    if (choiceId.startsWith('lvl:')) {
      const idx = Number(choiceId.slice(4));
      const lvl = availableLevels.find((l) => l.id === idx);
      setCurrentLevelIdx(idx);
      if (lvl?.height) {
        setPreferredCapHeight(lvl.height);
        put('umbra:qualityCap', String(lvl.height));
        setActiveHlsHeight(lvl.height);
      }
      if (mpvActiveRef.current) {
        void desktopBridge.mpvSetVideoTrack(String(idx));
      } else if (hls) {
        hls.autoLevelCapping = idx;
        hls.currentLevel = idx;
      }
      return;
    }

    if (choiceId.startsWith('src:')) {
      const idx = Number(choiceId.slice(4));
      if (Number.isFinite(idx) && idx >= 0 && idx < allSources.length) {
        selectSource(idx);
      }
    }
  }, [allSources.length, availableLevels, selectSource]);

  const qualityMenuData = useMemo(() => {
    const hasMultiLevels = availableLevels.length > 1;
    const hasMultiQualitySources = !hasMultiLevels && qualityAlternatives.length > 1;
    const items: Array<{ id: string; label: string; hint?: string }> = [];

    if (hasMultiLevels) {
      items.push({
        id: 'auto',
        label: t('auto'),
        hint: activeHlsHeight ? `${activeHlsHeight}p` : currentSource?.quality || undefined,
      });
      for (const lvl of availableLevels) {
        items.push({
          id: `lvl:${lvl.id}`,
          label: lvl.label,
          hint: formatBitrateHint(lvl.bitrate),
        });
      }
    } else if (hasMultiQualitySources) {
      for (const alt of qualityAlternatives) {
        items.push({
          id: `src:${alt.idx}`,
          label: alt.h >= 2160 ? `${alt.h}p (4K)` : `${alt.h}p`,
          hint: alt.provider,
        });
      }
    }

    let selectedId = 'auto';
    if (hasMultiLevels) {
      if (currentLevelIdx !== -1 && availableLevels.some((l) => l.id === currentLevelIdx)) {
        selectedId = `lvl:${currentLevelIdx}`;
      } else if (preferredCapHeight !== null) {
        const exactLvl = availableLevels.find((l) => l.height === preferredCapHeight);
        if (exactLvl) selectedId = `lvl:${exactLvl.id}`;
      }
    } else if (hasMultiQualitySources) {
      selectedId = `src:${currentSourceIndex}`;
    }

    const staticLabel = activeHlsHeight
      ? (activeHlsHeight >= 2160 ? `${activeHlsHeight}p (4K)` : `${activeHlsHeight}p`)
      : availableLevels[0]?.label || currentSource?.quality || '';

    const badge = hasMultiLevels
      ? (currentLevelIdx !== -1
          ? availableLevels.find((l) => l.id === currentLevelIdx)?.height
            ? `${availableLevels.find((l) => l.id === currentLevelIdx)!.height}p`
            : availableLevels.find((l) => l.id === currentLevelIdx)?.label || t('auto')
          : activeHlsHeight
            ? `${activeHlsHeight}p`
            : t('auto'))
      : staticLabel || t('auto');

    return { items, selectedId, badge, interactive: items.length > 1, staticLabel };
  }, [activeHlsHeight, availableLevels, currentLevelIdx, currentSource?.quality, currentSourceIndex, preferredCapHeight, qualityAlternatives, t]);

  // ── tell the room when we are loading / stalling ─────────────────────────────
  useEffect(() => {
    const loading = phase === 'preparing' || phase === 'loading';
    const t1 = loading ? window.setTimeout(() => cb.current.onBuffering?.('load', true), 400) : undefined;
    if (!loading) cb.current.onBuffering?.('load', false);
    return () => window.clearTimeout(t1);
  }, [phase, media.id]);
  useEffect(() => {
    const stalled = phase === 'ready' && buffering && playing;
    const t1 = stalled ? window.setTimeout(() => cb.current.onBuffering?.('stall', true), 700) : undefined;
    if (!stalled) cb.current.onBuffering?.('stall', false);
    return () => window.clearTimeout(t1);
  }, [phase, buffering, playing, media.id]);

  // ── actions (user input → callbacks; handle → no callbacks) ────────────────
  const seekTo = useCallback((tt: number) => {
    const x = clamp(tt, 0, Math.max(0, maxSeek()));
    if (mpvActiveRef.current) {
      mpvTimeRef.current = x;
      void desktopBridge.mpvSeek(x);
      setTime(x);
      return;
    }
    const v = videoRef.current!;
    v.currentTime = Math.max(0, x - providerOffsetRef.current);
    setTime(x);
  }, [maxSeek]);

  const userPlay = () => {
    if (mpvActiveRef.current) {
      mpvPausedRef.current = false;
      setPlaying(true);
      void desktopBridge.mpvSetPaused(false);
      onUserPlay?.(mpvTimeRef.current);
      doFlash('play');
      return;
    }
    const v = videoRef.current!;
    v.play().catch(() => {});
    onUserPlay?.(providerOffsetRef.current + v.currentTime);
    doFlash('play');
  };
  const userPause = () => {
    if (mpvActiveRef.current) {
      mpvPausedRef.current = true;
      setPlaying(false);
      void desktopBridge.mpvSetPaused(true);
      onUserPause?.(mpvTimeRef.current);
      doFlash('pause');
      return;
    }
    const v = videoRef.current!;
    v.pause();
    onUserPause?.(providerOffsetRef.current + v.currentTime);
    doFlash('pause');
  };
  const togglePlay = () => {
    if (mpvActiveRef.current) {
      if (mpvPausedRef.current) userPlay();
      else userPause();
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      userPlay();
    } else {
      userPause();
    }
  };
  const userSeek = (tt: number) => {
    const v = videoRef.current;
    if (!mpvActiveRef.current && providerHlsIdRef.current && v) {
      const clampedTarget = clamp(tt, 0, Math.max(0, effDuration()));
      const curOff = providerOffsetRef.current;
      const localEnd = v.seekable.length ? v.seekable.end(v.seekable.length - 1) : 0;
      if (providerSeekableRef.current && providerSeekFnRef.current && (clampedTarget < curOff || clampedTarget > curOff + Math.max(4, localEnd) + 2)) {
        providerSeekFnRef.current(clampedTarget);
        onUserSeek?.(clampedTarget);
        return;
      }
      if (!providerSeekableRef.current && clampedTarget > maxSeek() + 2) {
        const cap = maxSeek();
        const m = Math.floor(cap / 60);
        const s = Math.floor(cap % 60);
        const capStr = `${m}:${String(s).padStart(2, '0')}`;
        setSeekNotice(
          lang === 'ar'
            ? `تم التحميل حتى ${capStr} — هذا السيرفر يدعم التقديم ضمن الجزء المحمّل فقط`
            : `Buffered to ${capStr} — this mirror only streams sequentially`,
        );
        window.clearTimeout(seekNoticeTimerRef.current);
        seekNoticeTimerRef.current = window.setTimeout(() => setSeekNotice(null), 2800);
      }
    }
    const x = clamp(tt, 0, Math.max(0, maxSeek()));
    if (!controlled) seekTo(x);
    onUserSeek?.(x);
  };
  const triggerSeekWithRipple = useCallback((d: number) => {
    const cur = mpvActiveRef.current ? mpvTimeRef.current : (providerOffsetRef.current + (videoRef.current?.currentTime ?? 0));
    if (!mpvActiveRef.current && !videoRef.current) return;
    userSeek(cur + d);
    const dir = d < 0 ? 'back' : 'fwd';

    setSeekRipple((prev) => {
      const accumulated = (prev && prev.dir === dir) ? prev.seconds + Math.abs(d) : Math.abs(d);
      return { dir, seconds: accumulated };
    });

    window.clearTimeout(seekRippleTimer.current);
    seekRippleTimer.current = window.setTimeout(() => {
      setSeekRipple(null);
    }, 750);
  }, [userSeek]);

  const skip = (d: number) => {
    triggerSeekWithRipple(d);
    doFlash(d < 0 ? 'back' : 'fwd');
  };

  // One active skip action at a time: recap → intro → credits.
  const skipSegments = useMemo<SeekMarker[]>(() => {
    if (!skipTimings?.found) return [];
    const list: SeekMarker[] = [];
    for (const kind of ['recap', 'intro', 'outro'] as const) {
      const segment = skipTimings[kind];
      if (segment) list.push({ start: segment.startTime, end: segment.endTime, kind });
    }
    return list;
  }, [skipTimings]);

  const activeSkip = useMemo(
    () => skipSegments.find((segment) => time >= segment.start && time < segment.end) ?? null,
    [skipSegments, time],
  );
  activeSkipRef.current = activeSkip;

  const skipActiveSegment = useCallback(() => {
    if (!activeSkip) return;
    userSeek(activeSkip.kind === 'outro' ? Math.max(0, effDuration() - 0.5) : activeSkip.end + 0.5);
  }, [activeSkip, effDuration]);

  const triggerNextSource = useCallback(() => {
    if (!streamingConfig) return;
    const all = [streamingConfig.source, ...streamingConfig.alternatives].filter(Boolean) as PlaybackSourcePublic[];
    if (all.length <= 1) return;

    if (currentSource) {
      attemptedSources.current.add(sourceKeyOf(currentSource));
    }

    const tried = attemptedSources.current;
    const currentProvider = currentSource?.provider;
    let next = all.find(s => !tried.has(sourceKeyOf(s)) && s.provider !== currentProvider);
    if (!next) next = all.find(s => !tried.has(sourceKeyOf(s)));
    if (!next) {
      tried.clear();
      if (currentSource) tried.add(sourceKeyOf(currentSource));
      next = all.find(s => sourceKeyOf(s) !== (currentSource ? sourceKeyOf(currentSource) : '')) || all[0];
    }

    if (next) {
      tried.add(sourceKeyOf(next));
      const nextIdx = all.indexOf(next);
      const at = mpvActiveRef.current ? mpvTimeRef.current : (providerOffsetRef.current + (videoRef.current?.currentTime ?? 0));
      if (at > 0.5) startRef.current = resumeAt(at, effDuration());
      setFailoverMessage(lang === 'ar' ? 'جاري تجهيز مصدر بديل...' : 'Preparing alternative source...');
      setSourceSelection(nextIdx >= 0 ? nextIdx : 0);
      setRetry(r => r + 1);
    }
  }, [streamingConfig, currentSource]);

  useImperativeHandle(ref, () => ({
    play: async () => {
      if (mpvActiveRef.current) {
        mpvPausedRef.current = false;
        setPlaying(true);
        await desktopBridge.mpvSetPaused(false);
        return;
      }
      const v = videoRef.current;
      if (!v) return;
      try {
        await v.play();
      } catch (err: any) {
        if (err?.name === 'NotAllowedError') {
          // Fallback to muted playback on iframe autoplay restrictions
          v.muted = true;
          setMuted(true);
          try {
            await v.play();
          } catch {
            throw err;
          }
        } else {
          throw err;
        }
      }
      if (v.paused) {
        throw new Error('playback_prevented');
      }
    },
    pause: () => {
      if (mpvActiveRef.current) {
        mpvPausedRef.current = true;
        setPlaying(false);
        void desktopBridge.mpvSetPaused(true);
        return;
      }
      if (videoRef.current) videoRef.current.pause();
    },
    seek: (tt) => {
      seekTo(tt);
    },
    getTime: () => (mpvActiveRef.current ? mpvTimeRef.current : (providerOffsetRef.current + (videoRef.current?.currentTime ?? 0))),
    getDuration: () => effDuration(),
    isPlaying: () => (mpvActiveRef.current ? !mpvPausedRef.current : (!videoRef.current?.paused)),
    setRate: (r) => {
      mpvRateRef.current = r;
      if (mpvActiveRef.current) void desktopBridge.mpvSetRate(r);
      if (videoRef.current) videoRef.current.playbackRate = r;
      const hls = hlsRef.current;
      if (hls && currentLevelIdxRef.current === -1 && hls.levels && hls.levels.length > 1) {
        if (r > 1.35) {
          const sorted = extractSortedLevels(hls.levels);
          const capTarget = sorted.find((l) => (l.height ?? 0) <= (r >= 1.75 ? 720 : 1080));
          if (capTarget) hls.autoLevelCapping = capTarget.id;
        } else if (preferredCapRef.current === null) {
          hls.autoLevelCapping = -1;
        }
      }
    },
    getRate: () => (mpvActiveRef.current ? mpvRateRef.current : (videoRef.current?.playbackRate ?? 1)),
    setAudioTrack: selectAudio,
    setSubtitle: (id) => void selectSubtitle(id),
  }), [seekTo, selectAudio, selectSubtitle]);

  const setVol = (x: number) => {
    const clamped = clamp(x, 0, 1);
    const isMuted = x <= 0;
    if (mpvActiveRef.current) {
      setVolume(clamped);
      setMuted(isMuted);
      void desktopBridge.mpvSetVolume(clamped);
      void desktopBridge.mpvSetMuted(isMuted);
      put('umbra:vol', String(clamped));
      return;
    }
    const v = videoRef.current!;
    v.volume = clamped;
    v.muted = isMuted;
    put('umbra:vol', String(v.volume));
  };
  const toggleMute = () => {
    if (mpvActiveRef.current) {
      const nextMuted = !mutedRef.current;
      const nextVol = !nextMuted && volRef.current === 0 ? 0.5 : volRef.current;
      setMuted(nextMuted);
      setVolume(nextVol);
      void desktopBridge.mpvSetMuted(nextMuted);
      if (nextVol !== volRef.current) {
        void desktopBridge.mpvSetVolume(nextVol);
        put('umbra:vol', String(nextVol));
      }
      return;
    }
    const v = videoRef.current!;
    v.muted = !v.muted;
    if (!v.muted && v.volume === 0) v.volume = 0.5;
  };

  const nativePlayerFullscreen = isDesktop() && !theatreMode && !embedded;

  const toggleFs = useCallback(() => {
    if (nativePlayerFullscreen) {
      const next = !fs;
      setFs(next);
      if (next) void screenManager.enterVideoFullscreen();
      else void screenManager.exitVideoFullscreen();
      // The top-level Tauri window owns fullscreen so the native mpv surface
      // stays aligned below it. WebView2 DOM fullscreen is unreliable here.
      void desktopBridge.setPlayerFullscreen(next);
      return;
    }
    const el = rootRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else (el.requestFullscreen?.() ?? Promise.reject()).catch(() => el.webkitRequestFullscreen?.());
  }, [fs, nativePlayerFullscreen]);

  useEffect(() => {
    if (nativePlayerFullscreen) return;
    const on = () => {
      const isFullscreen = !!document.fullscreenElement;
      setFs(isFullscreen);
      if (isFullscreen) {
        void screenManager.enterVideoFullscreen();
      } else {
        void screenManager.exitVideoFullscreen();
      }
    };
    document.addEventListener('fullscreenchange', on);
    return () => {
      document.removeEventListener('fullscreenchange', on);
      void screenManager.exitVideoFullscreen();
      void screenManager.setKeepAwake(false);
    };
  }, [nativePlayerFullscreen]);

  // Always leave native fullscreen when the player unmounts (back navigation,
  // source switch, room close) so the main window is never stuck borderless.
  useEffect(() => {
    if (!nativePlayerFullscreen) return;
    return () => {
      void desktopBridge.setPlayerFullscreen(false);
      void screenManager.exitVideoFullscreen();
    };
  }, [nativePlayerFullscreen]);

  // Mini player (tray or titlebar) exits native fullscreen on its own. If the
  // React state still says "fullscreen", the toolbar button inverts and looks
  // broken, so mirror the exit here.
  useEffect(() => {
    if (!nativePlayerFullscreen) return;
    return desktopBridge.subscribeMiniPlayer((active) => {
      if (!active) return;
      setFs(false);
      void screenManager.exitVideoFullscreen();
    });
  }, [nativePlayerFullscreen]);

  // Back button handling during fullscreen or playing
  useEffect(() => {
    return registerBackHandler(() => {
      if (nativePlayerFullscreen) {
        if (fs) {
          toggleFs();
          return true;
        }
        return false;
      }
      if (document.fullscreenElement) {
        void document.exitFullscreen();
        return true;
      }
      return false;
    });
  }, [fs, nativePlayerFullscreen, toggleFs]);

  // Screen keep-awake while playing
  useEffect(() => {
    void screenManager.setKeepAwake(playing);
    return () => {
      void screenManager.setKeepAwake(false);
    };
  }, [playing]);

  // ── Desktop Cinema Enhancer (Windows-only native libmpv GPU pipeline) ──────
  useEffect(() => {
    if (!isWindowsDesktop()) return;
    return desktopBridge.subscribeEnhancer((next) => {
      setEnhancerConfig(next);
    });
  }, []);

  const updateEnhancerConfig = useCallback((next: DesktopEnhancerSettings) => {
    if (!isWindowsDesktop()) return;
    setEnhancerConfig(next);
    desktopBridge.setEnhancerSettings(next, true);
  }, []);

  useEffect(() => {
    if (!mpvActive || !isWindowsDesktop()) return;
    // Slider drags and preset clicks can fire several updates per second. Debounce
    // so mpv only reconfigures the VO once the value settles.
    const id = window.setTimeout(() => {
      void desktopBridge.mpvApplyEnhancer(enhancerConfig);
    }, 180);
    return () => window.clearTimeout(id);
  }, [mpvActive, enhancerConfig]);

  useEffect(() => {
    setLogoFailed(false);
    setSubDrawerTab('tracks');
  }, [media.id, media.logoUrl]);

  useEffect(() => {
    if (!subId) setSubDrawerTab('tracks');
  }, [subId]);

  // ── auto-hiding controls ───────────────────────────────────────────────────
  const poke = useCallback(() => {
    const now = performance.now();
    if (uiVisibleRef.current && now - lastPokeAtRef.current < 250) return;
    lastPokeAtRef.current = now;
    if (!uiVisibleRef.current) setUiVisible(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setUiVisible(false), 3200);
  }, []);
  useEffect(() => {
    if (!playing || menu || subDrawerOpen) { window.clearTimeout(hideTimer.current); setUiVisible(true); }
    else poke();
    return () => window.clearTimeout(hideTimer.current);
  }, [playing, menu, subDrawerOpen, poke]);

  // ── keyboard ───────────────────────────────────────────────────────────────
  // The listener is registered rarely; it must always call the LATEST actions (their closures
  // depend on room permissions / state), otherwise a guest who was just granted control keeps
  // hitting the stale "not allowed" version.
  const act = useRef({ togglePlay, skip, skipActiveSegment, setVol, toggleMute });
  act.current = { togglePlay, skip, skipActiveSegment, setVol, toggleMute };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const v = videoRef.current!;
      const k = e.key.toLowerCase();
      let handled = true;

      // Handle active countdown shortcuts
      if (countdownRef.current !== null) {
        if (k === 'enter') {
          e.preventDefault();
          setCountdown(null);
          cb.current.onNext();
          return;
        }
        if (k === 'escape') {
          e.preventDefault();
          dismissedCountdown.current = true;
          setCountdown(null);
          return;
        }
      }

      if (k === 'escape' && menu) {
        e.preventDefault();
        setMenu(null);
        return;
      }

      if (k === 'escape' && fs) {
        e.preventDefault();
        toggleFs();
        return;
      }

      if (k === ' ' || k === 'k') act.current.togglePlay();
      else if (k === 'arrowleft' || k === 'j') act.current.skip(-10);
      else if (k === 'arrowright' || k === 'l') act.current.skip(10);
      else if (k === 's' || k === 'س') act.current.skipActiveSegment();
      else if (k === 'arrowup') act.current.setVol(volRef.current + 0.1);
      else if (k === 'arrowdown') act.current.setVol(volRef.current - 0.1);
      else if (k === 'm') act.current.toggleMute();
      else if (k === 'f') toggleFs();
      else if (k === 'p') void togglePip();
      else if (k === 'n' && hasNext) cb.current.onNext();
      else if (k === 'c' && allSubtitles.length) void selectSubtitle(subId ? null : allSubtitles[0].id);
      else if (k === '[' || k === 'z' || k === '{') {
        if (subId && subId !== 'off') {
          const step = k === '{' ? -0.1 : -0.5;
          const next = Math.round((subOffset + step) * 100) / 100;
          applySyncState(next, subDrift);
          showToast(
            lang === 'ar'
              ? `تأخير الترجمة: ${next > 0 ? '+' : ''}${next.toFixed(1)} ثانية`
              : `Subtitle delay: ${next > 0 ? '+' : ''}${next.toFixed(1)}s`,
            'info'
          );
        }
      }
      else if (k === ']' || k === 'x' || k === '}') {
        if (subId && subId !== 'off') {
          const step = k === '}' ? 0.1 : 0.5;
          const next = Math.round((subOffset + step) * 100) / 100;
          applySyncState(next, subDrift);
          showToast(
            lang === 'ar'
              ? `تقديم الترجمة: ${next > 0 ? '+' : ''}${next.toFixed(1)} ثانية`
              : `Subtitle advance: ${next > 0 ? '+' : ''}${next.toFixed(1)}s`,
            'info'
          );
        }
      }
      else handled = false;
      if (handled) { e.preventDefault(); poke(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controlled, hasNext, menu, subId, subOffset, subDrift, allSubtitles, toggleFs, poke, selectSubtitle, applySyncState, lang, showToast]);

  // Desktop global Windows hardware media keys (Play/Pause, Next, Previous)
  useEffect(() => {
    if (!isDesktop()) return;
    const offPlay = desktopBridge.onMpvEvent('media://play-pause', () => {
      act.current.togglePlay();
      poke();
    });
    const offNext = desktopBridge.onMpvEvent('media://next', () => {
      if (hasNext && (!controlled || canControl)) cb.current.onNext();
      else act.current.skip(10);
      poke();
    });
    const offPrev = desktopBridge.onMpvEvent('media://prev', () => {
      act.current.skip(-10);
      poke();
    });
    return () => {
      offPlay();
      offNext();
      offPrev();
    };
  }, [hasNext, controlled, canControl, poke]);

  // ── surface gestures: click = play/pause (tap = toggle UI on touch), double-click = skip/fullscreen ──
  const onSurfaceClick = () => {
    if (menu) return setMenu(null);
    if (controlled && !canControl) {
      poke();
      return;
    }
    window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(() => {
      if (pointerType.current === 'touch') setUiVisible((x) => (x && playing ? false : true));
      else togglePlay();
    }, 230);
  };
  const onSurfaceDouble = (e: React.MouseEvent<HTMLDivElement>) => {
    if (controlled && !canControl) {
      toggleFs();
      return;
    }
    window.clearTimeout(clickTimer.current);
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (x < 0.35) triggerSeekWithRipple(-10);
    else if (x > 0.65) triggerSeekWithRipple(10);
    else toggleFs();
  };

  // ── render ─────────────────────────────────────────────────────────────────
  const volLevel: 0 | 1 | 2 = muted || volume === 0 ? 0 : volume < 0.5 ? 1 : 2;
  const showUi = uiVisible || !playing || phase !== 'ready';
  const multiAudio = effectiveAudioTracks.length > 1;
  const iconFlip = 'rtl:-scale-x-100';
  const errorHint = errorCode === 'media_not_ready' ? 'mediaNotReady'
    : errorCode === 'media_tools_missing' ? 'mediaToolsMissing'
      : errorCode === 'media_probe_failed' ? 'mediaProbeFailed'
        : errorCode === 'ffmpeg_missing' ? 'ffmpegMissing'
          : errorCode === 'ffmpeg_failed' ? 'ffmpegFailed'
            : 'playbackErrorHint';

  const showTopMeta = !hideInlineHeader || fs;
  const sourceMenuInteractive = allSources.length > 1 || isDesktop();
  const showSubtitlesButton = allSubtitles.length > 0 || !!media.tmdbId;

  return (
    <div
      ref={rootRef}
      onPointerMove={poke}
      onPointerDown={(e) => { pointerType.current = e.pointerType; poke(); }}
      className={`@container ${theatreMode || embedded ? 'relative size-full' : 'fixed inset-0'} select-none overflow-hidden ${mpvActive ? 'bg-transparent' : 'bg-black'} text-bone ${!showUi ? 'cursor-none' : ''}`}
    >
      {controlled && !canControl && (
        <div
          className="absolute inset-0 z-10 cursor-default"
          onClick={(e) => {
            e.stopPropagation();
            onDisabledControlClick?.();
          }}
        />
      )}
      <video ref={videoRef} playsInline preload="auto" poster={u(media.stillUrl)} className={`absolute inset-0 size-full bg-black object-contain ${mpvActive ? 'opacity-0 pointer-events-none' : 'transform-gpu'}`} />

      {/* gesture surface */}
      <div className="absolute inset-0" onClick={onSurfaceClick} onDoubleClick={onSurfaceDouble} />

      <SubtitleOverlay
        video={videoRef.current}
        currentTime={mpvActive ? time : undefined}
        paused={!playing || buffering}
        playbackRate={mpvActive ? mpvRateRef.current : (videoRef.current?.playbackRate ?? 1)}
        cues={cues}
        offset={subOffset}
        driftRate={subDrift}
        subStyle={subStyle}
        raised={showUi}
      />

      {/* top bar */}
      <div className={`pointer-events-none absolute inset-x-0 top-0 ${menu === 'source' || pendingSwitch ? 'z-40' : 'z-20'} flex items-center gap-3.5 bg-gradient-to-b from-black/80 via-black/35 to-transparent px-[max(1rem,2.5cqw)] pb-12 pt-[max(0.85rem,2.2cqh)] transition-opacity duration-200 ${showUi || pendingSwitch ? 'opacity-100' : 'opacity-0'}`}>
        {showTopMeta && (
          <>
            <button
              type="button"
              onClick={onBack}
              aria-label={t('back')}
              className={`pointer-events-auto inline-flex size-9.5 sm:size-10 shrink-0 items-center justify-center rounded-full border border-white/12 bg-coal/88 text-bone/90 transition hover:border-white/25 hover:bg-white/14 hover:text-white active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt ${showUi ? '' : 'invisible'}`}
            >
              <ArrowLeft className={`size-4.5 sm:size-5 ${iconFlip}`} />
            </button>
            <div className="min-w-0 flex-1">
              {media.logoUrl && !logoFailed ? (
                <div className="flex flex-col items-start gap-1">
                  <img
                    src={u(media.logoUrl)}
                    alt={title}
                    onError={() => setLogoFailed(true)}
                    className="h-[clamp(1.65rem,3.6cqh,2.75rem)] w-auto max-w-[min(15.5rem,45cqw)] object-contain object-start select-none drop-shadow-[0_2px_14px_rgba(0,0,0,0.9)]"
                  />
                  {subtitle && (
                    <p dir="auto" className="max-w-[min(32rem,60cqw)] truncate text-xs font-medium text-bone/80 drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)]">
                      {subtitle}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <p dir="auto" className="truncate font-sans text-[clamp(0.95rem,1.8cqw,1.25rem)] font-semibold tracking-[-0.015em] text-bone drop-shadow-[0_1px_8px_rgba(0,0,0,0.85)]">
                    {title}
                  </p>
                  {subtitle && (
                    <p dir="auto" className="mt-0.5 truncate text-xs font-medium text-dust drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)]">
                      {subtitle}
                    </p>
                  )}
                </>
              )}
            </div>
          </>
        )}
        {currentSource && (
          <div className="pointer-events-auto ms-auto flex items-center">
            <div className="relative">
              {pendingSwitch ? (
                pendingSwitch.status === 'sniffing' ? (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="relative flex h-9 items-center overflow-hidden rounded-full border border-white/20 bg-coal/92 text-xs font-medium text-bone shadow-[0_12px_32px_-8px_rgba(0,0,0,0.88)] backdrop-blur-md animate-fade"
                  >
                    <div
                      className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-white/[0.06] to-transparent animate-shimmer"
                      style={{ backgroundSize: '200% 100%' }}
                    />
                    <div className="relative flex items-center gap-2 ps-3.5 pe-2.5">
                      <Spinner className="size-3.5 shrink-0 text-gilt" />
                      <span className="truncate max-w-[11rem]">
                        {lang === 'ar' ? `جاري فحص ${pendingSwitch.provider}…` : `Checking ${pendingSwitch.provider}…`}
                      </span>
                    </div>
                    <span className="h-4 w-px bg-white/15" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={cancelPendingSwitch}
                      aria-label={t('cancel')}
                      title={t('cancel')}
                      className="relative flex h-9 w-8 items-center justify-center text-dust transition hover:bg-white/12 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                    >
                      <Close className="size-3.5" />
                    </button>
                  </div>
                ) : (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="relative flex h-9 items-center overflow-hidden rounded-full border border-gilt/65 bg-coal/95 text-xs font-semibold text-bone shadow-[0_14px_36px_-8px_rgba(0,0,0,0.92)] backdrop-blur-md animate-fade"
                  >
                    <button
                      type="button"
                      onClick={commitPendingSwitch}
                      className="flex h-full items-center gap-2 ps-3.5 pe-2.5 transition hover:bg-gilt/12 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                      title={lang === 'ar' ? `اضغط للتبديل إلى ${pendingSwitch.provider}` : `Click to switch to ${pendingSwitch.provider}`}
                    >
                      <span className="size-2 shrink-0 rounded-full bg-gilt shadow-[0_0_8px_rgba(212,175,106,0.8)]" />
                      <span className="truncate max-w-[10.5rem]">
                        {lang === 'ar' ? `نقل إلى ${pendingSwitch.provider}` : `Switch to ${pendingSwitch.provider}`}
                      </span>
                      {pendingSwitch.quality && (
                        <span className="hidden sm:inline font-mono text-[10px] font-medium text-dust">
                          {pendingSwitch.quality}
                        </span>
                      )}
                      <span className="rounded-full bg-gilt/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-gilt">
                        {pendingSwitch.secondsLeft}s
                      </span>
                    </button>
                    <span className="h-4 w-px bg-white/15" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={cancelPendingSwitch}
                      aria-label={t('cancel')}
                      title={t('cancel')}
                      className="flex h-9 w-8 items-center justify-center text-dust transition hover:bg-blood/25 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                    >
                      <Close className="size-3.5" />
                    </button>
                    <div
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-gilt/90 transition-[width] duration-1000 linear"
                      style={{ width: `${Math.max(0, Math.min(100, (pendingSwitch.secondsLeft / 15) * 100))}%` }}
                    />
                  </div>
                )
              ) : sourceMenuInteractive ? (
                <button
                  type="button"
                  onClick={() => setMenu(menu === 'source' ? null : 'source')}
                  aria-expanded={menu === 'source'}
                  aria-haspopup="menu"
                  className="flex h-9 items-center gap-2 rounded-full border border-white/12 bg-coal/88 px-3.5 text-xs font-medium text-bone transition hover:border-white/25 hover:bg-white/14 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                  title={lang === 'ar' ? 'تغيير مزود البث' : 'Switch provider'}
                >
                  <Tv className="size-3.5 shrink-0 text-gilt/90" />
                  <span className="truncate max-w-[10rem]">{cleanProviderLabel(currentSource.provider)}</span>
                  {currentSource.quality && (
                    <span className="font-mono text-[10.5px] font-medium tabular-nums text-gilt/90">{currentSource.quality}</span>
                  )}
                  <ChevronDown className="size-3.5 shrink-0 text-dust/80" />
                </button>
              ) : (
                <span className="inline-flex h-8.5 items-center gap-2 rounded-full border border-white/10 bg-coal/85 px-3 text-xs font-medium text-dust">
                  <Tv className="size-3.5 shrink-0 text-dust/75" />
                  <span className="text-bone/90">{cleanProviderLabel(currentSource.provider)}</span>
                  {currentSource.quality && <span className="font-mono text-[10.5px] tabular-nums text-dust">{currentSource.quality}</span>}
                </span>
              )}
              {menu === 'source' && sourceMenuInteractive && !pendingSwitch && (
                <Menu
                  title={t('source')}
                  placement="top"
                  selected={String(currentSourceIndex)}
                  onSelect={(id) => selectSource(Number(id))}
                  items={allSources.map((s, idx) => ({
                    id: String(idx),
                    label: cleanProviderLabel(s.provider),
                    hint: s.quality || undefined,
                  }))}
                  footer={
                    isDesktop() ? (
                      <div className="mt-1.5 border-t border-white/10 pt-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            setMenu(null);
                            const streamUrl = u(currentSource.url) || currentSource.url;
                            const ok = await desktopBridge.launchExternalPlayer(
                              streamUrl,
                              title,
                              desktopBridge.getExternalPlayerPath() || undefined,
                            );
                            if (!ok) {
                              showToast(
                                lang === 'ar'
                                  ? 'تعذر فتح المشغل الخارجي — حدد مسار mpv أو vlc في الإعدادات'
                                  : 'Could not launch external player — set mpv/vlc path in Settings',
                              );
                            }
                          }}
                          className="flex w-full items-center justify-center rounded-lg px-3 py-2 text-xs font-medium text-gilt transition-colors hover:bg-gilt/12"
                        >
                          {lang === 'ar' ? 'تشغيل في مشغل خارجي (mpv / VLC)' : 'Open in External Player (mpv / VLC)'}
                        </button>
                      </div>
                    ) : undefined
                  }
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* center transient indicators (never block paused frames permanently) */}
      {flash && (
        <div key={flash.n} className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center animate-fade" onAnimationEnd={() => setFlash(null)}>
          <div className="flex size-16 items-center justify-center rounded-full border border-white/12 bg-coal/90 shadow-[0_12px_32px_rgba(0,0,0,0.75)]">
            {flash.kind === 'play' && <Play className={`size-7 ${iconFlip}`} />}
            {flash.kind === 'pause' && <Pause className="size-7" />}
            {flash.kind === 'back' && <Skip dir="back" className="size-8" />}
            {flash.kind === 'fwd' && <Skip dir="fwd" className="size-8" />}
          </div>
        </div>
      )}
      {phase === 'ready' && buffering && playing && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"><Spinner className="size-12 text-bone/85" /></div>
      )}

      {/* preparing / error */}
      {(phase === 'preparing' || phase === 'loading') && (
        streamingLoading && !failoverMessage ? (
          <aside
            aria-live="polite"
            className="pointer-events-none absolute bottom-[max(5.5rem,13cqh)] end-[max(1rem,2.5cqw)] z-20 w-[min(21rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-white/14 bg-coal/92 p-3.5 shadow-[0_18px_46px_-12px_rgba(0,0,0,0.9)] backdrop-blur-xl animate-toast-in"
          >
            <div className="flex items-center gap-3">
              <Spinner className="size-4.5 shrink-0 text-blood-hot" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-bone">
                  {t('nativeStreamLoading')}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-dust">
                  {t('nativeStreamLoadingHint')}
                </p>
              </div>
            </div>
            <div className="mt-2.5 h-[2px] w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full w-1/2 rounded-full bg-gradient-to-r from-blood/40 via-blood-hot to-gilt/70 animate-shimmer"
                style={{ backgroundSize: '200% 100%' }}
              />
            </div>
          </aside>
        ) : (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3.5 bg-ink/85 px-6 text-center">
            <Spinner className="size-10 text-bone/90" />
            <p className="text-base sm:text-lg font-semibold tracking-tight text-bone">
              {failoverMessage || t('preparing')}
            </p>
            {phase === 'preparing' && !failoverMessage && (
              <>
                <div className="h-[2px] w-52 overflow-hidden rounded-full bg-white/12">
                  <div
                    className="h-full bg-blood-hot transition-[width] duration-700"
                    style={{ width: `${Math.max(15, prep * 100)}%` }}
                  />
                </div>
                <p className="max-w-sm text-xs text-dust">
                  {t('preparingHint')}
                </p>
              </>
            )}
          </div>
        )
      )}
      {phase === 'error' && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-ink/92 px-6 text-center">
          <p className="text-xl font-semibold text-bone">{t('playbackError')}</p>
          <p className="max-w-sm text-xs sm:text-sm text-dust">{t(errorHint)}</p>
          <div className="mt-3 flex gap-2.5">
            <button type="button" onClick={() => setRetry((r) => r + 1)} className="rounded-lg bg-blood px-5 py-2 text-sm font-semibold text-bone transition hover:bg-blood-hot focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt">{t('retry')}</button>
            <button type="button" onClick={onBack} className="rounded-lg border border-white/15 bg-white/5 px-5 py-2 text-sm font-medium text-bone/90 transition hover:bg-white/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt">{t('back')}</button>
          </div>
        </div>
      )}

      {holdLabel && (
        <div className="pointer-events-none absolute inset-x-0 top-[max(4.5rem,9cqh)] z-20 flex justify-center">
          <div className="flex items-center gap-2.5 rounded-full border border-white/15 bg-coal px-4 py-2 text-sm">
            <Spinner className="size-4 text-bone" />
            <span>{holdLabel}</span>
          </div>
        </div>
      )}

      {/* Netflix-style Quick Seek Ripple Feedback */}
      {seekRipple && (
        <div
          className={`pointer-events-none absolute inset-y-0 z-30 flex w-1/3 items-center justify-center transition-opacity duration-200 ${
            seekRipple.dir === 'back' ? 'start-0' : 'end-0'
          }`}
        >
          <div className="flex flex-col items-center justify-center gap-2 rounded-full bg-black/85 p-6 border border-white/15 shadow-[0_12px_36px_rgba(0,0,0,0.85)] animate-fade">
            <div className="relative flex items-center justify-center">
              <svg
                className={`size-12 text-bone ${seekRipple.dir === 'back' ? '-scale-x-100' : ''}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 12A9 9 0 1 1 12 3a9 9 0 0 1 8.5 6" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
              <span className="absolute font-mono text-[0.7rem] font-black text-bone">
                {seekRipple.seconds}
              </span>
            </div>
            <span className="font-mono text-xs font-bold text-bone">
              {seekRipple.dir === 'back' ? `-${seekRipple.seconds}s` : `+${seekRipple.seconds}s`}
            </span>
          </div>
        </div>
      )}

      {/* Up Next — slim docked bar */}
      {countdown !== null && !menu && hasNext && (
        <aside
          role="dialog"
          aria-label={t('nextEpisode')}
          className="absolute bottom-20 end-[max(1rem,2.5cqw)] z-40 flex items-center gap-3 rounded-xl border border-white/12 bg-coal/95 p-2.5 ps-3.5 shadow-[0_18px_44px_rgba(0,0,0,0.88)] max-w-[min(25rem,calc(100vw-2rem))] animate-fade"
        >
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-medium text-dust">
              {t('nextIn', { n: countdown })}
            </p>
            <p className="mt-0.5 truncate text-xs sm:text-sm font-semibold text-bone" dir="auto">
              {subtitle || title}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setCountdown(null);
              onNext();
            }}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blood px-3.5 py-2 text-xs font-semibold text-bone transition-colors hover:bg-blood-hot active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
          >
            <Play className={`size-3.5 fill-current ${iconFlip}`} />
            <span>{t('playNow')}</span>
          </button>
          <button
            type="button"
            aria-label={t('cancel')}
            title={t('cancel')}
            onClick={() => {
              dismissedCountdown.current = true;
              setCountdown(null);
            }}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-dust transition-colors hover:bg-white/10 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
          >
            <Close className="size-4" />
          </button>
        </aside>
      )}

      {/* Skip recap / intro / credits — floating action pill */}
      {activeSkip && !menu && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            skipActiveSegment();
          }}
          className="group absolute bottom-[max(6rem,14cqh)] end-[max(1rem,2.5cqw)] z-40 flex items-center gap-2 rounded-xl border border-white/22 bg-coal/94 px-4 py-2 text-xs sm:text-sm font-semibold text-bone shadow-[0_12px_32px_rgba(0,0,0,0.85)] transition-all duration-150 hover:border-white hover:bg-bone hover:text-ink active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
        >
          <Skip dir="fwd" className="size-4 rtl:rotate-180 transition-transform duration-150 group-hover:translate-x-0.5 rtl:group-hover:-translate-x-0.5" />
          <span>
            {activeSkip.kind === 'recap' ? t('skipRecap') : activeSkip.kind === 'intro' ? t('skipIntro') : t('skipCredits')}
          </span>
          <kbd className="hidden sm:inline-block rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-bone/90 group-hover:bg-black/15 group-hover:text-ink">
            S
          </kbd>
        </button>
      )}

      {/* Seek capability hint for sequential-only direct mirrors */}
      {seekNotice && (
        <div className="pointer-events-none absolute bottom-[max(5.5rem,13cqh)] inset-x-0 z-30 flex justify-center px-4">
          <div className="rounded-lg border border-white/14 bg-coal/95 px-3.5 py-1.5 text-xs font-medium text-bone/95 shadow-[0_8px_24px_rgba(0,0,0,0.75)]">
            {seekNotice}
          </div>
        </div>
      )}

      {/* bottom controls */}
      <div className={`pointer-events-none absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/92 via-black/55 to-transparent px-[max(0.75rem,2cqw)] pb-[max(0.75rem,1.8cqh)] pt-14 transition-opacity duration-200 ${showUi ? 'opacity-100' : 'opacity-0'}`}>
        <div className={showUi ? 'pointer-events-auto' : 'pointer-events-none'}>
          <SeekBar
            time={time}
            duration={duration}
            buffered={bufEnd}
            sprite={media.sprite}
            markers={skipSegments}
            onSeek={userSeek}
            label={t('seek')}
            disabled={controlled && !canControl}
            onDisabledClick={onDisabledControlClick}
          />
          <div className="mt-1.5 flex items-center gap-1 sm:gap-1.5" dir="ltr">
            <ControlButton label={playing ? t('pause') : t('play')} onClick={togglePlay} disabled={controlled && !canControl} onDisabledClick={onDisabledControlClick}>
              {playing ? <Pause className="size-5" /> : <Play className="size-5" />}
            </ControlButton>
            <ControlButton label={t('skipBack')} onClick={() => skip(-10)} className="@max-md:hidden" disabled={controlled && !canControl} onDisabledClick={onDisabledControlClick}><Skip dir="back" className="size-4.5 sm:size-5" /></ControlButton>
            <ControlButton label={t('skipForward')} onClick={() => skip(10)} className="@max-md:hidden" disabled={controlled && !canControl} onDisabledClick={onDisabledControlClick}><Skip dir="fwd" className="size-4.5 sm:size-5" /></ControlButton>

            <div className="group/vol flex items-center gap-1.5">
              <ControlButton label={muted ? t('unmute') : t('mute')} onClick={toggleMute}><Volume level={volLevel} className="size-5" /></ControlButton>
              <input
                type="range" min={0} max={1} step={0.02} value={muted ? 0 : volume} aria-label={muted ? t('unmute') : t('mute')}
                onChange={(e) => setVol(Number(e.target.value))} onClick={(e) => e.stopPropagation()}
                className="max-sm:hidden h-[3px] w-14 cursor-pointer appearance-none rounded-full bg-white/25 opacity-65 transition-opacity duration-150 hover:opacity-100 focus-visible:opacity-100 [&::-webkit-slider-thumb]:size-2.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-bone [&::-webkit-slider-thumb]:shadow-sm [&::-moz-range-thumb]:size-2.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-bone"
              />
            </div>

            <span className="ms-1.5 shrink-0 whitespace-nowrap font-mono text-xs tabular-nums text-bone/90 select-none">
              {fmtTime(time)} <span className="text-dust/80">/ {fmtTime(duration)}</span>
            </span>

            {controlled && !canControl && (
              <span className="ms-2 inline-flex items-center gap-1 rounded-lg border border-white/12 bg-coal/80 px-2 py-0.5 text-[11px] font-medium text-dust" title={t('hostPlaybackLocked')}>
                <Lock className="size-3" />
                <span className="@max-sm:hidden">{t('hostControlOnly')}</span>
              </span>
            )}

            <div className="ms-auto flex items-center gap-0.5 sm:gap-1">
              {extraControls}
              {hasNext && (
                <ControlButton label={t('nextEpisode')} onClick={onNext}><Next className="size-5" /></ControlButton>
              )}
              {effectiveAudioTracks.length > 1 && (
                <div className="relative">
                  <ControlButton
                    label={t('audio')}
                    active={menu === 'audio'}
                    onClick={() => setMenu(menu === 'audio' ? null : 'audio')}
                  >
                    <AudioTracks className="size-5" />
                  </ControlButton>
                  {menu === 'audio' && (
                    <Menu
                      title={t('audio')}
                      selected={String(audioIdx)}
                      onSelect={(id) => selectAudio(Number(id))}
                      items={effectiveAudioTracks.map((a) => ({
                        id: String(a.id),
                        label: a.label,
                        hint: a.channels && a.channels > 2 ? `${a.channels}.0` : undefined,
                      }))}
                    />
                  )}
                </div>
              )}
              {isWindowsDesktop() && (
                <div className="relative">
                  <ControlButton
                    label={lang === 'ar' ? 'محسّن السينما' : 'Cinema Enhancer'}
                    active={menu === 'enhancer'}
                    indicator={enhancerConfig.enabled}
                    onClick={() => setMenu(menu === 'enhancer' ? null : 'enhancer')}
                    className={enhancerConfig.enabled ? 'text-gilt hover:text-gilt' : ''}
                  >
                    <Sparkles className="size-4.5 shrink-0" />
                  </ControlButton>
                  {menu === 'enhancer' && (
                    <EnhancerMenu
                      lang={lang}
                      config={enhancerConfig}
                      onChange={updateEnhancerConfig}
                      onOpenSettings={() => {
                        setMenu(null);
                        go.settings();
                      }}
                      onOptimize={() => {
                        setMenu(null);
                        window.location.hash = '#/settings?calibrate=1';
                      }}
                    />
                  )}
                </div>
              )}
              {qualityMenuData.interactive && (
                <div className="relative">
                  <ControlButton
                    label={`${t('quality')} (${qualityMenuData.badge})`}
                    active={menu === 'quality'}
                    onClick={() => setMenu(menu === 'quality' ? null : 'quality')}
                    wide
                  >
                    <Sliders className="size-4 shrink-0" />
                    <span className="font-mono text-[11px] font-medium tabular-nums tracking-tight whitespace-nowrap">{qualityMenuData.badge}</span>
                  </ControlButton>
                  {menu === 'quality' && (
                    <Menu
                      title={t('quality')}
                      selected={qualityMenuData.selectedId}
                      onSelect={selectQualityOption}
                      items={qualityMenuData.items}
                    />
                  )}
                </div>
              )}
              {showSubtitlesButton && (
                <div className="relative">
                  <ControlButton
                    label={t('subtitles')}
                    active={subDrawerOpen}
                    indicator={!!subId}
                    onClick={() => {
                      setMenu(null);
                      setSubDrawerTab('tracks');
                      setSubDrawerOpen((v) => !v);
                    }}
                  >
                    <Subtitles className="size-5" />
                  </ControlButton>
                </div>
              )}
              {pipSupported && (
                <ControlButton label={t('pip')} onClick={togglePip} active={isPip}>
                  <Pip className="size-5" />
                </ControlButton>
              )}
              <ControlButton label={fs ? t('exitFullscreen') : t('fullscreen')} onClick={toggleFs}>
                {fs ? <ExitFullscreen className="size-5" /> : <Fullscreen className="size-5" />}
              </ControlButton>
            </div>
          </div>
        </div>
      </div>
      {overlay}
      
      {/* Toast Notifications */}
      <ToastContainer toasts={toasts} onRemove={removeToast} />

      {/* Non-Blocking Subtitle & Adaptive Sync Side Drawer */}
      <SubtitleDrawer
        open={subDrawerOpen}
        lang={lang === 'ar' ? 'ar' : 'en'}
        onClose={() => setSubDrawerOpen(false)}
        subId={subId}
        allSubtitles={allSubtitles as any}
        onSelectTrack={(id) => selectSubtitle(id)}
        tmdbId={media.tmdbId}
        mediaKind={media.kind === 'movie' ? 'movie' : 'tv'}
        season={media.season}
        episode={media.episode}
        releaseHint={currentSource?.quality ? `${currentSource.provider || ''} ${currentSource.quality}`.trim() : currentSource?.provider}
        onSelectExternal={handleExternalSubtitleSelect}
        cues={cues}
        subOffset={subOffset}
        subDrift={subDrift}
        onApplySync={(nextOffset, nextDrift) => applySyncState(nextOffset, nextDrift)}
        getLiveTime={() => (mpvActive ? mpvTimeRef.current : (videoRef.current?.currentTime ?? time))}
        streamUrl={activeStreamUrlRef.current}
        mediaId={media.id}
        activeVttText={(() => {
          const tr = allSubtitles.find((s: any) => s.id === subId);
          return tr ? (rawVttCache.current.get(tr.url) ?? null) : null;
        })()}
        activeSubUrl={activeSubUrlRef.current}
        videoEl={videoRef.current}
        mpvActive={mpvActive}
        providerBias={loadProviderSyncBias(media.tmdbId, currentSource?.provider)}
        providerName={currentSource?.provider}
        onNotify={(msg, tone) => showToast(msg, tone || 'info')}
        subStyle={subStyle}
        onChangeStyle={(next) => {
          setSubStyle(next);
          saveSubtitleStyle(next);
        }}
        initialTab={subDrawerTab}
      />
    </div>
  );
});
