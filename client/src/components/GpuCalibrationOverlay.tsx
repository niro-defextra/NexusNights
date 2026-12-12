import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { CalibrationReport, CalibrationResult } from '../player/enhancer/calibrate';
import type { EnhancerPresetId } from '../player/enhancer/presets';
import { enhancerPresetLabel } from '../player/enhancer/presets';

export interface CalibrationUiState {
  status: 'running' | 'done' | 'error';
  done: number;
  total: number;
  activePreset?: EnhancerPresetId;
  activeLabel?: string;
  activeLabelAr?: string;
  results: CalibrationResult[];
  report?: CalibrationReport;
  error?: string;
}

interface GpuCalibrationOverlayProps {
  ar: boolean;
  state: CalibrationUiState;
  gpuName?: string;
  isRtx?: boolean;
  onCancel: () => void;
  onClose: () => void;
}

function ResultRow({
  ar,
  result,
  selected,
}: {
  ar: boolean;
  result: CalibrationResult;
  selected: boolean;
}) {
  const perfect = result.drops === 0;
  return (
    <div
      className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${
        selected
          ? 'border-gilt/55 bg-gilt/10'
          : 'border-white/[0.07] bg-white/[0.03]'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={`inline-block size-1.5 shrink-0 rounded-full ${
            perfect ? 'bg-emerald-400' : 'bg-blood-hot'
          }`}
          aria-hidden="true"
        />
        <span className={`truncate text-xs font-semibold ${selected ? 'text-gilt' : 'text-bone'}`}>
          {ar ? result.labelAr : result.label}
        </span>
        {selected && (
          <span className="shrink-0 rounded-full border border-gilt/40 bg-gilt/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-gilt">
            {ar ? 'مُطبّق' : 'Applied'}
          </span>
        )}
      </div>
      <span
        className={`shrink-0 font-mono text-[10px] ${
          perfect ? 'text-emerald-300' : 'text-blood-hot'
        }`}
      >
        {result.drops === 0
          ? ar
            ? `${result.fps} إطار · 0 إسقاط`
            : `${result.fps} fps · 0 drops`
          : ar
            ? `${result.fps} إطار · ${result.drops} إسقاط`
            : `${result.fps} fps · ${result.drops} drops`}
      </span>
    </div>
  );
}

export function GpuCalibrationOverlay({
  ar,
  state,
  gpuName,
  isRtx,
  onCancel,
  onClose,
}: GpuCalibrationOverlayProps) {
  const running = state.status === 'running';
  const selected = state.report?.selected;
  const displayGpu = state.report?.gpuName || gpuName || '';
  const displayRtx = state.report?.isRtx ?? isRtx ?? false;
  const progress =
    state.status === 'done'
      ? 100
      : state.total > 0
        ? Math.max(3, Math.min(96, (state.done / state.total) * 100))
        : 4;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (running) onCancel();
      else onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, onCancel, running]);

  const statusLine = (() => {
    if (state.status === 'error') {
      return ar ? 'تعذّرت المعايرة' : 'Calibration could not finish';
    }
    if (state.status === 'done' && selected) {
      return ar
        ? `تم تطبيق ${selected.labelAr} تلقائياً`
        : `${selected.label} applied automatically`;
    }
    const activeTitle = ar
      ? state.activeLabelAr || (state.activePreset ? enhancerPresetLabel(state.activePreset, true) : '')
      : state.activeLabel || (state.activePreset ? enhancerPresetLabel(state.activePreset, false) : '');
    if (activeTitle) {
      return ar ? `جارٍ اختبار ${activeTitle}…` : `Testing ${activeTitle}…`;
    }
    return ar ? 'جارٍ تحضير اختبار 1080p60…' : 'Preparing the 1080p60 real test…';
  })();

  const activeResult = state.results.find((r) => r.id === state.activePreset || r.preset === state.activePreset);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ar ? 'معايرة كرت الرسوميات' : 'GPU calibration'}
      dir={ar ? 'rtl' : 'ltr'}
      className={`fixed inset-0 z-[300] flex flex-col justify-between overflow-hidden p-4 sm:p-7 ${
        running ? '' : 'bg-ink/95 backdrop-blur-sm'
      }`}
    >
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(0,0,0,0.05)_0%,rgba(0,0,0,0.18)_48%,rgba(0,0,0,0.72)_100%)]"
        aria-hidden="true"
      />

      {/* Top status card */}
      <div className="relative mx-auto w-full max-w-2xl rounded-2xl border border-white/12 bg-noir/95 p-4 shadow-[0_24px_70px_rgba(0,0,0,0.75)] backdrop-blur sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-gilt">
              <span className="relative flex size-2">
                {running && (
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-gilt/70" />
                )}
                <span className="relative inline-flex size-2 rounded-full bg-gilt" />
              </span>
              {ar ? 'معايرة GPU' : 'GPU Calibration'}
            </p>
            <h2 className="mt-2 font-display text-xl font-extrabold text-bone sm:text-2xl">
              {running
                ? ar
                  ? 'نجد أفضل إعداد لكرتك'
                  : 'Finding the best preset for your GPU'
                : state.status === 'done'
                  ? ar
                    ? 'اكتملت المعايرة'
                    : 'Calibration complete'
                  : ar
                    ? 'فشلت المعايرة'
                    : 'Calibration failed'}
            </h2>
            {displayGpu && (
              <p className="mt-1 truncate font-mono text-[11px] text-dust" title={displayGpu}>
                {displayGpu}
                {displayRtx ? ' · RTX VSR' : ''}
              </p>
            )}
          </div>
          <span className="rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 font-mono text-[10px] text-dust">
            {ar ? '1080p · 60 إطار' : '1080p · 60 fps'}
          </span>
        </div>

        <p className="mt-3 text-sm font-medium text-bone" aria-live="polite">
          {statusLine}
        </p>
        {running && (
          <p className="mt-1 text-xs leading-relaxed text-dust">
            {ar
              ? 'يختبر التطبيق أعلى جودة وأعلى سلاسة ممكنة لجهازك عبر فيديو 1080p60 حقيقي. تستغرق العملية حوالي 10–15 ثانية فقط.'
              : 'Testing picture sharpness and motion smoothness with a real 1080p60 stream. Takes about 10–15 seconds.'}
          </p>
        )}

        <div
          className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/10"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
        >
          <div
            className={`h-full rounded-full transition-[width] duration-500 ${
              state.status === 'error' ? 'bg-blood' : 'bg-gilt'
            }`}
            style={{ width: `${progress}%` }}
          />
        </div>

        {state.status === 'error' && state.error && (
          <p className="mt-3 rounded-lg border border-blood/35 bg-blood/10 px-3 py-2 text-xs leading-relaxed text-bone">
            {state.error}
          </p>
        )}
        {state.report && state.report.warnings.length > 0 && (
          <p className="mt-3 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
            {state.report.warnings[state.report.warnings.length - 1]}
          </p>
        )}
      </div>

      {/* Big center readout over the test pattern */}
      <div className="pointer-events-none relative mx-auto my-4 flex min-h-0 flex-1 flex-col items-center justify-center text-center">
        <p className="font-display text-[clamp(2rem,6vw,4.2rem)] font-extrabold leading-tight text-white drop-shadow-[0_6px_30px_rgba(0,0,0,0.95)]">
          {selected
            ? ar
              ? selected.labelAr
              : selected.label
            : ar
              ? state.activeLabelAr || (state.activePreset ? enhancerPresetLabel(state.activePreset, true) : 'تحضير')
              : state.activeLabel || (state.activePreset ? enhancerPresetLabel(state.activePreset, false) : 'Warming up')}
        </p>
        <p className="mt-3 max-w-md text-sm font-medium text-white/80 drop-shadow-[0_3px_16px_rgba(0,0,0,0.95)]">
          {state.status === 'done' && selected
            ? ar
              ? `${selected.seconds.toFixed(1)} ثانية · ${selected.drops} إطار مُسقط`
              : `${selected.seconds.toFixed(1)} s measured · ${selected.drops} frames dropped`
            : running
              ? ar
                ? 'شاهد خلف هذا النص: نمط اختبار 1080p حقيقي يعمل عبر كرت الرسوميات'
                : 'Behind this text: a real 1080p test pattern running through your GPU'
              : ''}
        </p>
        {running && activeResult && (
          <p className="mt-2 font-mono text-xs text-gilt">
            {activeResult.drops === 0
              ? ar
                ? 'لا إطارات مُسقطة حتى الآن'
                : '0 dropped frames so far'
              : ar
                ? `${activeResult.drops} إطارات مُسقطة`
                : `${activeResult.drops} dropped frames`}
          </p>
        )}
      </div>

      {/* Results + actions */}
      <div className="relative mx-auto w-full max-w-2xl rounded-2xl border border-white/12 bg-noir/95 p-4 shadow-[0_24px_70px_rgba(0,0,0,0.75)] backdrop-blur sm:p-5">
        {state.results.length > 0 && (
          <>
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-dust">
                {ar ? 'نتائج الاختبار' : 'Test results'}
              </p>
              <p className="text-[10px] text-dust">
                {ar
                  ? 'الأفضل = أعلى جودة بدون إسقاط'
                  : 'Best = sharpest with zero drops'}
              </p>
            </div>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {state.results.map((result) => (
                <ResultRow
                  key={result.id}
                  ar={ar}
                  result={result}
                  selected={selected?.id === result.id}
                />
              ))}
            </div>
          </>
        )}

        {state.status === 'done' && selected && (
          <p className="mt-3 text-[11px] leading-relaxed text-dust">
            {ar
              ? 'تم حفظ الإعداد في المحرك المحلي وتطبيقه على المشغل. يمكنك تغييره من القوائم أو إعادة المعايرة في أي وقت.'
              : 'Saved to the local engine and applied to the player. You can switch presets or recalibrate at any time.'}
          </p>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          {running ? (
            <button
              type="button"
              onClick={onCancel}
              className="min-h-10 rounded-lg border border-white/15 bg-white/[0.04] px-4 text-xs font-semibold text-bone transition-colors hover:border-white/30 hover:bg-white/[0.08]"
            >
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="min-h-10 rounded-lg border border-gilt/45 bg-gilt/12 px-5 text-xs font-bold text-gilt transition-colors hover:bg-gilt/20"
            >
              {ar ? 'تم' : 'Done'}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
