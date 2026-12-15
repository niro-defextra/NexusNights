import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { checkForUpdate, installUpdate, type UpdateCheckResult } from '../native/updates';

/**
 * Quiet startup notice for signed desktop updates. The full controls live in
 * Settings; this keeps fixes flowing to people who never open settings.
 */
export function UpdateBanner() {
  const { lang } = useI18n();
  const ar = lang === 'ar';
  const [pending, setPending] = useState<UpdateCheckResult | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    // Let engine startup and first paint settle before touching the network.
    const timer = window.setTimeout(() => {
      void checkForUpdate()
        .then((result) => {
          if (active && result) setPending(result);
        })
        .catch(() => {
          /* endpoint may be temporarily unavailable; stay silent */
        });
    }, 9000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  if (!pending || dismissed) return null;

  const dismiss = () => {
    void pending.update.close().catch(() => {});
    setDismissed(true);
  };

  const install = async () => {
    setInstalling(true);
    setFailed(false);
    try {
      await installUpdate(pending.update, setProgress);
    } catch {
      setInstalling(false);
      setFailed(true);
    }
  };

  return (
    <aside
      className="fixed bottom-6 right-6 z-[70] w-[min(92vw,360px)] rounded-xl border border-gilt/35 bg-coal/95 p-4 shadow-[0_24px_70px_rgba(0,0,0,0.65)] backdrop-blur"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-display text-sm font-bold text-gilt">
            {ar ? `تحديث ${pending.version} متاح` : `Update ${pending.version} available`}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-dust">
            {ar
              ? 'نسخة موقّعة جديدة جاهزة للتثبيت مع الحفاظ على بياناتك.'
              : 'A new signed build is ready and keeps your settings and watch history.'}
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          disabled={installing}
          aria-label={ar ? 'إغلاق' : 'Dismiss'}
          className="shrink-0 rounded-md px-1.5 text-dust/70 transition-colors hover:text-bone disabled:opacity-40"
        >
          ×
        </button>
      </div>

      {failed && (
        <p className="mt-2 text-[11px] text-blood-hot">
          {ar ? 'فشل التحديث. حاول مرة أخرى من الإعدادات.' : 'Update failed. Try again from Settings.'}
        </p>
      )}

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void install()}
          disabled={installing}
          className="min-h-8 rounded-lg bg-gilt px-3.5 text-xs font-bold text-ink transition-colors hover:bg-gilt/85 disabled:opacity-60"
        >
          {installing
            ? progress !== null
              ? ar ? `جارٍ التنزيل ${progress}%` : `Downloading ${progress}%`
              : ar ? 'جارٍ التثبيت…' : 'Installing…'
            : ar ? 'تحديث الآن' : 'Update now'}
        </button>
        <button
          type="button"
          onClick={dismiss}
          disabled={installing}
          className="min-h-8 rounded-lg border border-white/15 px-3 text-xs font-semibold text-dust transition-colors hover:text-bone disabled:opacity-40"
        >
          {ar ? 'لاحقاً' : 'Later'}
        </button>
      </div>
    </aside>
  );
}
