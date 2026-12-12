import type { DesktopEnhancerSettings } from '../api';
import type { EnhancerStats } from './enhancer/types';
import {
  applyEverydayMode,
  describeCalibratedProfile,
  matchEverydayMode,
  type EverydayEnhancerMode,
} from './enhancer/presets';

interface EnhancerMenuProps {
  lang: 'en' | 'ar';
  config: DesktopEnhancerSettings;
  stats?: EnhancerStats | null;
  onChange: (next: DesktopEnhancerSettings) => void;
  onOpenSettings?: () => void;
  onOptimize?: () => void;
}

export function EnhancerMenu({
  lang,
  config,
  onChange,
  onOpenSettings,
  onOptimize,
}: EnhancerMenuProps) {
  const ar = lang === 'ar';
  const activeMode = matchEverydayMode(config);
  const profileSummary = describeCalibratedProfile(
    config.calibratedProfile ?? (config.enabled && config.upscaler !== 'anime4k' ? config : undefined),
    ar,
  );

  const selectMode = (mode: EverydayEnhancerMode) => {
    onChange(applyEverydayMode(config, mode));
  };

  const modes: {
    id: EverydayEnhancerMode;
    title: string;
    hint: string;
    badge?: string;
  }[] = [
    {
      id: 'auto',
      title: ar ? 'تلقائي ذكي' : 'Smart Auto',
      badge: ar ? 'موصى به' : 'Recommended',
      hint: config.autoCalibrated
        ? profileSummary
        : ar
          ? 'يضبط أعلى جودة وسلاسة تلقائياً لجهازك'
          : 'Auto-tunes sharpest picture & smooth FPS for your PC',
    },
    {
      id: 'anime',
      title: ar ? 'وضع الأنمي' : 'Anime',
      hint: ar
        ? 'خطوط حادة وألوان نقية للرسوم المتحركة'
        : 'Crisp lines & clean animation colors',
    },
    {
      id: 'off',
      title: ar ? 'إيقاف' : 'Off',
      hint: ar ? 'الفيديو الأصلي بدون أي تحسينات' : 'Original untouched playback',
    },
  ];

  return (
    <div
      role="dialog"
      aria-label={ar ? 'محسّن السينما الذكي' : 'Smart Cinema Enhancer'}
      onClick={(e) => e.stopPropagation()}
      className="absolute bottom-[calc(100%+0.75rem)] end-0 z-30 w-[min(20rem,88cqw)] rounded-xl border border-white/12 bg-coal/95 p-3 shadow-[0_20px_50px_rgba(0,0,0,0.88)]"
    >
      {/* Header + single switch */}
      <div className="mb-2.5 flex items-center justify-between gap-3 border-b border-white/10 pb-2.5">
        <div className="min-w-0">
          <p className="text-xs font-semibold tracking-wide text-bone">
            {ar ? 'محسّن السينما الذكي' : 'Smart Enhancer'}
          </p>
          <p className="text-[10px] text-dust">
            {ar ? 'أفضل جودة وأعلى سلاسة تلقائياً' : 'Best picture & FPS, zero setup'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={config.enabled}
          aria-label={ar ? 'تفعيل محسّن السينما' : 'Toggle Cinema Enhancer'}
          onClick={() => selectMode(config.enabled ? 'off' : 'auto')}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
            config.enabled ? 'border-blood-hot bg-blood' : 'border-white/15 bg-crypt'
          }`}
        >
          <span
            className={`inline-block size-4.5 rounded-full bg-bone transition-transform ${
              config.enabled
                ? 'translate-x-5 rtl:-translate-x-5'
                : 'translate-x-0.5 rtl:-translate-x-0.5'
            }`}
          />
        </button>
      </div>

      {/* 3 clean everyday modes */}
      <div className="grid grid-cols-1 gap-1.5">
        {modes.map((m) => {
          const active = activeMode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => selectMode(m.id)}
              className={`rounded-lg border px-2.5 py-2 text-start transition-colors ${
                active
                  ? 'border-gilt/55 bg-gilt/12'
                  : 'border-white/10 bg-ink/70 hover:border-white/25 hover:bg-white/[0.06]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`text-xs font-semibold ${active ? 'text-gilt' : 'text-bone'}`}>
                  {m.title}
                </span>
                {m.badge && (
                  <span className="rounded-full border border-gilt/35 bg-gilt/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-gilt">
                    {m.badge}
                  </span>
                )}
              </div>
              <span className="mt-0.5 block text-[10px] leading-snug text-dust">{m.hint}</span>
            </button>
          );
        })}
      </div>

      {/* Minimal status & 1-click re-optimize */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-white/10 pt-2 text-[11px] text-dust">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          <span className={`size-1.5 shrink-0 rounded-full ${config.autoCalibrated ? 'bg-gilt' : 'bg-white/30'}`} />
          <span className="truncate">
            {config.autoCalibrated
              ? ar ? 'تمت المعايرة لهذا الجهاز' : 'Calibrated for this display'
              : ar ? 'جاهز للمعايرة التلقائية' : 'Ready to calibrate'}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-2.5">
          {onOptimize ? (
            <button
              type="button"
              onClick={onOptimize}
              className="font-semibold text-gilt hover:underline"
            >
              {ar ? 'اختبار الجهاز' : 'Auto-Test'}
            </button>
          ) : (
            onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="font-semibold text-gilt hover:underline"
              >
                {ar ? 'معايرة' : 'Optimize'}
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}
