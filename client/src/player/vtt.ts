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
