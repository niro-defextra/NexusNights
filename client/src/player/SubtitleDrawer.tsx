import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Check, Close, Search } from '../components/Icons';
import {
  computeSnapOffset,
  computeTwoPointSync,
  cuePlainText,
  DRIFT_PRESETS,
  evaluateCueTime,
  getSurroundingCues,
  type Cue,
  type ProviderSyncBias,
  type SubtitleStyle,
  type SyncAnchorPoint,
} from './vtt';
import { captureAndAlignLiveSpeech } from './liveAudioSync';

export interface LoadedSubtitleTrack {
  id: string;
  lang: string;
  label: string;
  source?: string;
  forced?: boolean;
  url: string;
}

interface SearchSubItem {
  id: string;
  language: string;
  languageName: string;
  fileName: string;
  downloadCount: number;
  rating: number;
  hearingImpaired: boolean;
  movieHashMatch: boolean;
  fps?: number;
  syncScore?: number;
  releaseType?: string;
  aiTranslated?: boolean;
  machineTranslated?: boolean;
  trusted?: boolean;
  provider?: string;
}

interface Props {
  open: boolean;
  lang: 'en' | 'ar';
  onClose: () => void;
  // Loaded tracks
  subId: string | null;
  allSubtitles: LoadedSubtitleTrack[];
  onSelectTrack: (id: string | null) => Promise<void> | void;
  // Online search
  tmdbId?: number | null;
  mediaKind: 'movie' | 'tv';
  season?: number | null;
  episode?: number | null;
  releaseHint?: string;
  onSelectExternal: (fileId: string, language: string, languageName: string) => Promise<boolean>;
  // Timing & Adaptive Sync
  cues: Cue[] | null;
  subOffset: number;
  subDrift: number;
  onApplySync: (nextOffset: number, nextDrift: number) => void;
  getLiveTime: () => number;
  streamUrl?: string | null;
  mediaId: string;
  activeVttText?: string | null;
  activeSubUrl?: string | null;
  videoEl: HTMLVideoElement | null;
  mpvActive: boolean;
  providerBias?: ProviderSyncBias | null;
  providerName?: string | null;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
  // Styling
  subStyle: SubtitleStyle;
  onChangeStyle: (next: SubtitleStyle) => void;
  initialTab?: 'tracks' | 'sync' | 'style';
}

type DrawerTab = 'tracks' | 'sync' | 'style';

const LANG_PRESETS: Array<{ value: string; ar: string; en: string }> = [
  { value: 'ar,en,tr', ar: 'عربي / إنجليزي / تركي', en: 'AR · EN · TR' },
  { value: 'ar', ar: 'العربية فقط', en: 'Arabic' },
  { value: 'en', ar: 'English', en: 'English' },
  { value: 'tr', ar: 'Türkçe', en: 'Turkish' },
  { value: 'ar,en,tr,fr,es,de,it', ar: 'المزيد', en: 'More' },
];

function fmtCueClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`;
}

function fmtCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return String(n);
}

export function SubtitleDrawer({
  open,
  lang,
  onClose,
  subId,
  allSubtitles,
  onSelectTrack,
  tmdbId,
  mediaKind,
  season,
  episode,
  releaseHint,
  onSelectExternal,
  cues,
  subOffset,
  subDrift,
  onApplySync,
  getLiveTime,
  streamUrl,
  mediaId,
  activeVttText,
  activeSubUrl,
  videoEl,
  mpvActive,
  providerBias,
  providerName,
  onNotify,
  subStyle,
  onChangeStyle,
  initialTab = 'tracks',
}: Props) {
  const ar = lang === 'ar';
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const [selectedLanguages, setSelectedLanguages] = useState('ar,en,tr');
  const [filterQuery, setFilterQuery] = useState('');
  const [results, setResults] = useState<SearchSubItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [loadingSubId, setLoadingSubId] = useState<string | null>(null);

  // Live time refresh inside drawer while open on sync tab
  const [liveClock, setLiveClock] = useState(0);
  const [anchorA, setAnchorA] = useState<SyncAnchorPoint | null>(null);
  const [anchorB, setAnchorB] = useState<SyncAnchorPoint | null>(null);
  const [manualCueIdx, setManualCueIdx] = useState<number | null>(null);
  const [undoState, setUndoState] = useState<{ offset: number; drift: number } | null>(null);

  // Auto-sync state
  const [autoSyncStatus, setAutoSyncStatus] = useState<'idle' | 'server' | 'live' | 'done' | 'error'>('idle');
  const [autoSyncPct, setAutoSyncPct] = useState(0);
  const [autoSyncSummary, setAutoSyncSummary] = useState<string | null>(null);
  const autoSyncAbortRef = useRef<AbortController | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setManualCueIdx(null);
      setLiveClock(getLiveTime());
      requestAnimationFrame(() => closeBtnRef.current?.focus({ preventScroll: true }));
    } else {
      autoSyncAbortRef.current?.abort();
      autoSyncAbortRef.current = null;
      if (autoSyncStatus === 'server' || autoSyncStatus === 'live') {
        setAutoSyncStatus('idle');
      }
    }
  }, [open, initialTab]);

  // Keep current dialogue preview synchronized while Sync tab is active
  useEffect(() => {
    if (!open || tab !== 'sync') return;
    setLiveClock(getLiveTime());
    const id = window.setInterval(() => setLiveClock(getLiveTime()), 350);
    return () => window.clearInterval(id);
  }, [open, tab, getLiveTime]);

  // Escape key closes drawer safely without forwarding to global hotkeys
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  // Fetch external subtitles whenever drawer opens with TMDB ID
  useEffect(() => {
    if (!open || !tmdbId) return;
    const ac = new AbortController();
    setSearching(true);
    setSearchError(null);
    api
      .searchExternalSubtitles(
        {
          tmdbId,
          type: mediaKind,
          season: season ?? undefined,
          episode: episode ?? undefined,
          languages: selectedLanguages,
          releaseHint,
        },
        ac.signal,
      )
      .then((res) => {
        setResults(res.subtitles || []);
        setSearching(false);
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          setSearchError(err?.message || (ar ? 'تعذر البحث عن الترجمات' : 'Subtitle search failed'));
          setSearching(false);
        }
      });
    return () => ac.abort();
  }, [open, tmdbId, mediaKind, season, episode, selectedLanguages, releaseHint, ar]);

  const filteredResults = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    const list = q
      ? results.filter(
          (r) =>
            r.fileName.toLowerCase().includes(q) ||
            r.languageName.toLowerCase().includes(q) ||
            (r.releaseType || '').toLowerCase().includes(q),
        )
      : results;
    return [...list].sort((a, b) => {
      if (a.language === 'ar' && b.language !== 'ar') return -1;
      if (b.language === 'ar' && a.language !== 'ar') return 1;
      const syncDiff = (b.syncScore ?? 0) - (a.syncScore ?? 0);
      if (syncDiff !== 0) return syncDiff;
      return (b.downloadCount || 0) - (a.downloadCount || 0);
    });
  }, [results, filterQuery]);

  const applyWithUndo = (nextOffset: number, nextDrift: number) => {
    setUndoState({ offset: subOffset, drift: subDrift });
    onApplySync(nextOffset, nextDrift);
  };

  const handleLoadExternal = async (item: SearchSubItem) => {
    setLoadingSubId(item.id);
    const ok = await onSelectExternal(item.id, item.language, item.languageName);
    setLoadingSubId(null);
    if (ok) {
      setAnchorA(null);
      setAnchorB(null);
      setManualCueIdx(null);
      setAutoSyncStatus('idle');
      setAutoSyncSummary(null);
    }
  };

  const surrounding = useMemo(() => {
    if (!cues || !cues.length) return { activeIndex: -1, items: [] as Array<{ index: number; cue: Cue }> };
    const lookup = evaluateCueTime(liveClock, subOffset, subDrift);
    if (manualCueIdx !== null) {
      const clamped = Math.max(0, Math.min(cues.length - 1, manualCueIdx));
      return getSurroundingCues(cues, cues[clamped].start + 0.01, 1, 2);
    }
    return getSurroundingCues(cues, lookup, 1, 2);
  }, [cues, liveClock, subOffset, subDrift, manualCueIdx]);

  const focusedCue = useMemo(() => {
    if (!cues || !cues.length) return null;
    if (manualCueIdx !== null) {
      return cues[Math.max(0, Math.min(cues.length - 1, manualCueIdx))] ?? null;
    }
    return surrounding.activeIndex >= 0 ? cues[surrounding.activeIndex] : null;
  }, [cues, manualCueIdx, surrounding.activeIndex]);

  const handleSnapToCue = (cue: Cue) => {
    const now = getLiveTime();
    const snapped = computeSnapOffset(cue, now, subDrift);
    applyWithUndo(snapped, subDrift);
    setManualCueIdx(null);
    onNotify(
      ar
        ? `تمت محاذاة السطر (${snapped > 0 ? '+' : ''}${snapped.toFixed(1)}ث)`
        : `Aligned cue (${snapped > 0 ? '+' : ''}${snapped.toFixed(1)}s)`,
      'success',
    );
  };

  const handleSetAnchor = (slot: 'a' | 'b') => {
    if (!focusedCue) return;
    const now = getLiveTime();
    const pt: SyncAnchorPoint = {
      videoTime: now,
      cueStart: focusedCue.start,
      cueText: cuePlainText(focusedCue),
    };
    if (slot === 'a') {
      setAnchorA(pt);
      // Immediately align offset at Anchor A so the user sees instant progress while watching toward B
      const quickOffset = computeSnapOffset(focusedCue, now, subDrift);
      applyWithUndo(quickOffset, subDrift);
      onNotify(ar ? 'تم تثبيت نقطة البداية (A) — واصل المشاهدة ثم ثبّت (B) لو لاحظت انحرافاً' : 'Anchor A set — watch 30s+ then set Anchor B if subs drift', 'info');
    } else {
      setAnchorB(pt);
      if (anchorA) {
        const cal = computeTwoPointSync(anchorA, pt);
        if (!cal.ok) {
          onNotify(
            cal.reason === 'too_close'
              ? (ar
                  ? `النقطتان متقاربتان (${cal.separationSec}ث). يُفضّل فاصل ≥ 20 ثانية لدقة السرعة.`
                  : `Anchors too close (${cal.separationSec}s). Space them ≥ 20s apart.`)
              : (ar ? 'تأكد من اختيار السطر الصحيح بالترتيب الزمني' : 'Check anchor cue order'),
            'error',
          );
          return;
        }
        applyWithUndo(cal.offsetSec, cal.driftRate);
        onNotify(
          ar
            ? `تمت المعايرة الذكية (${cal.driftRate.toFixed(4)}x${cal.matchedPreset ? ` · ${cal.matchedPreset.label}` : ''})`
            : `Adaptive drift locked (${cal.driftRate.toFixed(4)}x${cal.matchedPreset ? ` · ${cal.matchedPreset.label}` : ''})`,
          'success',
        );
      }
    }
  };

  const handleRunAutoSync = async () => {
    if (!cues || cues.length < 3) {
      onNotify(ar ? 'اختر ترجمة أولاً قبل المزامنة التلقائية' : 'Select a subtitle track first', 'error');
      return;
    }

    autoSyncAbortRef.current?.abort();
    const ac = new AbortController();
    autoSyncAbortRef.current = ac;
    setAutoSyncStatus('server');
    setAutoSyncPct(15);
    setAutoSyncSummary(null);

    const liveNow = getLiveTime();
    const trimmedText =
      activeVttText && activeVttText.length <= 900_000
        ? activeVttText
        : undefined;

    try {
      // 1. Try high-accuracy server FFmpeg vocal-band VAD cross-correlation when stream URL / mediaId is available
      if (streamUrl || mediaId) {
        const res = await api.autoSyncSubtitles(
          {
            mediaId,
            streamUrl: streamUrl || undefined,
            subtitleUrl: trimmedText ? undefined : activeSubUrl || undefined,
            vttText: trimmedText,
            currentTime: liveNow,
            currentDrift: subDrift,
            detectDrift: liveNow >= 180, // Check FPS drift candidates automatically after 3 minutes
          },
          ac.signal,
        );

        if (ac.signal.aborted) return;

        if (res.ok && typeof res.offsetSec === 'number') {
          const nextRate = typeof res.driftRate === 'number' && res.driftRate > 0.5 ? res.driftRate : subDrift;
          applyWithUndo(res.offsetSec, nextRate);
          setAutoSyncStatus('done');
          setAutoSyncPct(100);
          const conf = res.confidence ?? 0;
          const presetNote = res.presetHint ? ` · ${res.presetHint}` : '';
          setAutoSyncSummary(
            ar
              ? `تم الضبط (${res.offsetSec > 0 ? '+' : ''}${res.offsetSec.toFixed(2)}ث${presetNote}) · ثقة ${conf}%`
              : `Aligned (${res.offsetSec > 0 ? '+' : ''}${res.offsetSec.toFixed(2)}s${presetNote}) · ${conf}% match`,
          );
          onNotify(
            ar
              ? `مزامنة صوتية ذكية (${res.offsetSec > 0 ? '+' : ''}${res.offsetSec.toFixed(2)}ث)`
              : `Audio auto-synced (${res.offsetSec > 0 ? '+' : ''}${res.offsetSec.toFixed(2)}s)`,
            'success',
          );
          return;
        }
      }

      // 2. Fallback: Non-invasive live browser Web Audio speech listener (when HTML5 video has audio & isn't MPV)
      if (!mpvActive && videoEl) {
        setAutoSyncStatus('live');
        setAutoSyncPct(0);
        const liveRes = await captureAndAlignLiveSpeech(videoEl, cues, subDrift, {
          durationMs: 10_000,
          maxLagSec: 30,
          signal: ac.signal,
          onProgress: setAutoSyncPct,
        });
        if (ac.signal.aborted) return;
        if (liveRes.ok) {
          applyWithUndo(liveRes.offsetSec, subDrift);
          setAutoSyncStatus('done');
          setAutoSyncPct(100);
          setAutoSyncSummary(
            ar
              ? `مزامنة مباشرة (${liveRes.offsetSec > 0 ? '+' : ''}${liveRes.offsetSec.toFixed(2)}ث · ثقة ${liveRes.confidence}%)`
              : `Live sync (${liveRes.offsetSec > 0 ? '+' : ''}${liveRes.offsetSec.toFixed(2)}s · ${liveRes.confidence}% match)`,
          );
          return;
        }
      }

      setAutoSyncStatus('error');
      setAutoSyncSummary(
        ar
          ? 'لم نرصد كلاماً واضحاً في هذا المشهد — انتقل لمشهد حواري أو اضغط على أي سطر حواري بالأسفل.'
          : 'Not enough clear dialogue in this window — scrub to a speaking scene or tap a dialogue cue below.',
      );
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setAutoSyncStatus('error');
      setAutoSyncSummary(
        ar ? 'تعذر تحليل الصوت لهذه القناة — استخدم التطابق الفوري للسطر.' : 'Audio analysis unavailable — use Tap-to-Align cue below.',
      );
    }
  };

  if (!open) return null;

  const hasCustomSync = Math.abs(subOffset) > 0.05 || Math.abs(subDrift - 1) > 0.0002;
  const activeTrack = allSubtitles.find((s) => s.id === subId) || null;

  return (
    <div
      className="pointer-events-auto absolute inset-0 z-40 flex justify-end"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Subtle non-blocking dim over left/video area so the film remains legible */}
      <div
        aria-hidden="true"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        className="flex-1 bg-black/25 transition-opacity duration-200"
      />

      {/* Docked Side Sheet */}
      <aside
        role="dialog"
        aria-label={ar ? 'إعدادات والبحث عن الترجمة' : 'Subtitles & Adaptive Sync'}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-[min(25rem,92cqw)] flex-col border-s border-white/12 bg-noir/96 text-bone shadow-[-20px_0_50px_rgba(0,0,0,0.85)] backdrop-blur-md animate-[fade_180ms_ease-out]"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold tracking-tight text-bone">
              {ar ? 'الترجمة والتوقيت الذكي' : 'Subtitles & Smart Sync'}
            </h2>
            {activeTrack ? (
              <p className="truncate text-[11px] text-dust" dir="auto">
                {activeTrack.label}
                {hasCustomSync && (
                  <span className="ms-1.5 font-mono text-gilt tabular-nums" dir="ltr">
                    ({subOffset > 0 ? `+${subOffset.toFixed(1)}s` : `${subOffset.toFixed(1)}s`}
                    {Math.abs(subDrift - 1) > 0.0002 ? ` · ${subDrift.toFixed(3)}x` : ''})
                  </span>
                )}
              </p>
            ) : (
              <p className="text-[11px] text-dust">{ar ? 'غير مفعّلة حالياً' : 'Currently off'}</p>
            )}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label={ar ? 'إغلاق لوحة الترجمة' : 'Close subtitles drawer'}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-coal/80 text-dust transition hover:border-white/20 hover:bg-white/10 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
          >
            <Close className="size-4.5" />
          </button>
        </div>

        {/* Non-wrapping Single-Row Tablist (WCAG 1.4.1 shape + color indicator) */}
        <div
          role="tablist"
          aria-label={ar ? 'أقسام الترجمة' : 'Subtitle sections'}
          className="flex shrink-0 items-stretch border-b border-white/10 bg-coal/55 px-2"
        >
          {(
            [
              { id: 'tracks', label: ar ? 'الترجمات' : 'Subtitles' },
              { id: 'sync', label: ar ? 'المزامنة الذكية' : 'Adaptive Sync' },
              { id: 'style', label: ar ? 'المظهر' : 'Style' },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`sub-tab-${item.id}`}
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={`relative flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap border-b-2 px-2 py-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gilt ${
                  active
                    ? 'border-gilt text-bone'
                    : 'border-transparent text-dust hover:text-bone'
                }`}
              >
                <span>{item.label}</span>
                {item.id === 'sync' && hasCustomSync && (
                  <span className="size-1.5 rounded-full bg-gilt" aria-hidden="true" />
                )}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto scrollbar-thin p-3.5 space-y-4">
          {/* ── TAB 1: TRACKS & INLINE SEARCH ── */}
          {tab === 'tracks' && (
            <div role="tabpanel" aria-labelledby="sub-tab-tracks" className="space-y-4">
              {/* Built-in / Active Tracks */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5 text-[11px] font-medium text-dust">
                  <span>{ar ? 'المسارات المتاحة' : 'Available Tracks'}</span>
                  {subId && (
                    <button
                      type="button"
                      onClick={() => setTab('sync')}
                      className="text-gilt hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-gilt"
                    >
                      {ar ? 'ضبط التوقيت ←' : 'Adjust Sync →'}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    onClick={() => void onSelectTrack(null)}
                    className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-start text-xs transition ${
                      !subId
                        ? 'border-gilt/50 bg-gilt/12 text-bone font-medium'
                        : 'border-white/10 bg-coal/65 text-dust hover:border-white/20 hover:text-bone'
                    }`}
                  >
                    <span>{ar ? 'إيقاف الترجمة' : 'Off'}</span>
                    {!subId && <Check className="size-4 text-gilt" />}
                  </button>

                  {allSubtitles.map((tr) => {
                    const selected = tr.id === subId;
                    return (
                      <button
                        key={tr.id}
                        type="button"
                        onClick={() => void onSelectTrack(tr.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-start text-xs transition ${
                          selected
                            ? 'border-gilt/55 bg-gilt/12 text-bone font-medium'
                            : 'border-white/10 bg-coal/65 text-dust hover:border-white/20 hover:text-bone'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate" dir="auto">{tr.label}</p>
                        </div>
                        {selected && <Check className="size-4 shrink-0 text-gilt" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Online Subtitles Inline Search */}
              {tmdbId && (
                <div className="space-y-2.5 border-t border-white/10 pt-3.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-bone">
                      <Search className="size-3.5 text-gilt" aria-hidden="true" />
                      {ar ? 'ترجمات أونلاين (مرتبة حسب الدقة)' : 'Online Subtitles (Sync-Ranked)'}
                    </span>
                    <span className="font-mono text-[10px] text-dust tabular-nums">
                      {filteredResults.length}
                    </span>
                  </div>

                  {/* Language chips */}
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
                    {LANG_PRESETS.map((lp) => {
                      const active = selectedLanguages === lp.value;
                      return (
                        <button
                          key={lp.value}
                          type="button"
                          onClick={() => setSelectedLanguages(lp.value)}
                          className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                            active
                              ? 'border-gilt/55 bg-gilt/18 text-gilt'
                              : 'border-white/10 bg-coal/70 text-dust hover:border-white/20 hover:text-bone'
                          }`}
                        >
                          {ar ? lp.ar : lp.en}
                        </button>
                      );
                    })}
                  </div>

                  {/* Quick filter input */}
                  <input
                    type="search"
                    value={filterQuery}
                    onChange={(e) => setFilterQuery(e.target.value)}
                    placeholder={ar ? 'تصفية باسم النسخة (مثل WEB-DL, BluRay)...' : 'Filter release (WEB-DL, BluRay, YIFY)...'}
                    className="w-full rounded-lg border border-white/12 bg-coal/85 px-3 py-2 text-xs text-bone placeholder:text-dust/60 focus:border-gilt focus:outline-none focus:ring-2 focus:ring-gilt/35"
                  />

                  {searching && (
                    <div className="space-y-2 py-2">
                      {[1, 2, 3].map((k) => (
                        <div key={k} className="h-14 animate-pulse rounded-xl border border-white/8 bg-coal/60" />
                      ))}
                    </div>
                  )}

                  {searchError && (
                    <div className="rounded-xl border border-blood/35 bg-blood/10 p-3 text-xs text-blood-hot">
                      {searchError}
                    </div>
                  )}

                  {!searching && !searchError && filteredResults.length === 0 && (
                    <p className="py-6 text-center text-xs text-dust">
                      {ar ? 'لا توجد نتائج مطابقة حالياً.' : 'No matching subtitles found.'}
                    </p>
                  )}

                  {!searching && !searchError && filteredResults.length > 0 && (
                    <div className="space-y-1.5">
                      {filteredResults.map((item) => {
                        const busy = loadingSubId === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            disabled={busy}
                            onClick={() => void handleLoadExternal(item)}
                            className={`w-full rounded-xl border p-2.5 text-start transition active:scale-[0.99] disabled:opacity-60 ${
                              item.language === 'ar'
                                ? 'border-gilt/30 bg-gilt/[0.04] hover:border-gilt/70 hover:bg-gilt/[0.09]'
                                : 'border-white/10 bg-coal/65 hover:border-white/25 hover:bg-coal'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-semibold text-bone">{item.languageName}</span>
                                {item.releaseType && (
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                      item.releaseType === 'CAM/TS'
                                        ? 'bg-blood/20 text-blood-hot'
                                        : 'bg-white/10 text-bone/90'
                                    }`}
                                  >
                                    {item.releaseType}
                                  </span>
                                )}
                                {item.fps && (
                                  <span className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-[10px] text-dust tabular-nums">
                                    {item.fps}fps
                                  </span>
                                )}
                                {item.movieHashMatch && (
                                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                    {ar ? 'مطابق' : 'Hash'}
                                  </span>
                                )}
                                {(item.aiTranslated || item.machineTranslated) && (
                                  <span className="rounded bg-amber-500/18 px-1.5 py-0.5 text-[10px] text-amber-300">
                                    AI
                                  </span>
                                )}
                              </div>
                              {item.syncScore !== undefined && (
                                <span
                                  className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${
                                    item.syncScore >= 75 ? 'text-emerald-300' : 'text-dust'
                                  }`}
                                >
                                  {item.syncScore}%
                                </span>
                              )}
                            </div>

                            <p className="mt-1 truncate font-mono text-[11px] text-dust/90" dir="ltr">
                              {item.fileName}
                            </p>

                            <div className="mt-1 flex items-center justify-between text-[10px] text-dust/75 tabular-nums">
                              <span>
                                {item.downloadCount > 0 ? `${fmtCompactCount(item.downloadCount)} ${ar ? 'تحميل' : 'DLs'}` : ''}
                                {item.hearingImpaired ? (ar ? ' · ضعاف سمع' : ' · HI') : ''}
                              </span>
                              <span className="text-gilt">
                                {busy ? (ar ? 'جار التحميل...' : 'Loading...') : (ar ? 'تفعيل' : 'Load')}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── TAB 2: ADAPTIVE SYNC ENGINE ── */}
          {tab === 'sync' && (
            <div role="tabpanel" aria-labelledby="sub-tab-sync" className="space-y-3.5">
              {!subId || !cues || cues.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-coal/65 p-5 text-center space-y-2.5">
                  <p className="text-xs font-medium text-bone">
                    {ar ? 'اختر ملف ترجمة أولاً لتفعيل المزامنة الذكية' : 'Select a subtitle track first to use Adaptive Sync'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setTab('tracks')}
                    className="rounded-lg border border-gilt/45 bg-gilt/15 px-3.5 py-1.5 text-xs font-medium text-gilt hover:bg-gilt/25"
                  >
                    {ar ? 'اختيار ترجمة' : 'Browse Subtitles'}
                  </button>
                </div>
              ) : (
                <>
                  {/* Telemetry & Undo */}
                  <div className="flex items-center justify-between rounded-xl border border-white/10 bg-coal/75 px-3 py-2.5">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-dust">
                        {ar ? 'الإزاحة والسرعة الحالية' : 'Active Timing'}
                      </p>
                      <p className="font-mono text-sm font-semibold text-gilt tabular-nums" dir="ltr">
                        {subOffset > 0 ? `+${subOffset.toFixed(2)}s` : `${subOffset.toFixed(2)}s`}
                        <span className="text-dust font-normal"> · {subDrift.toFixed(4)}x</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {undoState && (
                        <button
                          type="button"
                          onClick={() => {
                            const prev = undoState;
                            setUndoState(null);
                            onApplySync(prev.offset, prev.drift);
                          }}
                          className="rounded-lg border border-white/12 bg-white/8 px-2.5 py-1 text-[11px] font-medium text-bone hover:bg-white/15"
                        >
                          {ar ? 'تراجع' : 'Undo'}
                        </button>
                      )}
                      {hasCustomSync && (
                        <button
                          type="button"
                          onClick={() => {
                            setAnchorA(null);
                            setAnchorB(null);
                            applyWithUndo(0, 1);
                          }}
                          className="rounded-lg border border-white/12 bg-white/5 px-2.5 py-1 text-[11px] text-dust hover:bg-white/12 hover:text-bone"
                        >
                          {ar ? 'صفر' : 'Reset'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Remembered Provider/Series Bias Suggestion */}
                  {providerBias && !hasCustomSync && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-gilt/35 bg-gilt/10 px-3 py-2 text-xs">
                      <span className="text-bone/95">
                        {ar
                          ? `إزاحة محفوظة من ${providerName || 'المشغّل'}: `
                          : `Saved bias on ${providerName || 'provider'}: `}
                        <strong className="font-mono text-gilt tabular-nums" dir="ltr">
                          {providerBias.offsetSec > 0 ? `+${providerBias.offsetSec.toFixed(1)}s` : `${providerBias.offsetSec.toFixed(1)}s`}
                        </strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => applyWithUndo(providerBias.offsetSec, providerBias.driftRate)}
                        className="shrink-0 rounded-lg bg-gilt px-2.5 py-1 text-[11px] font-semibold text-ink hover:opacity-90"
                      >
                        {ar ? 'تطبيق' : 'Apply'}
                      </button>
                    </div>
                  )}

                  {/* 1-Click Automatic Speech VAD Sync */}
                  <div className="rounded-xl border border-white/12 bg-coal/80 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-bone">
                          {ar ? 'المزامنة التلقائية مع الصوت' : 'Auto-Sync to Speech Audio'}
                        </p>
                        <p className="text-[11px] text-dust">
                          {ar
                            ? 'يحلل ترددات الكلام حول المشهد الحالي ويطابقها تلقائياً.'
                            : 'Analyzes dialogue speech envelope around current scene.'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={autoSyncStatus === 'server' || autoSyncStatus === 'live'}
                      onClick={() => void handleRunAutoSync()}
                      className="flex w-full items-center justify-center gap-2 rounded-lg border border-gilt/50 bg-gilt/18 py-2 text-xs font-semibold text-gilt transition hover:bg-gilt/28 active:scale-[0.99] disabled:opacity-65"
                    >
                      {autoSyncStatus === 'server' && (ar ? 'جار تحليل صوت السيرفر...' : 'Analyzing audio waveform...')}
                      {autoSyncStatus === 'live' && (
                        <span className="tabular-nums">
                          {ar ? `جار الاستماع للكلام (${autoSyncPct}%)...` : `Listening to dialogue (${autoSyncPct}%)...`}
                        </span>
                      )}
                      {autoSyncStatus !== 'server' && autoSyncStatus !== 'live' && (
                        <span>{ar ? 'مزامنة تلقائية الآن' : 'Auto-Align Audio Now'}</span>
                      )}
                    </button>
                    {autoSyncSummary && (
                      <p
                        className={`text-[11px] ${
                          autoSyncStatus === 'done' ? 'text-emerald-300' : 'text-amber-300'
                        }`}
                      >
                        {autoSyncSummary}
                      </p>
                    )}
                  </div>

                  {/* Live Dialogue Cue Ribbon + Tap-to-Align */}
                  <div className="rounded-xl border border-white/10 bg-coal/65 p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-bone">
                        {ar ? 'اضغط على الجملة التي نُطقت الآن' : 'Tap Line Spoken Right Now'}
                      </span>
                      <div className="flex items-center gap-1" dir="ltr">
                        <button
                          type="button"
                          onClick={() => {
                            const cur = manualCueIdx ?? (surrounding.activeIndex >= 0 ? surrounding.activeIndex : 0);
                            setManualCueIdx(Math.max(0, cur - 1));
                          }}
                          className="rounded border border-white/10 bg-white/6 px-2 py-0.5 font-mono text-[11px] hover:bg-white/14"
                          title={ar ? 'السابق' : 'Prev cue'}
                        >
                          &lt;
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const cur = manualCueIdx ?? (surrounding.activeIndex >= 0 ? surrounding.activeIndex : 0);
                            setManualCueIdx(Math.min(cues.length - 1, cur + 1));
                          }}
                          className="rounded border border-white/10 bg-white/6 px-2 py-0.5 font-mono text-[11px] hover:bg-white/14"
                          title={ar ? 'التالي' : 'Next cue'}
                        >
                          &gt;
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      {surrounding.items.map(({ index, cue }) => {
                        const isFocus = focusedCue === cue;
                        const text = cuePlainText(cue);
                        return (
                          <button
                            key={index}
                            type="button"
                            onClick={() => handleSnapToCue(cue)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-start text-xs transition ${
                              isFocus
                                ? 'border-gilt/50 bg-gilt/12 text-bone'
                                : 'border-white/8 bg-black/25 text-dust hover:border-white/20 hover:text-bone'
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate" dir="auto">{text}</span>
                            <span className="shrink-0 font-mono text-[10px] text-gilt/85 tabular-nums" dir="ltr">
                              {fmtCueClock(cue.start)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Two-Point Adaptive Drift Calibration */}
                  <div className="rounded-xl border border-white/10 bg-coal/65 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-bone">
                        {ar ? 'معايرة الانحراف بنقطتين (FPS / سرعة)' : '2-Point Drift Calibrator'}
                      </span>
                      {(anchorA || anchorB) && (
                        <button
                          type="button"
                          onClick={() => { setAnchorA(null); setAnchorB(null); }}
                          className="text-[10px] text-dust hover:text-bone"
                        >
                          {ar ? 'مسح' : 'Clear'}
                        </button>
                      )}
                    </div>
                    <p className="text-[11px] text-dust">
                      {ar
                        ? 'لو الترجمة تسبق أو تتأخر مع مرور الوقت، ثبّت (A) في أول الفيلم و(B) بعد 30ث+.'
                        : 'Fixes progressive drift: lock Anchor A early, then Anchor B 30s+ later.'}
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={!focusedCue}
                        onClick={() => handleSetAnchor('a')}
                        className={`rounded-lg border px-2.5 py-2 text-start text-[11px] transition ${
                          anchorA
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                            : 'border-white/12 bg-white/6 text-bone hover:bg-white/12'
                        }`}
                      >
                        <div className="font-semibold">{ar ? '1. نقطة البداية (A)' : '1. Set Anchor A'}</div>
                        <div className="truncate font-mono text-[10px] opacity-80 tabular-nums" dir="ltr">
                          {anchorA ? `${fmtCueClock(anchorA.videoTime)} → ${fmtCueClock(anchorA.cueStart)}` : (ar ? 'تثبيت الآن' : 'Lock early point')}
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={!focusedCue || !anchorA}
                        onClick={() => handleSetAnchor('b')}
                        className={`rounded-lg border px-2.5 py-2 text-start text-[11px] transition disabled:opacity-40 ${
                          anchorB
                            ? 'border-gilt/50 bg-gilt/15 text-gilt'
                            : 'border-white/12 bg-white/6 text-bone hover:bg-white/12'
                        }`}
                      >
                        <div className="font-semibold">{ar ? '2. نقطة النهاية (B)' : '2. Set Anchor B'}</div>
                        <div className="truncate font-mono text-[10px] opacity-80 tabular-nums" dir="ltr">
                          {anchorB ? `${fmtCueClock(anchorB.videoTime)} → ${fmtCueClock(anchorB.cueStart)}` : (ar ? 'حساب الانحراف' : 'Lock late point')}
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Manual Fine Nudge */}
                  <div className="space-y-1.5">
                    <p className="px-0.5 text-[11px] text-dust">
                      {ar ? 'تقديم / تأخير يدوي سريع' : 'Quick Time Nudge'}
                    </p>
                    <div className="grid grid-cols-7 gap-1" dir="ltr">
                      {[-2, -0.5, -0.1, 0, 0.1, 0.5, 2].map((step) => (
                        <button
                          key={step}
                          type="button"
                          onClick={() =>
                            step === 0
                              ? applyWithUndo(0, subDrift)
                              : applyWithUndo(subOffset + step, subDrift)
                          }
                          className="rounded-lg border border-white/10 bg-coal/75 py-1.5 font-mono text-[11px] tabular-nums text-bone/90 hover:border-white/25 hover:bg-white/12 active:scale-95"
                        >
                          {step === 0 ? '0s' : `${step > 0 ? '+' : ''}${step}`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Standard Framerate Presets */}
                  <div className="space-y-1.5">
                    <p className="px-0.5 text-[11px] text-dust">
                      {ar ? 'تحويل الفريمات القياسي (FPS)' : 'Framerate Ratio Presets'}
                    </p>
                    <div className="grid grid-cols-3 gap-1.5" dir="ltr">
                      {DRIFT_PRESETS.map((preset) => {
                        const active = Math.abs(subDrift - preset.rate) < 0.0002;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => applyWithUndo(subOffset, preset.rate)}
                            className={`rounded-lg border py-1.5 font-mono text-[10.5px] tabular-nums transition ${
                              active
                                ? 'border-gilt/60 bg-gilt/18 font-semibold text-gilt'
                                : 'border-white/10 bg-coal/75 text-dust hover:border-white/20 hover:text-bone'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ── TAB 3: SUBTITLE APPEARANCE ── */}
          {tab === 'style' && (
            <div role="tabpanel" aria-labelledby="sub-tab-style" className="space-y-4">
              {/* Live Mini Preview */}
              <div className="flex min-h-20 items-center justify-center rounded-xl border border-white/10 bg-gradient-to-b from-coal to-ink p-3">
                <div
                  dir="auto"
                  className={`rounded-md px-3 py-1 text-center font-medium text-bone ${
                    subStyle.fontSize === 'sm'
                      ? 'text-xs'
                      : subStyle.fontSize === 'lg'
                        ? 'text-base'
                        : subStyle.fontSize === 'xl'
                          ? 'text-lg'
                          : 'text-sm'
                  } ${
                    subStyle.backdrop === 'none'
                      ? 'bg-transparent [text-shadow:0_2px_6px_rgba(0,0,0,0.95)]'
                      : subStyle.backdrop === 'subtle'
                        ? 'bg-black/40'
                        : subStyle.backdrop === 'solid'
                          ? 'bg-black/92 border border-white/10'
                          : 'bg-black/70'
                  }`}
                >
                  {ar ? 'معاينة مظهر الترجمة العربية · Sample Text' : 'Live Subtitle Preview · معاينة النص'}
                </div>
              </div>

              {/* Font Size */}
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-dust">{ar ? 'حجم الخط' : 'Font Size'}</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'sm', ar: 'صغير', en: 'Small' },
                      { id: 'md', ar: 'متوسط', en: 'Medium' },
                      { id: 'lg', ar: 'كبير', en: 'Large' },
                      { id: 'xl', ar: 'ضخم', en: 'XL' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeStyle({ ...subStyle, fontSize: opt.id })}
                      className={`rounded-lg border py-2 text-xs font-medium transition ${
                        subStyle.fontSize === opt.id
                          ? 'border-gilt/60 bg-gilt/18 text-gilt'
                          : 'border-white/10 bg-coal/75 text-dust hover:border-white/20 hover:text-bone'
                      }`}
                    >
                      {ar ? opt.ar : opt.en}
                    </button>
                  ))}
                </div>
              </div>

              {/* Backdrop */}
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-dust">{ar ? 'خلفية النص' : 'Background'}</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'none', ar: 'شفاف', en: 'Clear' },
                      { id: 'subtle', ar: 'خفيف', en: 'Soft' },
                      { id: 'cinema', ar: 'سينما', en: 'Cinema' },
                      { id: 'solid', ar: 'داكن', en: 'Solid' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeStyle({ ...subStyle, backdrop: opt.id })}
                      className={`rounded-lg border py-2 text-xs font-medium transition ${
                        subStyle.backdrop === opt.id
                          ? 'border-gilt/60 bg-gilt/18 text-gilt'
                          : 'border-white/10 bg-coal/75 text-dust hover:border-white/20 hover:text-bone'
                      }`}
                    >
                      {ar ? opt.ar : opt.en}
                    </button>
                  ))}
                </div>
              </div>

              {/* Vertical Position */}
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-dust">{ar ? 'الارتفاع على الشاشة' : 'Vertical Position'}</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'low', ar: 'منخفض', en: 'Low' },
                      { id: 'default', ar: 'قياسي', en: 'Standard' },
                      { id: 'high', ar: 'مرتفع', en: 'High' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeStyle({ ...subStyle, height: opt.id })}
                      className={`rounded-lg border py-2 text-xs font-medium transition ${
                        subStyle.height === opt.id
                          ? 'border-gilt/60 bg-gilt/18 text-gilt'
                          : 'border-white/10 bg-coal/75 text-dust hover:border-white/20 hover:text-bone'
                      }`}
                    >
                      {ar ? opt.ar : opt.en}
                    </button>
                  ))}
                </div>
              </div>

              {/* Clean SDH Switch */}
              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-coal/75 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-bone">
                    {ar ? 'تنظيف وصف المؤثرات (SDH)' : 'Clean SDH Effects'}
                  </p>
                  <p className="text-[11px] text-dust">
                    {ar ? 'إخفاء نصوص مثل [موسيقى] و(تنهيدة) تلقائياً' : 'Hide [Music], (Sighs), ♪ tags'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={subStyle.cleanSdh}
                  onClick={() => onChangeStyle({ ...subStyle, cleanSdh: !subStyle.cleanSdh })}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                    subStyle.cleanSdh ? 'border-gilt bg-gilt/85' : 'border-white/15 bg-crypt'
                  }`}
                >
                  <span
                    className={`inline-block size-4.5 rounded-full bg-ink transition-transform ${
                      subStyle.cleanSdh
                        ? 'translate-x-5 rtl:-translate-x-5 bg-ink'
                        : 'translate-x-0.5 rtl:-translate-x-0.5 bg-bone'
                    }`}
                  />
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
