import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { desktopBridge } from '../native/desktopBridge';
import { isWindowsDesktop } from '../native/platform';
import { useGpuCalibration } from '../player/enhancer/useGpuCalibration';
import type { Route } from '../router';
import { GpuCalibrationOverlay } from './GpuCalibrationOverlay';
import { Sparkles, X } from './Icons';

const DISMISS_KEY = 'nexus:dismissAutoCalPrompt';

/**
 * Non-intrusive GPU calibration prompt for uncalibrated desktop PCs (or when
 * the GPU adapter changes). Never hijacks the screen into forced fullscreen on
 * startup — the user can start the 1-click benchmark when ready or dismiss it.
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
  const [promptOpen, setPromptOpen] = useState(false);

  const { calibration, startCalibration, cancelCalibration, closeCalibration } = useGpuCalibration({
    ar,
    isRtx: gpu?.isRtx,
    onCancelled: () => {
      try {
        localStorage.setItem(DISMISS_KEY, '1');
      } catch {
        /* ignore */
      }
    },
  });

  useEffect(() => {
    if (!engineReady || !isWindowsDesktop()) return;
    if (route.name === 'watch' || route.name === 'discord' || route.name === 'settings') return;
    if (typeof window !== 'undefined' && window.location.hash.includes('calibrate=1')) return;
    try {
      if (localStorage.getItem(DISMISS_KEY) === '1') return;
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
        if (!cancelled) setPromptOpen(true);
      }, 1200);
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [engineReady, route.name]);

  useEffect(() => {
    if (calibration?.status !== 'done') return;
    const t = window.setTimeout(() => closeCalibration(), 2200);
    return () => window.clearTimeout(t);
  }, [calibration?.status, closeCalibration]);

  const dismissPrompt = () => {
    setPromptOpen(false);
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* ignore */
    }
  };

  if (calibration) {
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

  if (!promptOpen || route.name === 'watch' || route.name === 'discord') return null;

  return (
    <aside
      dir={ar ? 'rtl' : 'ltr'}
      role="region"
      aria-label={ar ? 'معايرة جودة الفيديو' : 'GPU Video Quality Optimization'}
      className="fixed bottom-20 end-4 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-gilt/35 bg-coal/95 p-4 shadow-[0_20px_50px_rgba(0,0,0,0.8)] backdrop-blur-md animate-fade sm:bottom-5"
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-gilt/35 bg-gilt/15 text-gilt">
          <Sparkles className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-bone">
            {ar ? 'ضبط أعلى جودة عرض لجهازك' : 'Optimize Cinema Quality for Your GPU'}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-dust">
            {gpu?.name
              ? (ar
                  ? `اختبار سريع لكرت ${gpu.name} لضمان أعلى وضوح بدون تقطيع.`
                  : `Quick benchmark for ${gpu.name} to lock peak sharpness with 0 drops.`)
              : (ar
                  ? 'اختبار سريع لكرت الشاشة لضمان أعلى وضوح وسلاسة.'
                  : 'Quick GPU test for peak sharpness and smooth playback.')}
          </p>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setPromptOpen(false);
                void startCalibration();
              }}
              className="rounded-lg bg-gilt px-3 py-1.5 text-[11px] font-bold text-ink transition hover:brightness-110"
            >
              {ar ? 'اختبار تلقائي' : 'Auto-Optimize'}
            </button>
            <button
              type="button"
              onClick={dismissPrompt}
              className="rounded-lg border border-white/12 px-2.5 py-1.5 text-[11px] font-medium text-dust transition hover:bg-white/10 hover:text-bone"
            >
              {ar ? 'لاحقاً' : 'Later'}
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={dismissPrompt}
          aria-label={ar ? 'إغلاق' : 'Close'}
          className="rounded-lg p-1 text-dust transition hover:bg-white/10 hover:text-bone"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
