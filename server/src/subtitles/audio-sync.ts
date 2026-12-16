import { execFile } from 'node:child_process';
import type { Limiter } from '../util/limiter';

export interface SyncCueInterval {
  start: number;
  end: number;
  dialogue: boolean;
}

export interface AutoSyncCandidate {
  offsetSec: number;
  driftRate: number;
  confidence: number;
  correlation: number;
}

export interface AutoSyncResult {
  offsetSec: number;
  driftRate: number;
  confidence: number;
  speechRatio: number;
  presetHint: string | null;
  analyzedStartSec: number;
  analyzedDurSec: number;
  candidates: AutoSyncCandidate[];
}

const FRAME_MS = 40;
const FRAME_SEC = FRAME_MS / 1000;
const SAMPLE_RATE = 8000;
const MAX_PCM_BYTES = 8 * 1024 * 1024;

export const STANDARD_DRIFT_RATES: ReadonlyArray<{ id: string; label: string; rate: number }> = [
  { id: '1', label: '1:1', rate: 1 },
  { id: '23to24', label: '23.976→24', rate: 24 / (24000 / 1001) },
  { id: '24to23', label: '24→23.976', rate: (24000 / 1001) / 24 },
  { id: '23to25', label: '23.976→25', rate: 25 / (24000 / 1001) },
  { id: '25to23', label: '25→23.976', rate: (24000 / 1001) / 25 },
];

const TS_RE = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
const NON_DIALOGUE_RE =
  /^(?:\[[^\]]+\]|\([^)]+\)|[♪♫].*|#+|[-–—\s]*\b(?:music|instrumental|applause|laughter|sighs?|groans?|panting|cheering|intro|outro)\b[-–—\s]*)$/i;

function parseTimestamp(raw: string): number {
  const m = TS_RE.exec(raw);
  if (!m) return NaN;
  return (m[1] ? +m[1] * 3600 : 0) + +m[2] * 60 + +m[3] + Number(`0.${m[4]}`);
}

function parseAssTimestamp(raw: string): number {
  const m = /^\s*(\d+):(\d{2}):(\d{2})[.](\d{1,2})\s*$/.exec(raw);
  if (!m) return NaN;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + Number(`0.${m[4].padEnd(2, '0')}`);
}

function isDialogueText(raw: string): boolean {
  const plain = raw
    .replace(/\{\\[^}]*\}/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\\N/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return false;
  return !NON_DIALOGUE_RE.test(plain);
}

/**
 * Extract sorted cue intervals (tagging dialogue vs non-dialogue SDH effects) from VTT, SRT, or ASS/SSA text.
 */
export function parseSubtitleIntervals(src: string): SyncCueInterval[] {
  const normalized = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const cues: SyncCueInterval[] = [];

  if (/^\[Script Info\]/im.test(normalized) || /^Dialogue:\s*\d+,/im.test(normalized)) {
    const lines = normalized.split('\n');
    let startIdx = 1;
    let endIdx = 2;
    let textIdx = 9;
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
      const start = parseAssTimestamp(parts[startIdx] || '');
      const end = parseAssTimestamp(parts[endIdx] || '');
      if (!Number.isNaN(start) && !Number.isNaN(end) && end > start) {
        cues.push({ start, end, dialogue: isDialogueText(parts[textIdx] || '') });
      }
    }
  } else {
    const lines = normalized.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes('-->')) continue;
      const [a, b] = lines[i].split('-->');
      const start = parseTimestamp(a);
      const end = parseTimestamp((b ?? '').trim().split(/\s+/)[0]);
      const buf: string[] = [];
      while (i + 1 < lines.length && lines[i + 1].trim() !== '') buf.push(lines[++i]);
      if (!Number.isNaN(start) && !Number.isNaN(end) && end > start) {
        cues.push({ start, end, dialogue: isDialogueText(buf.join(' ')) });
      }
    }
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  const dialogueOnly = cues.filter((c) => c.dialogue);
  return dialogueOnly.length >= Math.min(8, cues.length) ? dialogueOnly : cues;
}

/**
 * Compute an adaptive vocal-band Voice Activity Detection (VAD) envelope [0..1]
 * binned at `frameMs` intervals from mono 16-bit PCM samples.
 */
export function extractSpeechEnvelopeFromPcm(
  pcm16Le: Buffer,
  sampleRate = SAMPLE_RATE,
  frameMs = FRAME_MS,
): { envelope: Float32Array; speechRatio: number } {
  const samplesPerFrame = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const totalSamples = Math.floor(pcm16Le.length / 2);
  const frameCount = Math.floor(totalSamples / samplesPerFrame);
  if (frameCount <= 0) {
    return { envelope: new Float32Array(0), speechRatio: 0 };
  }

  const dbValues = new Float32Array(frameCount);
  const zcrValues = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const baseSample = f * samplesPerFrame;
    let sumSq = 0;
    let zc = 0;
    let prev = pcm16Le.readInt16LE(baseSample * 2);
    for (let i = 0; i < samplesPerFrame; i++) {
      const s = pcm16Le.readInt16LE((baseSample + i) * 2);
      const norm = s / 32768;
      sumSq += norm * norm;
      if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) zc++;
      prev = s;
    }
    const rms = Math.sqrt(sumSq / samplesPerFrame);
    dbValues[f] = 20 * Math.log10(Math.max(rms, 1e-5));
    zcrValues[f] = zc / samplesPerFrame;
  }

  // Estimate adaptive noise floor via 25th percentile over global + local context
  const sortedDb = Array.from(dbValues).sort((a, b) => a - b);
  const globalNoiseDb = sortedDb[Math.floor(sortedDb.length * 0.25)] ?? -60;
  const globalPeakDb = sortedDb[Math.floor(sortedDb.length * 0.92)] ?? -20;
  const dynamicRange = Math.max(6, globalPeakDb - globalNoiseDb);

  const envelope = new Float32Array(frameCount);
  let activeCount = 0;

  for (let f = 0; f < frameCount; f++) {
    const db = dbValues[f];
    const zcr = zcrValues[f];
    // Vocal speech at 8kHz sits primarily within 0.03 .. 0.48 ZCR
    const zcrGate = zcr >= 0.025 && zcr <= 0.52 ? 1 : 0.35;
    // Also detect short-term syllabic contrast vs neighbor average (~1.6s window)
    let localSum = 0;
    let localMin = 0;
    let count = 0;
    const wStart = Math.max(0, f - 20);
    const wEnd = Math.min(frameCount - 1, f + 20);
    for (let k = wStart; k <= wEnd; k++) {
      localSum += dbValues[k];
      if (count === 0 || dbValues[k] < localMin) localMin = dbValues[k];
      count++;
    }
    const localFloor = Math.max(globalNoiseDb, localMin + 2);
    const snr = db - localFloor;
    const modContrast = db - localSum / Math.max(1, count);
    const rawScore = ((snr - 4.5) / Math.max(8, dynamicRange * 0.42)) * zcrGate + Math.max(0, modContrast) * 0.04;
    const clamped = Math.max(0, Math.min(1, rawScore));
    envelope[f] = clamped;
    if (clamped >= 0.35) activeCount++;
  }

  return {
    envelope,
    speechRatio: activeCount / frameCount,
  };
}

/**
 * Cross-correlate an audio VAD envelope covering `[windowStartSec, windowStartSec + len * frameSec)`
 * against parsed subtitle cues to find the best constant offset and FPS drift rate.
 */
export function correlateSpeechAndSubtitles(
  speechEnv: Float32Array,
  windowStartSec: number,
  cues: SyncCueInterval[],
  opts: {
    frameMs?: number;
    maxLagSec?: number;
    testDriftRates?: number[];
    preferredDrift?: number;
  } = {},
): AutoSyncResult {
  const frameSec = (opts.frameMs ?? FRAME_MS) / 1000;
  const maxLagSec = opts.maxLagSec ?? 45;
  const n = speechEnv.length;
  const analyzedDurSec = n * frameSec;

  if (n < 25 || cues.length === 0) {
    return {
      offsetSec: 0,
      driftRate: opts.preferredDrift ?? 1,
      confidence: 0,
      speechRatio: 0,
      presetHint: null,
      analyzedStartSec: windowStartSec,
      analyzedDurSec,
      candidates: [],
    };
  }

  let activeAudio = 0;
  let audioMean = 0;
  for (let i = 0; i < n; i++) {
    audioMean += speechEnv[i];
    if (speechEnv[i] >= 0.35) activeAudio++;
  }
  audioMean /= n;
  const speechRatio = activeAudio / n;

  const audioZero = new Float32Array(n);
  let audioEnergy = 0;
  for (let i = 0; i < n; i++) {
    const v = speechEnv[i] - audioMean;
    audioZero[i] = v;
    audioEnergy += v * v;
  }

  if (audioEnergy <= 1e-6 || speechRatio < 0.025) {
    return {
      offsetSec: 0,
      driftRate: opts.preferredDrift ?? 1,
      confidence: 0,
      speechRatio,
      presetHint: null,
      analyzedStartSec: windowStartSec,
      analyzedDurSec,
      candidates: [],
    };
  }

  const maxLagBins = Math.floor(maxLagSec / frameSec);
  const gridLen = n + 2 * maxLagBins;
  const gridStartSec = windowStartSec - maxLagBins * frameSec;

  const rates =
    opts.testDriftRates && opts.testDriftRates.length > 0
      ? opts.testDriftRates
      : STANDARD_DRIFT_RATES.map((p) => p.rate);

  const candidates: AutoSyncCandidate[] = [];

  for (const rate of rates) {
    const subGrid = new Float32Array(gridLen);
    // Project each cue into video-time equivalents [start / rate, end / rate]
    for (const cue of cues) {
      const s = cue.start / rate;
      const e = cue.end / rate;
      if (e < gridStartSec || s > gridStartSec + gridLen * frameSec) continue;
      const b0 = Math.max(0, Math.floor((s - gridStartSec) / frameSec));
      const b1 = Math.min(gridLen - 1, Math.ceil((e - gridStartSec) / frameSec));
      for (let b = b0; b <= b1; b++) {
        // Accentuate first 200ms onset of each dialogue line
        const onsetBoost = b - b0 <= 4 ? 1.25 : 1.0;
        if (onsetBoost > subGrid[b]) subGrid[b] = onsetBoost;
      }
    }

    let bestLag = 0;
    let bestCorr = -Infinity;
    const lagScores = new Float32Array(2 * maxLagBins + 1);

    for (let lag = -maxLagBins; lag <= maxLagBins; lag++) {
      let dot = 0;
      let subSum = 0;
      let subSq = 0;
      const subBase = maxLagBins + lag;

      for (let i = 0; i < n; i++) {
        const sv = subGrid[subBase + i];
        dot += audioZero[i] * sv;
        subSum += sv;
        subSq += sv * sv;
      }

      const subMean = subSum / n;
      const subVar = Math.max(1e-6, subSq - n * subMean * subMean);
      const corr = dot / Math.sqrt(audioEnergy * subVar);
      lagScores[lag + maxLagBins] = corr;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }

    // Small preference for 1:1 when correlation gap is negligible
    const effectiveCorr = Math.abs(rate - 1) < 0.0002 ? bestCorr + 0.025 : bestCorr;

    // Measure peak distinctiveness against runner-up outside +-1.2s guard band
    const guardBins = Math.max(1, Math.round(1.2 / frameSec));
    let runnerUp = -Infinity;
    let scoreMean = 0;
    let scoreSq = 0;
    for (let idx = 0; idx < lagScores.length; idx++) {
      const v = lagScores[idx];
      scoreMean += v;
      scoreSq += v * v;
      if (Math.abs(idx - (bestLag + maxLagBins)) > guardBins && v > runnerUp) {
        runnerUp = v;
      }
    }
    scoreMean /= lagScores.length;
    const scoreStd = Math.sqrt(Math.max(1e-8, scoreSq / lagScores.length - scoreMean * scoreMean));
    const zScore = (bestCorr - scoreMean) / scoreStd;
    const margin = Math.max(0, bestCorr - Math.max(0, runnerUp));

    // Confidence 0..100 based on peak correlation strength, Z-score sharpness, and margin
    const rawConf = Math.max(0, bestCorr) * 95 + Math.min(35, zScore * 7.5) + margin * 120;
    const confidence = Math.max(0, Math.min(99, Math.round(rawConf)));
    const offsetSec = Math.round(bestLag * frameSec * rate * 100) / 100;

    candidates.push({
      offsetSec,
      driftRate: rate,
      confidence,
      correlation: Number(effectiveCorr.toFixed(4)),
    });
  }

  candidates.sort((a, b) => b.correlation - a.correlation);
  const winner = candidates[0] ?? {
    offsetSec: 0,
    driftRate: opts.preferredDrift ?? 1,
    confidence: 0,
    correlation: 0,
  };

  const preset = STANDARD_DRIFT_RATES.find((p) => Math.abs(p.rate - winner.driftRate) < 0.0002);

  return {
    offsetSec: winner.offsetSec,
    driftRate: winner.driftRate,
    confidence: winner.confidence,
    speechRatio: Number(speechRatio.toFixed(3)),
    presetHint: preset && preset.id !== '1' ? preset.label : null,
    analyzedStartSec: windowStartSec,
    analyzedDurSec: Number(analyzedDurSec.toFixed(2)),
    candidates: candidates.slice(0, 3),
  };
}

function formatFfmpegHeaders(headers?: Record<string, string>): string | undefined {
  if (!headers) return undefined;
  const lines: string[] = [];
  for (const [key, val] of Object.entries(headers)) {
    if (!key || !val) continue;
    const cleanKey = key.replace(/[\r\n:]+/g, '').trim();
    const cleanVal = val.replace(/[\r\n]+/g, ' ').trim();
    if (!cleanKey || !cleanVal) continue;
    lines.push(`${cleanKey}: ${cleanVal}`);
  }
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : undefined;
}

/**
 * Decode a short vocal-band-filtered mono 8kHz PCM audio slice using FFmpeg
 * (without downloading the entire video file).
 */
export async function extractAudioSlicePcm(
  ffmpegPath: string,
  limiter: Limiter,
  input: {
    sourceUrl: string;
    isHttp: boolean;
    headers?: Record<string, string>;
    startSec: number;
    durationSec: number;
  },
): Promise<Buffer> {
  const start = Math.max(0, Math.floor(input.startSec));
  const dur = Math.max(20, Math.min(90, Math.round(input.durationSec)));
  const args: string[] = ['-nostdin', '-v', 'error'];

  if (input.isHttp) {
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '2');
    const hdr = formatFfmpegHeaders(input.headers);
    if (hdr) args.push('-headers', hdr);
  }

  args.push(
    '-ss',
    String(start),
    '-t',
    String(dur),
    '-i',
    input.sourceUrl,
    '-vn',
    '-sn',
    '-dn',
    '-af',
    'highpass=f=240,lowpass=f=3300',
    '-ac',
    '1',
    '-ar',
    String(SAMPLE_RATE),
    '-f',
    's16le',
    'pipe:1',
  );

  return limiter.run(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        execFile(
          ffmpegPath,
          args,
          {
            timeout: 22_000,
            maxBuffer: MAX_PCM_BYTES,
            windowsHide: true,
            encoding: 'buffer',
          },
          (err, stdout, stderr) => {
            if (err) {
              const tail = String(stderr || err.message).trim().split('\n').slice(-2).join(' | ');
              reject(new Error(`ffmpeg audio slice failed: ${tail.slice(0, 300)}`));
              return;
            }
            resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
          },
        );
      }),
  );
}
