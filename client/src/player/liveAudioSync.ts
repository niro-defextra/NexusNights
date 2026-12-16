import type { Cue } from './vtt';

export interface LiveListenSyncResult {
  ok: boolean;
  offsetSec: number;
  confidence: number;
  sampledSec: number;
  reason?: 'unsupported' | 'no_audio_track' | 'low_speech' | 'aborted';
}

/**
 * Non-invasive browser fallback audio listener using `video.captureStream()`.
 * Unlike `createMediaElementSource()`, `captureStream()` does not hijack or mute
 * `<video>` playback audio, making it safe to run while the user watches.
 */
export async function captureAndAlignLiveSpeech(
  video: HTMLVideoElement,
  cues: Cue[],
  driftRate: number,
  options: {
    durationMs?: number;
    maxLagSec?: number;
    signal?: AbortSignal;
    onProgress?: (pct: number) => void;
  } = {},
): Promise<LiveListenSyncResult> {
  const durationMs = options.durationMs ?? 12_000;
  const maxLagSec = options.maxLagSec ?? 30;
  const captureFn =
    (video as HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream }).captureStream ||
    (video as HTMLVideoElement & { mozCaptureStream?: () => MediaStream }).mozCaptureStream;

  if (!captureFn || typeof AudioContext === 'undefined') {
    return { ok: false, offsetSec: 0, confidence: 0, sampledSec: 0, reason: 'unsupported' };
  }

  let stream: MediaStream;
  try {
    stream = captureFn.call(video);
  } catch {
    return { ok: false, offsetSec: 0, confidence: 0, sampledSec: 0, reason: 'unsupported' };
  }

  if (!stream.getAudioTracks().length) {
    return { ok: false, offsetSec: 0, confidence: 0, sampledSec: 0, reason: 'no_audio_track' };
  }

  const audioCtx = new AudioContext();
  try {
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    const source = audioCtx.createMediaStreamSource(stream);
    const bandpass = audioCtx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = 1150;
    bandpass.Q.value = 0.85;

    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(bandpass);
    bandpass.connect(analyser);

    const buf = new Float32Array(analyser.fftSize);
    const frameMs = 50;
    const frameSec = frameMs / 1000;
    const energies: number[] = [];
    const timestamps: number[] = [];

    const startedAt = performance.now();
    await new Promise<void>((resolve) => {
      const timer = window.setInterval(() => {
        if (options.signal?.aborted) {
          window.clearInterval(timer);
          resolve();
          return;
        }
        const elapsed = performance.now() - startedAt;
        if (!video.paused && !video.ended) {
          analyser.getFloatTimeDomainData(buf);
          let sumSq = 0;
          for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i];
          const rms = Math.sqrt(sumSq / buf.length);
          energies.push(20 * Math.log10(Math.max(rms, 1e-5)));
          timestamps.push(video.currentTime);
        }
        options.onProgress?.(Math.min(99, Math.round((elapsed / durationMs) * 100)));
        if (elapsed >= durationMs) {
          window.clearInterval(timer);
          resolve();
        }
      }, frameMs);
    });

    if (options.signal?.aborted) {
      return { ok: false, offsetSec: 0, confidence: 0, sampledSec: 0, reason: 'aborted' };
    }

    const n = energies.length;
    if (n < 60) {
      return { ok: false, offsetSec: 0, confidence: 0, sampledSec: n * frameSec, reason: 'low_speech' };
    }

    const sorted = [...energies].sort((a, b) => a - b);
    const noiseDb = sorted[Math.floor(sorted.length * 0.28)] ?? -60;
    const peakDb = sorted[Math.floor(sorted.length * 0.92)] ?? -20;
    const spread = Math.max(6, peakDb - noiseDb);

    const vad = new Float32Array(n);
    let active = 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const score = Math.max(0, Math.min(1, (energies[i] - noiseDb - 4) / (spread * 0.45)));
      vad[i] = score;
      sum += score;
      if (score >= 0.35) active++;
    }
    if (active / n < 0.03) {
      return { ok: false, offsetSec: 0, confidence: 0, sampledSec: n * frameSec, reason: 'low_speech' };
    }

    const mean = sum / n;
    const audioZero = new Float32Array(n);
    let audioVar = 0;
    for (let i = 0; i < n; i++) {
      const v = vad[i] - mean;
      audioZero[i] = v;
      audioVar += v * v;
    }

    const lagSteps = Math.floor(maxLagSec / frameSec);
    let bestLag = 0;
    let bestCorr = -Infinity;
    let runnerUp = -Infinity;
    const scores = new Float32Array(2 * lagSteps + 1);

    for (let lag = -lagSteps; lag <= lagSteps; lag++) {
      const lagSec = lag * frameSec;
      let dot = 0;
      let subSum = 0;
      let subSq = 0;

      for (let i = 0; i < n; i++) {
        const tLookup = (timestamps[i] + lagSec) * driftRate;
        let hit = 0;
        for (let c = 0; c < cues.length; c++) {
          if (cues[c].start <= tLookup && cues[c].end >= tLookup) {
            hit = 1;
            break;
          }
          if (cues[c].start > tLookup) break;
        }
        dot += audioZero[i] * hit;
        subSum += hit;
        subSq += hit * hit;
      }

      const subMean = subSum / n;
      const subVar = Math.max(1e-6, subSq - n * subMean * subMean);
      const corr = dot / Math.sqrt(Math.max(1e-6, audioVar) * subVar);
      scores[lag + lagSteps] = corr;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }

    const guard = Math.round(1.2 / frameSec);
    for (let idx = 0; idx < scores.length; idx++) {
      if (Math.abs(idx - (bestLag + lagSteps)) > guard && scores[idx] > runnerUp) {
        runnerUp = scores[idx];
      }
    }

    const confidence = Math.max(0, Math.min(98, Math.round(bestCorr * 90 + Math.max(0, bestCorr - runnerUp) * 110)));
    const offsetSec = Math.round(bestLag * frameSec * driftRate * 100) / 100;

    return {
      ok: confidence >= 18,
      offsetSec,
      confidence,
      sampledSec: Math.round(n * frameSec),
    };
  } finally {
    try {
      sourceCleanup(stream);
    } catch { /* ignore */ }
    await audioCtx.close().catch(() => {});
  }
}

function sourceCleanup(_stream: MediaStream) {
  // Keep video element tracks intact; closing the AudioContext detaches the graph cleanly.
}
