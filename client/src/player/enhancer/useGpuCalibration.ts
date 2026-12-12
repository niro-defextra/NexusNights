import { useCallback, useEffect, useRef, useState } from 'react';
import type { CalibrationUiState } from '../../components/GpuCalibrationOverlay';
import { desktopBridge } from '../../native/desktopBridge';
import {
  isCalibrationCancelled,
  runGpuCalibration,
  type CalibrationReport,
} from './calibrate';

interface UseGpuCalibrationOptions {
  ar: boolean;
  isRtx?: boolean;
  onComplete?: (report: CalibrationReport) => void;
  onCancelled?: () => void;
  onError?: (message: string) => void;
}

export function useGpuCalibration({
  ar,
  isRtx,
  onComplete,
  onCancelled,
  onError,
}: UseGpuCalibrationOptions) {
  const [calibration, setCalibration] = useState<CalibrationUiState | null>(null);
  const [lastCalibration, setLastCalibration] = useState<CalibrationReport | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isRtxRef = useRef(isRtx);
  isRtxRef.current = isRtx;
  const callbacksRef = useRef({ onComplete, onCancelled, onError });
  callbacksRef.current = { onComplete, onCancelled, onError };

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      document.documentElement.classList.remove('is-calibrating', 'is-mpv-active');
    };
  }, []);

  const clearFlags = () => {
    document.documentElement.classList.remove('is-calibrating', 'is-mpv-active');
  };

  const startCalibration = useCallback(async (): Promise<CalibrationReport | null> => {
    if (abortRef.current) return null;
    const controller = new AbortController();
    abortRef.current = controller;
    document.documentElement.classList.add('is-calibrating', 'is-mpv-active');
    setCalibration({
      status: 'running',
      done: 0,
      total: isRtxRef.current ? 5 : 4,
      results: [],
    });

    try {
      const report = await runGpuCalibration({
        signal: controller.signal,
        onProgress: (progress) => {
          setCalibration((prev) => {
            if (!prev) return prev;
            if (progress.kind === 'prepare') {
              return {
                ...prev,
                activePreset: progress.preset,
                activeLabel: progress.label,
                activeLabelAr: progress.labelAr,
                total: progress.total,
              };
            }
            if (progress.kind === 'start') {
              return {
                ...prev,
                activePreset: progress.preset,
                activeLabel: progress.label,
                activeLabelAr: progress.labelAr,
                done: progress.index,
                total: progress.total,
              };
            }
            return {
              ...prev,
              activePreset: undefined,
              activeLabel: undefined,
              activeLabelAr: undefined,
              done: progress.index + 1,
              total: progress.total,
              results: [
                ...prev.results.filter((r) => r.id !== progress.result.id),
                progress.result,
              ],
            };
          });
        },
      });

      clearFlags();
      desktopBridge.setEnhancerSettings(report.selectedConfig, true);
      setLastCalibration(report);
      setCalibration({
        status: 'done',
        done: report.results.length,
        total: report.results.length,
        results: report.results,
        report,
      });
      callbacksRef.current.onComplete?.(report);
      return report;
    } catch (err) {
      clearFlags();
      if (isCalibrationCancelled(err)) {
        setCalibration(null);
        callbacksRef.current.onCancelled?.();
        return null;
      }
      const message =
        err instanceof Error
          ? err.message
          : ar
            ? 'تعذرت معايرة كرت الرسوميات.'
            : 'GPU calibration failed.';
      setCalibration((prev) =>
        prev
          ? { ...prev, status: 'error', error: message }
          : { status: 'error', done: 0, total: 0, results: [], error: message },
      );
      callbacksRef.current.onError?.(message);
      return null;
    } finally {
      abortRef.current = null;
    }
  }, [ar]);

  const cancelCalibration = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const closeCalibration = useCallback(() => {
    setCalibration(null);
  }, []);

  return {
    calibration,
    lastCalibration,
    startCalibration,
    cancelCalibration,
    closeCalibration,
  };
}
