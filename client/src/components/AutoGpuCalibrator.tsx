import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { desktopBridge } from '../native/desktopBridge';
import { isWindowsDesktop } from '../native/platform';
import { useGpuCalibration } from '../player/enhancer/useGpuCalibration';
import type { Route } from '../router';
import { GpuCalibrationOverlay } from './GpuCalibrationOverlay';

const SESSION_SKIP_KEY = 'nexus:skipAutoCal';

/**
 * Automatically benchmarks an uncalibrated desktop PC on first launch (or when
 * the GPU adapter changes) so everyday users get peak sharpness & smooth FPS
 * without touching settings. Skips quietly if launched straight into Watch or
 * Discord mode, or if the user presses Cancel.
 */
export function AutoGpuCalibrator({
  engineReady,
  route,
}: {
  engineReady: boolean;
  route: Route;
}) {
  const { lang } = useI18n();
  const ar = lang === 'ar';
  const [gpu, setGpu] = useState<{ name: string; isRtx: boolean } | null>(null);
  const startedRef = useRef(false);

  const { calibration, startCalibration, cancelCalibration, closeCalibration } = useGpuCalibration({
    ar,
    isRtx: gpu?.isRtx,
    onCancelled: () => {
      try {
        sessionStorage.setItem(SESSION_SKIP_KEY, '1');
      } catch {
        /* ignore */
      }
    },
  });

  useEffect(() => {
    if (!engineReady || !isWindowsDesktop()) return;
    if (route.name === 'watch' || route.name === 'discord') return;
    if (typeof window !== 'undefined' && window.location.hash.includes('calibrate=1')) return;
    if (startedRef.current) return;
    try {
      if (sessionStorage.getItem(SESSION_SKIP_KEY) === '1') return;
    } catch {
      /* ignore */
    }

    let cancelled = false;
    let timer = 0;

    void (async () => {
      const avail = await desktopBridge.mpvIsAvailable();
      if (!avail || cancelled) return;
      const info = await desktopBridge.mpvGpuInfo();
      if (cancelled) return;
      if (info) setGpu(info);

      const enh = desktopBridge.getEnhancerSettings();
      const gpuChanged =
        Boolean(info?.name) &&
        Boolean(enh.calibratedProfile?.gpuName) &&
        enh.calibratedProfile?.gpuName !== info?.name;
      if (enh.autoCalibrated && !gpuChanged) return;

      timer = window.setTimeout(() => {
        if (cancelled || startedRef.current) return;
        startedRef.current = true;
        void startCalibration();
      }, 650);
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [engineReady, route.name, startCalibration]);

  useEffect(() => {
    if (calibration?.status !== 'done') return;
    const t = window.setTimeout(() => closeCalibration(), 2200);
    return () => window.clearTimeout(t);
  }, [calibration?.status, closeCalibration]);

  if (!calibration) return null;

  return (
    <GpuCalibrationOverlay
      ar={ar}
      state={calibration}
      gpuName={gpu?.name}
      isRtx={gpu?.isRtx}
      onCancel={cancelCalibration}
      onClose={closeCalibration}
    />
  );
}
