import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config';
import type { MediaItem, SubtitleFile } from '../types';
import { langFromToken, langLabel } from '../util/lang';
import { run } from '../util/run';
import { Limiter } from '../util/limiter';
import { exists, fingerprint, safeJoin, writeFileAtomic } from '../util/fsx';
import { parseEpisodeInfo } from './parse';

export interface SubFileEntry {
  rel: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs: number;
}

const SUBS_DIR = /^(?:subs?|subtitles?|captions?|ترجمة|ترجمات)$/i;
const dirOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const stripExt = (n: string) => n.replace(/\.[^.]+$/, '');

/** Finds sidecar subtitles for one video: same folder + a Subs/ sub-folder (release-group layout). */
export function matchSubtitles(
  video: { rel: string; name: string },
  subs: SubFileEntry[],
  singleVideoInDir: boolean,
): SubtitleFile[] {
  const vDir = dirOf(video.rel);
  const vBase = stripExt(video.name).toLowerCase();
  const vInfo = parseEpisodeInfo(vBase);
  const found: SubtitleFile[] = [];

  for (const s of subs) {
    const sDir = dirOf(s.rel);
    const sBase = stripExt(s.name).toLowerCase();
    let matched = false;
    let tokenSource = sBase;

    if (sDir === vDir) {
      if (sBase === vBase) matched = true;
      else if (sBase.startsWith(vBase) && /^[\s._-]/.test(sBase.slice(vBase.length))) {
        matched = true;
        tokenSource = sBase.slice(vBase.length);
      }
    } else if (vDir === '' || sDir.startsWith(vDir + '/')) {
      const tail = vDir === '' ? sDir : sDir.slice(vDir.length + 1);
      if (SUBS_DIR.test(tail.split('/')[0])) {
        const sInfo = parseEpisodeInfo(`${tail} ${sBase}`);
        const sameEp = vInfo.episode !== undefined && vInfo.episode === sInfo.episode && vInfo.season === sInfo.season;
        matched = sBase.includes(vBase) || tail.toLowerCase().includes(vBase) || sameEp || singleVideoInDir;
      }
    }
    if (!matched) continue;

    const tokens = tokenSource.split(/[\s._\-()[\]]+/).filter(Boolean);
    let lang: string | undefined;
    for (const t of tokens) {
      lang = langFromToken(t);
      if (lang) break;
    }
    const forced = tokens.includes('forced');
    const sdh = tokens.some((t) => ['sdh', 'cc', 'hi'].includes(t));
    const ext = s.ext.slice(1).toLowerCase() as SubtitleFile['ext'];
    const label = `${langLabel(lang) ?? 'Subtitles'}${sdh ? ' (SDH)' : ''}${forced ? ' (Forced)' : ''}`;
    found.push({ relPath: s.rel, ext, lang, label, forced, sdh, size: s.size, mtimeMs: s.mtimeMs });
  }

  // "English", "English 2", ... so the player menu is unambiguous.
  const seen = new Map<string, number>();
  for (const f of found) {
    const n = (seen.get(f.label) ?? 0) + 1;
    seen.set(f.label, n);
    if (n > 1) f.label = `${f.label} ${n}`;
  }
  return found;
}

// ── conversion ────────────────────────────────────────────────────────────────

/** Decode with BOM sniffing; fall back to windows-1256 (Arabic), windows-1254 (Turkish), or windows-1252 when not valid UTF-8. */
export function decodeSubtitle(buf: Buffer, lang?: string): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2)).replace(/^\uFEFF/, '');
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2)).replace(/^\uFEFF/, '');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    const l = lang?.trim().toLowerCase() ?? '';
    if (l === 'ar' || l === 'ara' || l.startsWith('ar-') || l.startsWith('ar_') || l === 'arabic') {
      return new TextDecoder('windows-1256').decode(buf);
    }
    if (l === 'tr' || l === 'tur' || l.startsWith('tr-') || l.startsWith('tr_') || l === 'turkish') {
      return new TextDecoder('windows-1254').decode(buf);
    }
    if (l) return new TextDecoder('windows-1252').decode(buf);
    // Heuristic for unlabelled non-UTF8 buffers: Arabic Windows-1256 uses 0xC1-0xFA heavily
    let highBytes = 0;
    let arBytes = 0;
    const sampleLen = Math.min(buf.length, 4096);
    for (let i = 0; i < sampleLen; i++) {
      const b = buf[i];
      if (b >= 0x80) {
        highBytes++;
        if ((b >= 0xc1 && b <= 0xda) || (b >= 0xe1 && b <= 0xf3)) arBytes++;
      }
    }
    const charset = highBytes > 0 && arBytes / highBytes > 0.45 ? 'windows-1256' : 'windows-1252';
    return new TextDecoder(charset).decode(buf);
  }
}

const SRT_TS_RANGE_RE = /^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/;

function padVttTimestamp(raw: string): string {
  const cleaned = raw.trim().replace(',', '.');
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})\.(\d{1,3})$/.exec(cleaned);
  if (!m) return cleaned;
  const hh = (m[1] ? m[1] : '00').padStart(2, '0');
  const mm = m[2].padStart(2, '0');
  const ss = m[3].padStart(2, '0');
  const ms = m[4].padEnd(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function assTsToVtt(raw: string): string | null {
  const m = /^\s*(\d+):(\d{2}):(\d{2})[.](\d{1,2})\s*$/.exec(raw);
  if (!m) return null;
  const hh = m[1].padStart(2, '0');
  const mm = m[2].padStart(2, '0');
  const ss = m[3].padStart(2, '0');
  // ASS timestamps store centiseconds (2 digits)
  const ms = m[4].length === 1 ? `${m[4]}00` : `${m[4]}0`;
  return `${hh}:${mm}:${ss}.${ms}`;
}

/** Convert ASS/SSA script dialogues to normalized WebVTT without external ffmpeg. */
export function assToVtt(text: string): string {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let startIdx = 1;
  let endIdx = 2;
  let textIdx = 9;
  const cues: string[] = [];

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
    const start = assTsToVtt(parts[startIdx] || '');
    const end = assTsToVtt(parts[endIdx] || '');
    const rawText = (parts[textIdx] || '')
      .replace(/\{\\[^}]*\}/g, '')
      .replace(/\\N/gi, '\n')
      .replace(/\\h/g, ' ')
      .trim();
    if (start && end && rawText) {
      cues.push(`${start} --> ${end}\n${rawText}`);
    }
  }
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

export function srtToVtt(text: string): string {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (/^\[Script Info\]/i.test(t) || /^Dialogue:\s*\d+,/im.test(t)) {
    return assToVtt(t);
  }
  const normalizedLines = t.split('\n').map((line) => {
    const m = SRT_TS_RANGE_RE.exec(line);
    if (!m) return line;
    return `${padVttTimestamp(m[1])} --> ${padVttTimestamp(m[2])}${m[3] || ''}`;
  });
  if (t.startsWith('WEBVTT')) return normalizedLines.join('\n') + '\n';
  return `WEBVTT\n\n${normalizedLines.join('\n')}\n`;
}

/** Decode raw SRT/VTT/ASS/SSA subtitle bytes and normalize to UTF-8 WebVTT. */
export function subtitleBufferToVtt(buf: Buffer, lang?: string): string {
  return srtToVtt(decodeSubtitle(buf, lang));
}

const MAX_SUB_BYTES = 5 * 1024 * 1024;

/** Returns WebVTT text for an external subtitle file (srt/vtt directly, ass/ssa through ffmpeg). */
export async function externalToVtt(cfg: Config, limiter: Limiter, file: SubtitleFile): Promise<string> {
  const abs = safeJoin(cfg.mediaDir, file.relPath);
  const st = await fs.stat(abs);
  if (st.size > MAX_SUB_BYTES) throw new Error('Subtitle file too large');
  const decoded = decodeSubtitle(await fs.readFile(abs), file.lang);
  if (file.ext === 'ass' || file.ext === 'ssa') {
    const converted = assToVtt(decoded);
    if (converted.trim() !== 'WEBVTT') return converted;
    const { stdout } = await limiter.run(() =>
      run(cfg.ffmpeg, ['-nostdin', '-v', 'error', '-i', abs, '-f', 'webvtt', '-'], { timeoutMs: 60_000 }),
    );
    return stdout;
  }
  return srtToVtt(decoded);
}

/** Extracts an embedded text subtitle stream to WebVTT, cached on disk. */
export async function embeddedToVtt(cfg: Config, limiter: Limiter, item: MediaItem, ord: number): Promise<string> {
  const out = path.join(cfg.cacheDir, 'subs', `${item.id}-${fingerprint(item.size, item.mtimeMs)}-e${ord}.vtt`);
  if (await exists(out)) return fs.readFile(out, 'utf8');
  const abs = safeJoin(cfg.mediaDir, item.relPath);
  const { stdout } = await limiter.run(() =>
    run(cfg.ffmpeg, ['-nostdin', '-v', 'error', '-i', abs, '-map', `0:s:${ord}`, '-f', 'webvtt', '-'], {
      timeoutMs: 5 * 60_000,
      maxBuffer: 32 * 1024 * 1024,
    }),
  );
  await writeFileAtomic(out, stdout);
  return stdout;
}
