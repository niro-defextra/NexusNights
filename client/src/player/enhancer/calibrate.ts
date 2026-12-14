import type { DesktopEnhancerSettings } from '../../api';
import { desktopBridge, type MpvStatePayload } from '../../native/desktopBridge';
import { describeCalibratedProfile, ENHANCER_PRESETS, type EnhancerPresetId } from './presets';

/**
 * Auto-calibration runs a real 1080p/60 test source through libmpv so results
 * reflect this exact GPU + driver without network buffering skewing the test.
 */
export const CALIBRATION_TEST_URL = 'av://lavfi:testsrc2=size=1920x1080:rate=60';
export const CALIBRATION_TARGET_FPS = 60;

const READY_TIMEOUT_MS = 10000;
const WARMUP_MS = 1800;
const SAMPLE_MS = 2800;

export interface CalibrationResult {
  id: string;
  label: string;
  labelAr: string;
  preset: EnhancerPresetId;
  upscaler: DesktopEnhancerSettings['upscaler'];
  motionMode: DesktopEnhancerSettings['motionMode'];
  drops: number;
  seconds: number;
  fps: number;
  ok: boolean;
}

export interface CalibrationReport {
  gpuName: string;
  isRtx: boolean;
  hasRife: boolean;
  targetFps: number;
  summary: string;
  summaryAr: string;
  selected: CalibrationResult;
  selectedConfig: DesktopEnhancerSettings;
  results: CalibrationResult[];
  warnings: string[];
}

export type CalibrationProgress =
  | { kind: 'prepare'; index: number; total: number; preset: EnhancerPresetId; label?: string; labelAr?: string }
  | { kind: 'start'; index: number; total: number; preset: EnhancerPresetId; label?: string; labelAr?: string }
  | { kind: 'result'; index: number; total: number; result: CalibrationResult };

export class CalibrationCancelled extends Error {
  constructor() {
    super('calibration cancelled');
    this.name = 'CalibrationCancelled';
  }
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof CalibrationCancelled ||
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

export function isCalibrationCancelled(err: unknown): boolean {
  return isAbortError(err);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new CalibrationCancelled());
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new CalibrationCancelled());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function candidateConfig(preset: EnhancerPresetId): DesktopEnhancerSettings {
  const presetDef = ENHANCER_PRESETS.find((p) => p.id === preset);
  if (!presetDef) throw new Error(`Unknown calibration preset: ${preset}`);
  return { ...presetDef.config, enabled: preset !== 'off' };
}

function motionLabel(mode: DesktopEnhancerSettings['motionMode'], ar: boolean): string {
  switch (mode) {
    case 'rife':
      return ar ? 'حركة AI RIFE' : 'AI RIFE Flow';
    case 'smooth':
      return ar ? 'حركة GPU سلسة' : 'Smooth Motion';
    case 'cadence':
      return ar ? 'تزامن 24p سينمائي' : 'Cinema Sync';
    default:
      return '';
  }
}

/**
 * Smart 2-stage hardware calibration:
 *  Stage 1 tests sharpness tiers top-down (stopping at the first 0-drop win).
 *  Stage 2 tests motion smoothness (RIFE -> Smooth -> Cadence) on top of that
 *  winner so the device automatically runs at its sharpest AND smoothest 0-drop tier.
 */
export async function runGpuCalibration(opts: {
  signal: AbortSignal;
  onProgress?: (progress: CalibrationProgress) => void;
}): Promise<CalibrationReport> {
  const { signal, onProgress } = opts;

  if (!desktopBridge.hasTauri()) {
    throw new Error('GPU calibration is only available in the desktop app.');
  }
  const available = await desktopBridge.mpvIsAvailable();
  if (!available) {
    throw new Error('The embedded libmpv engine is not available.');
  }

  const gpu = await desktopBridge.mpvGpuInfo();
  const gpuName = gpu?.name ?? '';
  const isRtx = Boolean(gpu?.isRtx || /RTX/i.test(gpuName));
  const hasRife = Boolean(gpu?.hasRife);

  const qualityOrder: EnhancerPresetId[] = isRtx
    ? ['rtx', 'cinema', 'balanced']
    : ['cinema', 'balanced'];
  const motionOrder: DesktopEnhancerSettings['motionMode'][] = hasRife
    ? ['rife', 'smooth', 'cadence']
    : ['smooth', 'cadence'];
  const estimatedTotal = Math.max(2, qualityOrder.length + motionOrder.length);

  const results: CalibrationResult[] = [];
  const warnings: string[] = [];

  const frameState: { current: MpvStatePayload | null } = { current: null };
  const readState = () => frameState.current;
  let fileLoaded = false;
  const unlistenState = desktopBridge.onMpvEvent<MpvStatePayload>('mpv://state', (state) => {
    frameState.current = state;
  });
  const unlistenLoaded = desktopBridge.onMpvEvent<boolean>('mpv://loaded', () => {
    fileLoaded = true;
  });
  const unlistenWarning = desktopBridge.onMpvEvent<string>('mpv://enhancer-warning', (msg) => {
    if (msg && !warnings.includes(msg)) warnings.push(msg);
  });

  let enteredFullscreen = false;
  let stepIndex = 0;

  try {
    enteredFullscreen = await desktopBridge.setPlayerFullscreen(true);
    await sleep(600, signal);

    // Load the real 1080p60 test clip once and swap enhancers live to avoid
    // repeated demuxer/VO cold restarts between test stages.
    const loaded = await desktopBridge.mpvLoad({
      url: CALIBRATION_TEST_URL,
      startAt: 0,
      volume: 0,
      muted: true,
      rate: 1,
      enhancer: candidateConfig('off'),
      disableGovernor: true,
    });
    if (!loaded) {
      throw new Error('mpv could not start the calibration clip.');
    }

    const readyDeadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < readyDeadline) {
      if (signal.aborted) throw new CalibrationCancelled();
      const current = readState();
      if (fileLoaded && current && current.time > 0.25 && current.videoHeight > 0) break;
      await sleep(100, signal);
    }
    const ready = readState();
    if (!fileLoaded || !ready || ready.time <= 0.25) {
      throw new Error('The calibration clip did not start in time.');
    }

    const measure = async (params: {
      id: string;
      preset: EnhancerPresetId;
      label: string;
      labelAr: string;
      config: DesktopEnhancerSettings;
    }): Promise<CalibrationResult> => {
      const idx = stepIndex++;
      const total = Math.max(estimatedTotal, idx + 1);
      onProgress?.({
        kind: 'prepare',
        index: idx,
        total,
        preset: params.preset,
        label: params.label,
        labelAr: params.labelAr,
      });

      await desktopBridge.mpvApplyEnhancer(params.config);
      await sleep(WARMUP_MS, signal);
      if (signal.aborted) throw new CalibrationCancelled();

      // First-ever HLSL->DXBC shader compilation can take 3+ seconds; wait until
      // frameDrops stops climbing (or up to 3.5s extra) so compile stalls aren't
      // miscounted as insufficient GPU power.
      if (params.config.enabled && params.config.upscaler !== 'off') {
        const settleDeadline = Date.now() + 3500;
        let prevDrops = readState()?.frameDrops ?? 0;
        while (Date.now() < settleDeadline) {
          await sleep(450, signal);
          if (signal.aborted) throw new CalibrationCancelled();
          const curDrops = readState()?.frameDrops ?? prevDrops;
          if (curDrops <= prevDrops) break;
          prevDrops = curDrops;
        }
      }

      onProgress?.({
        kind: 'start',
        index: idx,
        total,
        preset: params.preset,
        label: params.label,
        labelAr: params.labelAr,
      });

      const atStart = readState();
      const startDrops = atStart?.frameDrops ?? 0;
      const startTime = atStart?.time ?? 0;
      const wallStart = performance.now();
      await sleep(SAMPLE_MS, signal);
      const wallSeconds = Math.max(0.1, (performance.now() - wallStart) / 1000);

      const atEnd = readState();
      const endDrops = atEnd?.frameDrops ?? startDrops;
      const endTime = atEnd?.time ?? startTime;
      const drops = Math.max(0, endDrops - startDrops);
      const seconds = Math.max(0.1, Math.min(wallSeconds, endTime - startTime || wallSeconds));
      const sourceFps = atEnd?.sourceFps || CALIBRATION_TARGET_FPS;
      const totalFrames = Math.max(1, sourceFps * seconds);
      const effectiveFps = Math.max(1, Math.round(sourceFps * Math.max(0, 1 - drops / totalFrames)));

      const result: CalibrationResult = {
        id: params.id,
        label: params.label,
        labelAr: params.labelAr,
        preset: params.preset,
        upscaler: params.config.upscaler,
        motionMode: params.config.motionMode,
        drops,
        seconds: Number(seconds.toFixed(1)),
        fps: effectiveFps,
        ok: drops === 0,
      };
      results.push(result);
      onProgress?.({ kind: 'result', index: idx, total, result });
      return result;
    };

    // Stage 1: Best Upscaler Quality (top-down, stop on first 0-drop pass)
    let qualityWinner: CalibrationResult | null = null;
    for (const preset of qualityOrder) {
      const def = ENHANCER_PRESETS.find((p) => p.id === preset)!;
      const res = await measure({
        id: preset,
        preset,
        label: def.label,
        labelAr: def.labelAr,
        config: candidateConfig(preset),
      });
      if (res.ok) {
        qualityWinner = res;
        break;
      }
    }

    if (!qualityWinner) {
      const offRes = await measure({
        id: 'off',
        preset: 'off',
        label: 'Original Video',
        labelAr: 'تشغيل أصلي',
        config: candidateConfig('off'),
      });
      qualityWinner = offRes.ok
        ? offRes
        : [...results].sort((a, b) => a.drops / a.seconds - b.drops / b.seconds)[0];
    }

    // Stage 2: Smooth Motion / FPS headroom layered onto the quality winner
    let finalWinner: CalibrationResult = qualityWinner;
    if (qualityWinner.ok && qualityWinner.preset !== 'off') {
      const baseCfg = candidateConfig(qualityWinner.preset);
      const qualityDef = ENHANCER_PRESETS.find((p) => p.id === qualityWinner!.preset)!;
      for (const motionMode of motionOrder) {
        const res = await measure({
          id: `${qualityWinner.preset}+${motionMode}`,
          preset: qualityWinner.preset,
          label: `${qualityDef.label} + ${motionLabel(motionMode, false)}`,
          labelAr: `${qualityDef.labelAr}${motionLabel(motionMode, true) ? ` + ${motionLabel(motionMode, true)}` : ''}`,
          config: { ...baseCfg, motionMode },
        });
        if (res.ok) {
          finalWinner = res;
          break;
        }
      }
    }

    if (signal.aborted) throw new CalibrationCancelled();

    const baseSelected = candidateConfig(finalWinner.preset);
    const calibratedProfile = {
      upscaler: finalWinner.upscaler,
      sharpness: finalWinner.preset === 'off' ? 0 : baseSelected.sharpness,
      deband: finalWinner.preset === 'off' ? false : baseSelected.deband,
      motionMode: finalWinner.motionMode,
      gpuName,
      fps: finalWinner.fps,
      drops: finalWinner.drops,
      testedAt: Date.now(),
    };

    const selectedConfig: DesktopEnhancerSettings = {
      enabled: finalWinner.upscaler !== 'off' || finalWinner.motionMode !== 'off',
      upscaler: calibratedProfile.upscaler,
      sharpness: calibratedProfile.sharpness,
      deband: calibratedProfile.deband,
      motionMode: calibratedProfile.motionMode,
      autoCalibrated: true,
      calibratedProfile,
    };

    return {
      gpuName,
      isRtx,
      hasRife,
      targetFps: CALIBRATION_TARGET_FPS,
      summary: describeCalibratedProfile(calibratedProfile, false),
      summaryAr: describeCalibratedProfile(calibratedProfile, true),
      selected: finalWinner,
      selectedConfig,
      results,
      warnings,
    };
  } finally {
    unlistenState();
    unlistenLoaded();
    unlistenWarning();
    try {
      await desktopBridge.mpvStop();
    } catch {
      /* the controller may already be gone */
    }
    await new Promise((resolve) => window.setTimeout(resolve, 250));
    if (enteredFullscreen) {
      try {
        await desktopBridge.setPlayerFullscreen(false);
      } catch {
        /* best effort */
      }
    }
  }
}
