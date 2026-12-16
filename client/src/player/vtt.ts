export interface Cue { start: number; end: number; text: string /* sanitised HTML: only <i> <b> <u> <br> */ }

export interface DriftPreset {
  id: string;
  label: string;
  rate: number;
}

export const DRIFT_PRESETS: DriftPreset[] = [
  { id: '1', label: '1:1', rate: 1 },
  { id: '23to24', label: '23.976→24', rate: 24 / (24000 / 1001) },
  { id: '24to23', label: '24→23.976', rate: (24000 / 1001) / 24 },
  { id: '23to25', label: '23.976→25', rate: 25 / (24000 / 1001) },
  { id: '25to23', label: '25→23.976', rate: (24000 / 1001) / 25 },
];

const TS = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
function ts(s: string): number {
  const m = TS.exec(s);
  if (!m) return NaN;
  return (m[1] ? +m[1] * 3600 : 0) + +m[2] * 60 + +m[3] + Number('0.' + m[4]);
}

function parseAssTs(s: string): number {
  const m = /^\s*(\d+):(\d{2}):(\d{2})[.](\d{1,2})\s*$/.exec(s);
  if (!m) return NaN;
  const centis = Number('0.' + m[4].padEnd(2, '0'));
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + centis;
}

/** Keeps only <i>/<b>/<u>; everything else (font, ASS overrides, positioning, any HTML) is dropped. */
function clean(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/\\N/gi, '\n')
    .replace(/\\h/g, ' ')
    .replace(/<\/?(?!i>|b>|u>)[a-zA-Z][a-zA-Z0-9.:_-]*(?:\s[^>]*)?>/g, '')
    .replace(/&(?!(?:amp|lt|gt|quot|nbsp|#\d+);)/g, '&amp;')
    .replace(/\n/g, '<br>')
    .trim();
}

function parseAss(src: string): Cue[] {
  const lines = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let startIdx = 1;
  let endIdx = 2;
  let textIdx = 9;
  const cues: Cue[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^Format:/i.test(line)) {
      const cols = line.slice(7).split(',').map((c) => c.trim().toLowerCase());
      const s = cols.indexOf('start');
      const e = cols.indexOf('end');
      const t = cols.indexOf('text');
      if (s !== -1) startIdx = s;
      if (e !== -1) endIdx = e;
      if (t !== -1) textIdx = t;
      continue;
    }
    if (!/^Dialogue:/i.test(line)) continue;
    const payload = line.slice(line.indexOf(':') + 1);
    const parts: string[] = [];
    let pos = 0;
    for (let k = 0; k < textIdx; k++) {
      const comma = payload.indexOf(',', pos);
      if (comma === -1) break;
      parts.push(payload.slice(pos, comma).trim());
      pos = comma + 1;
    }
    parts.push(payload.slice(pos));
    const start = parseAssTs(parts[startIdx] || '');
    const end = parseAssTs(parts[endIdx] || '');
    const text = clean(parts[textIdx] || '');
    if (!Number.isNaN(start) && !Number.isNaN(end) && end > start && text) {
      cues.push({ start, end, text });
    }
  }
  return finalizeCues(cues);
}

function finalizeCues(cues: Cue[]): Cue[] {
  cues.sort((x, y) => x.start - y.start || x.end - y.end);
  const deduped: Cue[] = [];
  for (const cue of cues) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      Math.abs(prev.start - cue.start) < 0.02 &&
      Math.abs(prev.end - cue.end) < 0.02 &&
      prev.text === cue.text
    ) {
      continue;
    }
    deduped.push(cue);
  }
  return deduped;
}

export function parseVtt(src: string): Cue[] {
  const normalized = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^\[Script Info\]/im.test(normalized) || /^Dialogue:\s*\d+,/im.test(normalized)) {
    return parseAss(normalized);
  }
  const lines = normalized.split('\n');
  const cues: Cue[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('-->')) continue;
    const [a, b] = lines[i].split('-->');
    const start = ts(a);
    const end = ts((b ?? '').trim().split(/\s+/)[0]);
    const buf: string[] = [];
    while (i + 1 < lines.length && lines[i + 1].trim() !== '') buf.push(lines[++i]);
    const text = clean(buf.join('\n'));
    if (!Number.isNaN(start) && !Number.isNaN(end) && end > start && text) {
      cues.push({ start, end, text });
    }
  }
  return finalizeCues(cues);
}

/** Map video playback time to subtitle cue lookup time using offset & FPS drift ratio. */
export function evaluateCueTime(videoTime: number, offsetSec: number, driftRate = 1): number {
  return videoTime * driftRate + offsetSec;
}

/** All cues visible at time t (handles overlapping cues cleanly without duplicate lines). */
export function activeHtml(cues: Cue[], t: number): string {
  if (!cues.length || t < 0) return '';
  let lo = 0, hi = cues.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const out: string[] = [];
  for (let i = idx; i >= 0 && i > idx - 64; i--) {
    if (cues[i].end > t && !out.includes(cues[i].text)) {
      out.unshift(cues[i].text);
    }
  }
  return out.join('<br>');
}

/** Find index of currently active cue or nearest cue around subtitle time t. */
export function findNearestCueIndex(cues: Cue[], t: number): number {
  if (!cues.length) return -1;
  let lo = 0, hi = cues.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (idx >= 0 && cues[idx].end >= t) return idx;
  if (idx + 1 < cues.length) {
    if (idx < 0) return 0;
    return cues[idx + 1].start - t <= t - cues[idx].end ? idx + 1 : idx;
  }
  return idx >= 0 ? idx : 0;
}

/** Compute offsetSec so the chosen cue begins immediately at current videoTime. */
export function computeSnapOffset(cue: Cue, videoTime: number, driftRate = 1): number {
  const raw = (cue.start + 0.05) - videoTime * driftRate;
  return Math.round(raw * 100) / 100;
}

export function cuePlainText(cue: Cue): string {
  return cue.text.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').trim();
}

const SDH_LINE_RE = /^(?:[-–—\s]*(?:\[[^\]]+\]|\([^)]+\)|♪[^♪]*♪?|\b(?:music|instrumental|applause|laughter|sighs?|groans?)\b)\s*[-–—]*)$/i;
const SDH_INLINE_RE = /(?:\[[^\]]+\]|\([^)]+\)|♪)/g;

/** Remove [Music] / (Sighs) / ♪ SDH descriptors when clean-SDH mode is enabled, preserving spoken dialogue. */
export function stripSdhFromHtml(html: string): string {
  if (!html) return '';
  const parts = html.split(/<br\s*\/?>/gi);
  const kept: string[] = [];
  for (const part of parts) {
    const plain = part.replace(/<[^>]+>/g, '').trim();
    if (!plain || SDH_LINE_RE.test(plain)) continue;
    const cleaned = part.replace(SDH_INLINE_RE, '').replace(/\s{2,}/g, ' ').trim();
    if (cleaned.replace(/<[^>]+>/g, '').trim()) kept.push(cleaned);
  }
  return kept.join('<br>');
}

/** Return nearby cue indices around `lookupTime` for live dialogue timeline scrubbing inside the drawer. */
export function getSurroundingCues(
  cues: Cue[],
  lookupTime: number,
  beforeCount = 1,
  afterCount = 2,
): { activeIndex: number; items: Array<{ index: number; cue: Cue }> } {
  if (!cues.length) return { activeIndex: -1, items: [] };
  const activeIndex = findNearestCueIndex(cues, lookupTime);
  const start = Math.max(0, activeIndex - beforeCount);
  const end = Math.min(cues.length - 1, activeIndex + afterCount);
  const items: Array<{ index: number; cue: Cue }> = [];
  for (let i = start; i <= end; i++) {
    items.push({ index: i, cue: cues[i] });
  }
  return { activeIndex, items };
}

export interface SyncAnchorPoint {
  videoTime: number;
  cueStart: number;
  cueText: string;
}

export interface TwoPointCalibrationResult {
  ok: boolean;
  offsetSec: number;
  driftRate: number;
  matchedPreset: DriftPreset | null;
  separationSec: number;
  reason?: 'need_two_anchors' | 'too_close' | 'invalid_order';
}

/**
 * Compute affine synchronization `t_sub = t_video * driftRate + offsetSec`
 * from two chronological dialogue calibration anchors `(T1 -> s1)` and `(T2 -> s2)`.
 */
export function computeTwoPointSync(
  a: SyncAnchorPoint,
  b: SyncAnchorPoint,
  minSeparationSec = 20,
): TwoPointCalibrationResult {
  const [first, second] = a.videoTime <= b.videoTime ? [a, b] : [b, a];
  const dtVideo = second.videoTime - first.videoTime;
  const dtSub = second.cueStart - first.cueStart;

  if (dtVideo < minSeparationSec) {
    return {
      ok: false,
      offsetSec: computeSnapOffset({ start: second.cueStart, end: second.cueStart + 1, text: '' }, second.videoTime, 1),
      driftRate: 1,
      matchedPreset: null,
      separationSec: Math.round(dtVideo),
      reason: 'too_close',
    };
  }
  if (dtSub <= 0.5) {
    return {
      ok: false,
      offsetSec: 0,
      driftRate: 1,
      matchedPreset: null,
      separationSec: Math.round(dtVideo),
      reason: 'invalid_order',
    };
  }

  const rawRate = dtSub / dtVideo;
  const clampedRate = Math.max(0.9, Math.min(1.12, rawRate));
  const roundedRate = Math.round(clampedRate * 10000) / 10000;
  const offsetSec = Math.round(((first.cueStart + 0.05) - first.videoTime * roundedRate) * 100) / 100;

  const matchedPreset =
    DRIFT_PRESETS.find((p) => p.id !== '1' && Math.abs(p.rate - roundedRate) < 0.0025) ?? null;

  return {
    ok: true,
    offsetSec,
    driftRate: roundedRate,
    matchedPreset,
    separationSec: Math.round(dtVideo),
  };
}

export interface SubtitleStyle {
  fontSize: 'sm' | 'md' | 'lg' | 'xl';
  backdrop: 'none' | 'subtle' | 'cinema' | 'solid';
  height: 'low' | 'default' | 'high';
  cleanSdh: boolean;
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontSize: 'md',
  backdrop: 'cinema',
  height: 'default',
  cleanSdh: false,
};

export function loadSubtitleStyle(): SubtitleStyle {
  try {
    const raw = localStorage.getItem('umbra:substyle');
    if (!raw) return DEFAULT_SUBTITLE_STYLE;
    const parsed = JSON.parse(raw) as Partial<SubtitleStyle>;
    return {
      fontSize: parsed.fontSize && ['sm', 'md', 'lg', 'xl'].includes(parsed.fontSize) ? parsed.fontSize : 'md',
      backdrop: parsed.backdrop && ['none', 'subtle', 'cinema', 'solid'].includes(parsed.backdrop) ? parsed.backdrop : 'cinema',
      height: parsed.height && ['low', 'default', 'high'].includes(parsed.height) ? parsed.height : 'default',
      cleanSdh: Boolean(parsed.cleanSdh),
    };
  } catch {
    return DEFAULT_SUBTITLE_STYLE;
  }
}

export function saveSubtitleStyle(style: SubtitleStyle): void {
  try {
    localStorage.setItem('umbra:substyle', JSON.stringify(style));
  } catch {
    /* ignore quota */
  }
}

export interface ProviderSyncBias {
  offsetSec: number;
  driftRate: number;
  updatedAt: number;
}

export function loadProviderSyncBias(tmdbId?: number | null, provider?: string | null): ProviderSyncBias | null {
  if (!tmdbId || !provider) return null;
  try {
    const raw = localStorage.getItem(`umbra:subbias:${tmdbId}:${provider.toLowerCase()}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ProviderSyncBias>;
    if (typeof parsed.offsetSec !== 'number' || !Number.isFinite(parsed.offsetSec)) return null;
    const driftRate = typeof parsed.driftRate === 'number' && Number.isFinite(parsed.driftRate) && parsed.driftRate > 0.5
      ? parsed.driftRate
      : 1;
    return {
      offsetSec: parsed.offsetSec,
      driftRate,
      updatedAt: parsed.updatedAt ?? 0,
    };
  } catch {
    return null;
  }
}

export function saveProviderSyncBias(tmdbId: number | undefined, provider: string | undefined, offsetSec: number, driftRate: number): void {
  if (!tmdbId || !provider) return;
  if (Math.abs(offsetSec) < 0.1 && Math.abs(driftRate - 1) < 0.0002) return;
  try {
    localStorage.setItem(
      `umbra:subbias:${tmdbId}:${provider.toLowerCase()}`,
      JSON.stringify({ offsetSec, driftRate, updatedAt: Date.now() }),
    );
  } catch {
    /* ignore quota */
  }
}
