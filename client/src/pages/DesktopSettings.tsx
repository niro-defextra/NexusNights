import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type DesktopEnhancerSettings, type DesktopLogsPayload, type DesktopSettingsPayload } from '../api';
import type { ProviderStatusPublic } from '../api-types';
import { GpuCalibrationOverlay } from '../components/GpuCalibrationOverlay';
import { LanguagePicker } from '../components/LanguagePicker';
import { useI18n } from '../i18n';
import { DEFAULT_DESKTOP_ENHANCER, desktopBridge } from '../native/desktopBridge';
import { isWindowsDesktop } from '../native/platform';
import { checkForUpdate, currentAppVersion, installUpdate, type UpdateCheckResult } from '../native/updates';
import { useGpuCalibration } from '../player/enhancer/useGpuCalibration';
import {
  applyEverydayMode,
  describeCalibratedProfile,
  matchEverydayMode,
  type EverydayEnhancerMode,
} from '../player/enhancer/presets';
import { go } from '../router';

const DEFAULTS: DesktopSettingsPayload = {
  remoteBootstrapEnabled: true,
  remoteBootstrapUrl: 'https://nexusunights.tech/api/desktop/bootstrap',
  borrowRemoteKeys: true,
  tmdbApiKey: '',
  opensubtitlesApiKey: '',
  subdlApiKey: '',
  discordRpcEnabled: true,
  discordPrivacyMode: false,
  wakeLockEnabled: true,
  minimizeToTray: true,
  externalPlayerPath: '',
  localMediaFolders: [],
  enhancer: { ...DEFAULT_DESKTOP_ENHANCER },
  lastBootstrapStatus: 'default',
  lastBootstrapSyncAt: null,
  lastBootstrapError: null,
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function ToggleRow({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 border-b border-white/[0.06] last:border-b-0">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-sm font-semibold text-bone cursor-pointer">
          {label}
        </label>
        <p id={`${id}-hint`} className="mt-1 text-xs leading-relaxed text-dust">
          {hint}
        </p>
      </div>
      <label className="relative mt-0.5 inline-flex shrink-0 cursor-pointer items-center">
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-describedby={`${id}-hint`}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
        />
        <span className="h-6 w-11 rounded-full border border-white/15 bg-crypt transition-colors peer-checked:border-blood-hot peer-checked:bg-blood peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-gilt" />
        <span className="pointer-events-none absolute start-0.5 top-0.5 size-5 rounded-full bg-bone shadow transition-transform peer-checked:translate-x-5 rtl:peer-checked:-translate-x-5" />
      </label>
    </div>
  );
}

export function DesktopSettings() {
  const { lang } = useI18n();
  const ar = lang === 'ar';

  const [form, setForm] = useState<DesktopSettingsPayload>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [newFolder, setNewFolder] = useState('');
  const [revealKeys, setRevealKeys] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [engineInfo, setEngineInfo] = useState<{
    port: number;
    tmdbConfigured: boolean;
    libraryCount: { titles: number; media: number };
  } | null>(null);
  const [gpu, setGpu] = useState<{ name: string; isRtx: boolean; hasRife?: boolean } | null>(null);
  const [providers, setProviders] = useState<ProviderStatusPublic[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [providerBusy, setProviderBusy] = useState<string | null>(null);
  const [providerNotice, setProviderNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [logsFile, setLogsFile] = useState<'engine' | 'mpv'>('engine');
  const [logsOpen, setLogsOpen] = useState(false);
  const [logsData, setLogsData] = useState<DesktopLogsPayload | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsAuto, setLogsAuto] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logsCopied, setLogsCopied] = useState(false);
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(false);
  const [diagnosticsNote, setDiagnosticsNote] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [updateStatus, setUpdateStatus] = useState<
    'idle' | 'checking' | 'current' | 'available' | 'installing' | 'error'
  >('idle');
  const [pendingUpdate, setPendingUpdate] = useState<UpdateCheckResult | null>(null);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);

  const {
    calibration,
    lastCalibration,
    startCalibration,
    cancelCalibration,
    closeCalibration,
  } = useGpuCalibration({
    ar,
    isRtx: gpu?.isRtx,
    onComplete: (report) => {
      setForm((prev) => ({ ...prev, enhancer: report.selectedConfig }));
    },
    onCancelled: () => {
      setFeedback({
        kind: 'err',
        text: ar
          ? 'تم إلغاء الاختبار. لم يتم تغيير أي إعداد.'
          : 'Optimization test cancelled. Your settings were not changed.',
      });
    },
    onError: () => {
      setFeedback({
        kind: 'err',
        text: ar
          ? 'تعذر إكمال الاختبار. إعداداتك السابقة ما زالت مستخدمة.'
          : 'Optimization test could not finish. Your previous settings are still active.',
      });
    },
  });

  const loadAll = async (signal?: AbortSignal) => {
    try {
      const [settings, health] = await Promise.all([
        api.desktopSettings(signal),
        api.desktopHealth(signal).catch(() => null),
      ]);
      setForm({
        ...DEFAULTS,
        ...settings,
        enhancer: { ...DEFAULT_DESKTOP_ENHANCER, ...(settings.enhancer ?? {}) },
      });
      if (health) {
        setEngineInfo({
          port: health.port,
          tmdbConfigured: health.tmdbConfigured,
          libraryCount: health.libraryCount,
        });
      }
    } catch {
      if (!signal?.aborted) {
        setFeedback({
          kind: 'err',
          text: ar
            ? 'تعذر الاتصال بالمحرك المحلي على هذا الجهاز. تأكد من تشغيل خدمة سطح المكتب.'
            : 'Could not reach the local desktop engine. Ensure the background engine is running.',
        });
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  };

  const windowsEnhancerSupported = isWindowsDesktop();

  useEffect(() => {
    const ac = new AbortController();
    void loadAll(ac.signal);
    if (windowsEnhancerSupported) {
      void desktopBridge.mpvGpuInfo().then(setGpu).catch(() => {});
    }
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowsEnhancerSupported]);

  useEffect(() => {
    const ac = new AbortController();
    setProvidersLoading(true);
    api
      .desktopProviders(ac.signal)
      .then((res) => setProviders(res.providers))
      .catch(() => {
        if (ac.signal.aborted) return;
        setProviderNotice({
          kind: 'err',
          text: ar ? 'تعذر تحميل قائمة مزودات البث.' : 'Could not load the streaming provider list.',
        });
      })
      .finally(() => setProvidersLoading(false));
    return () => ac.abort();
  }, [ar]);

  useEffect(() => {
    if (loading || !windowsEnhancerSupported || !window.location.hash.includes('calibrate=1')) return;
    window.location.hash = '#/settings';
    setFeedback(null);
    void startCalibration();
  }, [loading, windowsEnhancerSupported, startCalibration]);

  const handleCalibrate = async () => {
    if (!windowsEnhancerSupported || calibration?.status === 'running') return;
    setFeedback(null);
    await startCalibration();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    const pendingFolder = newFolder.trim();
    const nextFolders =
      pendingFolder && !form.localMediaFolders.includes(pendingFolder)
        ? [...form.localMediaFolders, pendingFolder]
        : form.localMediaFolders;
    const payload = { ...form, localMediaFolders: nextFolders };
    try {
      const res = await api.saveDesktopSettings(payload);
      setForm({
        ...DEFAULTS,
        ...res.settings,
        enhancer: { ...DEFAULT_DESKTOP_ENHANCER, ...(res.settings.enhancer ?? {}) },
      });
      if (pendingFolder) setNewFolder('');
      await desktopBridge.syncPreferences({
        discordRpcEnabled: res.settings.discordRpcEnabled,
        discordPrivacyMode: res.settings.discordPrivacyMode,
        wakeLockEnabled: res.settings.wakeLockEnabled,
        minimizeToTray: res.settings.minimizeToTray,
        externalPlayerPath: res.settings.externalPlayerPath,
        enhancer: res.settings.enhancer,
      });
      const health = await api.desktopHealth().catch(() => null);
      if (health) {
        setEngineInfo({
          port: health.port,
          tmdbConfigured: health.tmdbConfigured,
          libraryCount: health.libraryCount,
        });
      }
      setFeedback({
        kind: 'ok',
        text: ar ? 'تم حفظ الإعدادات وتطبيقها محلياً بنجاح.' : 'Settings saved and applied locally.',
      });
    } catch {
      setFeedback({
        kind: 'err',
        text: ar ? 'فشل حفظ الإعدادات. حاول مرة أخرى.' : 'Failed to save settings. Please try again.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSyncBootstrap = async () => {
    setSyncing(true);
    setFeedback(null);
    try {
      await api.saveDesktopSettings({
        remoteBootstrapEnabled: form.remoteBootstrapEnabled,
        remoteBootstrapUrl: form.remoteBootstrapUrl,
        borrowRemoteKeys: form.borrowRemoteKeys,
      });
      const res = await api.desktopSyncBootstrap();
      setForm((prev) => ({
        ...prev,
        lastBootstrapStatus: res.status,
        lastBootstrapSyncAt: res.lastSyncAt,
        lastBootstrapError: res.error ?? null,
      }));
      setFeedback({
        kind: res.status === 'synced' ? 'ok' : 'err',
        text:
          res.status === 'synced'
            ? ar
              ? 'تمت مزامنة الإعدادات والمفاتيح الافتراضية من nexusunights.tech.'
              : 'Synced remote defaults from nexusunights.tech.'
            : ar
              ? 'الخادم البعيد غير متاح حالياً — التطبيق يعمل بالقيم الافتراضية المخزنة محلياً.'
              : 'Remote host unreachable — running cleanly on local cached defaults.',
      });
    } catch {
      setFeedback({
        kind: 'err',
        text: ar ? 'تعذرت المزامنة حالياً، الإعدادات المحلية ما زالت فعّالة.' : 'Sync failed; local defaults remain active.',
      });
    } finally {
      setSyncing(false);
    }
  };

  const addTypedFolder = () => {
    const candidate = newFolder.trim();
    if (!candidate) return;
    if (!form.localMediaFolders.includes(candidate)) {
      setForm((prev) => ({ ...prev, localMediaFolders: [...prev.localMediaFolders, candidate] }));
    }
    setNewFolder('');
  };

  const handleBrowseFolder = async () => {
    const picked = await desktopBridge.pickFolder();
    const candidate = (picked || '').trim();
    if (!candidate) return;
    if (!form.localMediaFolders.includes(candidate)) {
      setForm((prev) => ({ ...prev, localMediaFolders: [...prev.localMediaFolders, candidate] }));
    }
  };

  const handleScanNow = async () => {
    setScanning(true);
    setFeedback(null);
    try {
      await api.saveDesktopSettings({ localMediaFolders: form.localMediaFolders });
      await api.desktopScanLibrary();
      const health = await api.desktopHealth().catch(() => null);
      if (health) {
        setEngineInfo({
          port: health.port,
          tmdbConfigured: health.tmdbConfigured,
          libraryCount: health.libraryCount,
        });
      }
      setFeedback({
        kind: 'ok',
        text: ar ? 'تم فحص المجلدات المحلية وتحديث المكتبة.' : 'Local folders scanned and library updated.',
      });
    } catch {
      setFeedback({
        kind: 'err',
        text: ar ? 'تعذر فحص المجلدات المحلية.' : 'Failed to scan local folders.',
      });
    } finally {
      setScanning(false);
    }
  };

  const handleToggleProvider = async (provider: ProviderStatusPublic) => {
    setProviderBusy(`toggle:${provider.id}`);
    setProviderNotice(null);
    try {
      const res = await api.desktopToggleProvider(provider.id, !provider.isEnabled);
      setProviders((prev) =>
        prev.map((item) =>
          item.id === provider.id
            ? res.status ?? { ...item, isEnabled: res.isEnabled }
            : item,
        ),
      );
      setProviderNotice({
        kind: 'ok',
        text: res.isEnabled
          ? ar
            ? `${provider.name} مفعّل الآن.`
            : `${provider.name} is now enabled.`
          : ar
            ? `${provider.name} معطّل الآن.`
            : `${provider.name} is now disabled.`,
      });
    } catch {
      setProviderNotice({
        kind: 'err',
        text: ar ? `تعذر تغيير حالة ${provider.name}.` : `Could not change ${provider.name}.`,
      });
    } finally {
      setProviderBusy(null);
    }
  };

  const handleTestProvider = async (provider: ProviderStatusPublic) => {
    setProviderBusy(`test:${provider.id}`);
    setProviderNotice(null);
    try {
      const res = await api.desktopTestProvider(provider.id);
      setProviderNotice({
        kind: res.success ? 'ok' : 'err',
        text: res.success
          ? ar
            ? `${provider.name}: تم العثور على ${res.sourceCount} مصدر خلال ${res.durationMs} مللي ثانية.`
            : `${provider.name}: ${res.sourceCount} source(s) found in ${res.durationMs} ms.`
          : ar
            ? `${provider.name}: ${res.error || 'لم يتم العثور على مصدر.'}`
            : `${provider.name}: ${res.error || 'No playable source found.'}`,
      });
      const list = await api.desktopProviders().catch(() => null);
      if (list) setProviders(list.providers);
    } catch {
      setProviderNotice({
        kind: 'err',
        text: ar ? `فشل فحص ${provider.name}.` : `${provider.name} test failed.`,
      });
    } finally {
      setProviderBusy(null);
    }
  };

  const handleResetProviderCooldowns = async () => {
    setProviderBusy('reset');
    setProviderNotice(null);
    try {
      const res = await api.desktopResetProviderCooldowns();
      setProviders(res.providers);
      setProviderNotice({
        kind: 'ok',
        text: ar
          ? 'تم تصفير فترات الانتظار وسجل الأعطال لجميع المزودات.'
          : 'Provider cooldowns and failure history were reset.',
      });
    } catch {
      setProviderNotice({
        kind: 'err',
        text: ar ? 'تعذر تصفير فترات الانتظار.' : 'Could not reset provider cooldowns.',
      });
    } finally {
      setProviderBusy(null);
    }
  };

  const logsReqSeqRef = useRef(0);
  const refreshLogs = async (silent = false, targetFile = logsFile) => {
    const seq = ++logsReqSeqRef.current;
    if (!silent) setLogsLoading(true);
    setLogsError(null);
    try {
      const data = await api.desktopLogs(targetFile, 500);
      if (seq !== logsReqSeqRef.current) return;
      setLogsData(data);
    } catch {
      if (seq !== logsReqSeqRef.current) return;
      setLogsError(ar ? 'تعذر قراءة ملف السجل.' : 'Could not read the log file.');
    } finally {
      if (!silent && seq === logsReqSeqRef.current) setLogsLoading(false);
    }
  };

  const copyLogs = async () => {
    try {
      await navigator.clipboard.writeText(logsData?.text || '');
      setLogsCopied(true);
      window.setTimeout(() => setLogsCopied(false), 1800);
    } catch {
      setLogsError(ar ? 'تعذر نسخ السجل إلى الحافظة.' : 'Could not copy the log to the clipboard.');
    }
  };

  const exportDiagnostics = async () => {
    setDiagnosticsBusy(true);
    setDiagnosticsNote(null);
    try {
      const text = await api.desktopDiagnostics();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const link = document.createElement('a');
      link.href = url;
      link.download = `NexusNights-Diagnostics-${stamp}.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      setDiagnosticsNote(ar ? 'تم حفظ ملف التشخيص في التنزيلات.' : 'Diagnostics saved to your downloads.');
    } catch {
      setDiagnosticsNote(ar ? 'تعذر إنشاء ملف التشخيص.' : 'Could not create the diagnostics file.');
    } finally {
      setDiagnosticsBusy(false);
    }
  };

  const runUpdateCheck = async (silent = false) => {
    if (!silent) setUpdateStatus('checking');
    try {
      const version = await currentAppVersion();
      if (!version) {
        setUpdateStatus('idle');
        return;
      }
      setAppVersion(version);
      const result = await checkForUpdate();
      if (result) {
        setPendingUpdate(result);
        setUpdateStatus('available');
      } else {
        setPendingUpdate(null);
        setUpdateStatus('current');
      }
    } catch {
      if (!silent) setUpdateStatus('error');
    }
  };

  const applyUpdate = async () => {
    if (!pendingUpdate) return;
    setUpdateStatus('installing');
    setUpdateProgress(null);
    try {
      await installUpdate(pendingUpdate.update, setUpdateProgress);
    } catch {
      setUpdateStatus('error');
    }
  };

  useEffect(() => {
    void currentAppVersion().then((version) => {
      if (version) setAppVersion(version);
    });
    void runUpdateCheck(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!logsOpen) return;
    void refreshLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logsOpen, logsFile]);

  useEffect(() => {
    if (!logsOpen || !logsAuto) return;
    const id = window.setInterval(() => {
      void refreshLogs(true);
    }, 3000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logsOpen, logsAuto, logsFile]);

  const bootstrapBadge = (() => {
    const s = form.lastBootstrapStatus ?? 'default';
    if (s === 'synced') return { label: ar ? 'متزامن' : 'Synced', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' };
    if (s === 'cached') return { label: ar ? 'نسخة مخزنة محلياً' : 'Cached Local', cls: 'border-gilt/40 bg-gilt/10 text-gilt' };
    if (s === 'offline') return { label: ar ? 'وضع الأوفلاين' : 'Offline Fallback', cls: 'border-blood/40 bg-blood/15 text-blood-hot' };
    return { label: ar ? 'الإعدادات الافتراضية' : 'Built-in Defaults', cls: 'border-white/15 bg-white/5 text-dust' };
  })();

  return (
    <div
      dir={ar ? 'rtl' : 'ltr'}
      className="mx-auto max-w-3xl px-[var(--pad)] pt-[calc(var(--header-h)+2.25rem)] pb-16"
    >
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-6">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-bone">
            {ar ? 'إعدادات تطبيق ويندوز المستقل' : 'Windows Desktop Settings'}
          </h1>
          <p className="mt-2 max-w-[65ch] text-sm leading-relaxed text-dust">
            {ar
              ? 'يعمل هذا التطبيق محلياً بالكامل على جهازك بدون الحاجة لغرف المشاهدة أو خادم خارجي. يمكنك إدخال مفاتيحك الخاصة أو استعارة الإعدادات من nexusunights.tech عندما يكون متاحاً.'
              : 'This desktop client runs locally on your machine with no Watch Together overhead. Use NexusNights cloud defaults when online, or enter your own API keys for full independence.'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => go.home()}
          className="rounded-lg border border-white/12 bg-white/[0.04] px-4 py-2 text-xs font-semibold text-bone transition-colors hover:border-gilt/50 hover:text-gilt"
        >
          {ar ? 'العودة للمكتبة' : 'Back to Library'}
        </button>
      </div>

      {/* Live Engine Summary Strip */}
      <div className="mb-8 flex flex-wrap items-center gap-3 rounded-xl border border-white/[0.08] bg-coal/80 px-4 py-3 text-xs text-dust">
        <span className="font-semibold text-bone">
          {ar ? 'المحرك المحلي:' : 'Local Engine:'}
        </span>
        <span className="font-mono text-gilt">127.0.0.1:{engineInfo?.port ?? 38421}</span>
        <span className="text-white/20" aria-hidden="true">|</span>
        <span>
          TMDB:{' '}
          <strong className={engineInfo?.tmdbConfigured ? 'text-emerald-300' : 'text-blood-hot'}>
            {engineInfo?.tmdbConfigured ? (ar ? 'مفعّل' : 'Active') : ar ? 'بدون مفتاح' : 'Missing Key'}
          </strong>
        </span>
        <span className="text-white/20" aria-hidden="true">|</span>
        <span>
          {ar ? 'العناوين المحلية:' : 'Local Titles:'}{' '}
          <strong className="font-mono text-bone">{engineInfo?.libraryCount.titles ?? 0}</strong>
        </span>
        <span className={`ms-auto inline-flex items-center rounded-full border px-2.5 py-0.5 text-[0.7rem] font-semibold ${bootstrapBadge.cls}`}>
          {bootstrapBadge.label}
        </span>
      </div>

      {feedback && (
        <div
          role="status"
          aria-live="polite"
          className={`mb-6 rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-blood/40 bg-blood/15 text-bone'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {loading ? (
        <div className="space-y-4">
          <div className="skeleton h-32 rounded-xl" />
          <div className="skeleton h-48 rounded-xl" />
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-8" aria-label={ar ? 'إعدادات التطبيق' : 'Application settings'}>
          {/* Language is applied immediately and is not part of the saved desktop settings. */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'اللغة' : 'Language'}
            </legend>
            <p className="mb-4 text-xs leading-relaxed text-dust/80">
              {ar
                ? 'لغة واجهة هذا التطبيق على هذا الجهاز. تتبع الزيارة الأولى بلدك، ويُطبّق الاختيار فورًا.'
                : 'The interface language for this app on this device. First visits follow your country; changes apply immediately.'}
            </p>
            <LanguagePicker />
          </fieldset>

          {/* Section 1: Remote Sync & Borrowed Keys */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'المزامنة السحابية والقيم الافتراضية' : 'Remote Bootstrap & Cloud Assist'}
            </legend>

            <ToggleRow
              id="remoteBootstrapEnabled"
              label={ar ? 'تحديث القيم الافتراضية من nexusunights.tech' : 'Sync defaults from nexusunights.tech'}
              hint={
                ar
                  ? 'يسحب قائمة المزودات وقنوات الرياضة المحدّثة عند التوفر، ويعتمد على الكاش المحلي تلقائياً عند توقف السيرفر.'
                  : 'Fetches updated provider rules and sports channels when reachable, falling back silently to cached defaults when offline.'
              }
              checked={form.remoteBootstrapEnabled}
              onChange={(v) => setForm((p) => ({ ...p, remoteBootstrapEnabled: v }))}
            />

            <ToggleRow
              id="borrowRemoteKeys"
              label={ar ? 'استعارة مفاتيح الميتاداتا والترجمة عند التوفر' : 'Borrow metadata & subtitle keys when online'}
              hint={
                ar
                  ? 'يستعير مفاتيح TMDB والترجمة تلقائياً من السيرفر إذا لم تُدخل مفاتيحك الخاصة بالأسفل.'
                  : 'Automatically uses NexusNights remote defaults when your personal API keys below are left blank.'
              }
              checked={form.borrowRemoteKeys}
              onChange={(v) => setForm((p) => ({ ...p, borrowRemoteKeys: v }))}
            />

            <div className="mt-4 flex flex-col gap-2">
              <label htmlFor="remoteBootstrapUrl" className="text-xs font-semibold text-bone">
                {ar ? 'رابط Bootstrap الافتراضي' : 'Bootstrap Endpoint URL'}
              </label>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  id="remoteBootstrapUrl"
                  name="remoteBootstrapUrl"
                  type="url"
                  dir="ltr"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="none"
                  value={form.remoteBootstrapUrl}
                  onChange={(e) => setForm((p) => ({ ...p, remoteBootstrapUrl: e.target.value }))}
                  className="min-h-11 flex-1 rounded-lg border border-white/12 bg-coal px-3.5 text-sm font-mono text-bone placeholder:text-dust/50 focus:border-gilt focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleSyncBootstrap()}
                  disabled={syncing}
                  className="min-h-11 shrink-0 rounded-lg border border-gilt/35 bg-gilt/10 px-4 text-xs font-semibold text-gilt transition-colors hover:bg-gilt/20 disabled:opacity-50"
                >
                  {syncing ? (ar ? 'جارٍ الفحص…' : 'Syncing…') : ar ? 'مزامنة الآن' : 'Sync Now'}
                </button>
              </div>
              {form.lastBootstrapError && (
                <p className="text-xs text-dust/80">
                  {ar ? 'آخر ملاحظة:' : 'Last note:'} <span className="font-mono">{form.lastBootstrapError}</span>
                </p>
              )}
            </div>
          </fieldset>

          {/* Section 2: Personal API Keys */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'مفاتيح الـ API الخاصة (للتشغيل المستقل 100%)' : 'Personal API Keys (100% Standalone)'}
            </legend>

            <div className="mb-4 flex items-center justify-between gap-2">
              <p className="text-xs leading-relaxed text-dust">
                {ar
                  ? 'إذا كان السيرفر متوقفاً أو أردت استقلالية تامة، أدخل مفاتيحك هنا وستُحفظ محلياً على جهازك فقط.'
                  : 'Enter your own keys to bypass remote servers completely. Stored locally on your PC only.'}
              </p>
              <button
                type="button"
                onClick={() => setRevealKeys((v) => !v)}
                className="shrink-0 rounded border border-white/12 px-2.5 py-1 text-xs font-medium text-dust hover:border-white/25 hover:text-bone"
              >
                {revealKeys ? (ar ? 'إخفاء' : 'Hide') : ar ? 'إظهار' : 'Reveal'}
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label htmlFor="tmdbApiKey" className="block text-xs font-semibold text-bone mb-1.5">
                  TMDB API Key <span className="text-dust font-normal">({ar ? 'اختياري إذا كانت الاستعارة متاحة' : 'v3 key or v4 token'})</span>
                </label>
                <input
                  id="tmdbApiKey"
                  name="tmdbApiKey"
                  type={revealKeys ? 'text' : 'password'}
                  dir="ltr"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="none"
                  autoComplete="off"
                  placeholder="eyJhbGciOi... / 32-char v3 key"
                  value={form.tmdbApiKey}
                  onChange={(e) => setForm((p) => ({ ...p, tmdbApiKey: e.target.value }))}
                  className="min-h-11 w-full rounded-lg border border-white/12 bg-coal px-3.5 text-sm font-mono text-bone placeholder:text-dust/40 focus:border-gilt focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="opensubtitlesApiKey" className="block text-xs font-semibold text-bone mb-1.5">
                    OpenSubtitles API Key
                  </label>
                  <input
                    id="opensubtitlesApiKey"
                    name="opensubtitlesApiKey"
                    type={revealKeys ? 'text' : 'password'}
                    dir="ltr"
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="none"
                    autoComplete="off"
                    value={form.opensubtitlesApiKey}
                    onChange={(e) => setForm((p) => ({ ...p, opensubtitlesApiKey: e.target.value }))}
                    className="min-h-11 w-full rounded-lg border border-white/12 bg-coal px-3.5 text-sm font-mono text-bone focus:border-gilt focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="subdlApiKey" className="block text-xs font-semibold text-bone mb-1.5">
                    SubDL API Key <span className="text-dust font-normal">({ar ? 'ترجمات عربية' : 'Arabic subs'})</span>
                  </label>
                  <input
                    id="subdlApiKey"
                    name="subdlApiKey"
                    type={revealKeys ? 'text' : 'password'}
                    dir="ltr"
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="none"
                    autoComplete="off"
                    value={form.subdlApiKey}
                    onChange={(e) => setForm((p) => ({ ...p, subdlApiKey: e.target.value }))}
                    className="min-h-11 w-full rounded-lg border border-white/12 bg-coal px-3.5 text-sm font-mono text-bone focus:border-gilt focus:outline-none"
                  />
                </div>
              </div>
            </div>
          </fieldset>

          {/* Section 2.5: Streaming Provider Controls */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'مزودات البث' : 'Streaming Providers'}
            </legend>
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <p className="max-w-[60ch] text-xs leading-relaxed text-dust">
                {ar
                  ? 'تحكم في المصادر التي يحاول المحرك المحلي استخدامها. عند تعطيل مزود لن يُجرّب أثناء تشغيل الأفلام أو الحلقات.'
                  : 'Choose which sources the local engine may try. Disabled providers are skipped for every movie and episode.'}
              </p>
              <button
                type="button"
                onClick={() => void handleResetProviderCooldowns()}
                disabled={providerBusy === 'reset'}
                className="min-h-9 shrink-0 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
              >
                {providerBusy === 'reset'
                  ? ar ? 'جارٍ التصفير…' : 'Resetting…'
                  : ar ? 'تصفير فترات الانتظار' : 'Reset Cooldowns'}
              </button>
            </div>

            {providerNotice && (
              <div
                role="status"
                aria-live="polite"
                className={`mb-4 rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                  providerNotice.kind === 'ok'
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                    : 'border-blood/40 bg-blood/15 text-bone'
                }`}
              >
                {providerNotice.text}
              </div>
            )}

            {providersLoading ? (
              <div className="space-y-2">
                <div className="skeleton h-16 rounded-lg" />
                <div className="skeleton h-16 rounded-lg" />
              </div>
            ) : providers.length === 0 ? (
              <p className="text-xs text-dust">
                {ar ? 'لا توجد مزودات مسجلة في هذا المحرك.' : 'No providers are registered in this engine.'}
              </p>
            ) : (
              <ul className="space-y-2">
                {providers.map((provider) => {
                  const toggleBusy = providerBusy === `toggle:${provider.id}`;
                  const testBusy = providerBusy === `test:${provider.id}`;
                  return (
                    <li
                      key={provider.id}
                      className="rounded-lg border border-white/[0.07] bg-coal/80 p-3.5"
                    >
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <span
                          className={`size-2.5 shrink-0 rounded-full ${
                            provider.isEnabled ? 'bg-emerald-400' : 'bg-blood-hot'
                          }`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="text-sm font-semibold text-bone">{provider.name}</span>
                            <span dir="ltr" className="font-mono text-[10px] text-dust/70">
                              {provider.id}
                            </span>
                            {!provider.isSupported && (
                              <span className="rounded-full border border-white/15 bg-white/5 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-dust">
                                {ar ? 'غير مدعوم' : 'Unsupported'}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-dust">
                            {provider.inCooldown
                              ? ar ? 'في فترة انتظار بعد أعطال متكررة' : 'Cooling down after failures'
                              : ar ? 'جاهز للتجربة' : 'Ready to try'}
                            {provider.totalAttempts > 0 && (
                              <> · {ar ? 'نجاح' : 'Success'} {provider.successRate} · {ar ? 'صحة' : 'Health'} {provider.healthScore}</>
                            )}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleTestProvider(provider)}
                            disabled={testBusy || toggleBusy}
                            className="min-h-8 rounded-lg border border-white/12 bg-white/[0.04] px-3 text-[11px] font-semibold text-bone transition-colors hover:border-gilt/40 hover:text-gilt disabled:opacity-50"
                          >
                            {testBusy ? (ar ? 'جارٍ الفحص…' : 'Testing…') : ar ? 'فحص' : 'Test'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleProvider(provider)}
                            disabled={toggleBusy || testBusy}
                            aria-pressed={provider.isEnabled}
                            className={`min-h-8 min-w-20 rounded-lg border px-3 text-[11px] font-bold transition-colors disabled:opacity-50 ${
                              provider.isEnabled
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                                : 'border-blood/40 bg-blood/15 text-blood-hot hover:bg-blood/25'
                            }`}
                          >
                            {toggleBusy
                              ? ar ? 'جارٍ…' : 'Working…'
                              : provider.isEnabled
                                ? ar ? 'مفعّل' : 'Enabled'
                                : ar ? 'معطّل' : 'Disabled'}
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          {/* Section 2.6: Diagnostics & Logs */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'التشخيص وسجلات التشغيل' : 'Diagnostics & Logs'}
            </legend>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-[60ch] text-xs leading-relaxed text-dust">
                {ar
                  ? 'راجع سجل المحرك المحلي وسجل مشغل الفيديو لمعرفة سبب أي تعليق أو فشل في التشغيل.'
                  : 'Inspect the local engine and native player logs when playback stalls or a provider fails.'}
              </p>
              <button
                type="button"
                onClick={() => setLogsOpen((open) => !open)}
                aria-expanded={logsOpen}
                className="min-h-9 shrink-0 rounded-lg border border-white/15 bg-white/[0.05] px-3.5 text-xs font-semibold text-bone transition-colors hover:border-gilt/45 hover:text-gilt"
              >
                {logsOpen
                  ? ar ? 'إخفاء السجلات' : 'Hide Logs'
                  : ar ? 'عرض السجلات' : 'View Logs'}
              </button>
              <button
                type="button"
                onClick={() => void exportDiagnostics()}
                disabled={diagnosticsBusy}
                className="min-h-9 shrink-0 rounded-lg border border-gilt/35 bg-gilt/10 px-3.5 text-xs font-semibold text-gilt transition-colors hover:border-gilt/60 hover:bg-gilt/15 disabled:opacity-50"
              >
                {diagnosticsBusy
                  ? ar ? 'جارٍ التجهيز…' : 'Preparing…'
                  : ar ? 'تصدير التشخيص' : 'Export Diagnostics'}
              </button>
            </div>

            {diagnosticsNote && (
              <p role="status" className="mt-3 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-xs text-dust">
                {diagnosticsNote}
              </p>
            )}

            {logsOpen && (
              <div className="mt-4">
                <div className="flex flex-wrap items-center gap-2">
                  {(['engine', 'mpv'] as const).map((file) => (
                    <button
                      key={file}
                      type="button"
                      onClick={() => setLogsFile(file)}
                      aria-pressed={logsFile === file}
                      className={`min-h-8 rounded-lg border px-3 text-[11px] font-semibold transition-colors ${
                        logsFile === file
                          ? 'border-gilt/55 bg-gilt/12 text-gilt'
                          : 'border-white/12 bg-white/[0.04] text-dust hover:text-bone'
                      }`}
                    >
                      {file === 'engine'
                        ? ar ? 'المحرك' : 'Engine'
                        : ar ? 'المشغل (mpv)' : 'Player (mpv)'}
                    </button>
                  ))}
                  <span className="mx-1 h-4 w-px bg-white/10" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => void refreshLogs()}
                    disabled={logsLoading}
                    className="min-h-8 rounded-lg border border-white/12 bg-white/[0.04] px-3 text-[11px] font-semibold text-bone transition-colors hover:border-gilt/40 hover:text-gilt disabled:opacity-50"
                  >
                    {logsLoading ? (ar ? 'جارٍ التحديث…' : 'Refreshing…') : ar ? 'تحديث' : 'Refresh'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogsAuto((on) => !on)}
                    aria-pressed={logsAuto}
                    className={`min-h-8 rounded-lg border px-3 text-[11px] font-semibold transition-colors ${
                      logsAuto
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-white/12 bg-white/[0.04] text-dust hover:text-bone'
                    }`}
                  >
                    {ar ? 'تحديث تلقائي' : 'Auto-refresh'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyLogs()}
                    disabled={!logsData?.text}
                    className="min-h-8 rounded-lg border border-white/12 bg-white/[0.04] px-3 text-[11px] font-semibold text-bone transition-colors hover:border-gilt/40 hover:text-gilt disabled:opacity-50"
                  >
                    {logsCopied ? (ar ? 'تم النسخ' : 'Copied') : ar ? 'نسخ' : 'Copy'}
                  </button>
                </div>

                {logsError && (
                  <p role="alert" className="mt-3 rounded-lg border border-blood/40 bg-blood/15 px-3 py-2 text-xs text-bone">
                    {logsError}
                  </p>
                )}

                <pre
                  dir="ltr"
                  aria-label={ar ? 'محتوى ملف السجل' : 'Log file contents'}
                  className="mt-3 max-h-80 overflow-auto rounded-lg border border-white/10 bg-ink/80 p-3.5 font-mono text-[11px] leading-relaxed text-dust/90 whitespace-pre-wrap break-words"
                >
                  {logsData?.text || (ar ? 'لا توجد بيانات في هذا السجل بعد.' : 'No log data yet.')}
                </pre>

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-dust/70">
                  <span dir="ltr" className="break-all font-mono">{logsData?.path || ''}</span>
                  {logsData?.exists && (
                    <>
                      <span>{formatBytes(logsData.size)}</span>
                      {logsData.updatedAt && (
                        <span>
                          {new Date(logsData.updatedAt).toLocaleString(ar ? 'ar' : undefined)}
                        </span>
                      )}
                      {logsData.truncated && (
                        <span className="text-gilt">
                          {ar ? 'يُعرض الجزء الأخير فقط' : 'Showing the most recent portion'}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </fieldset>

          {/* Section 2.7: Software Updates */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'تحديثات البرنامج' : 'Software Updates'}
            </legend>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-[58ch]">
                <p className="text-xs leading-relaxed text-dust">
                  {ar
                    ? 'تصل إصلاحات التشغيل عبر تحديثات موقّعة تُثبّت دون إعادة التثبيت، مع الحفاظ على الإعدادات والسجلات.'
                    : 'Playback fixes arrive through signed updates installed in place, without touching your settings or watch history.'}
                </p>
                <p className="mt-2 font-mono text-[11px] text-dust/70" dir="ltr">
                  {appVersion ? `v${appVersion}` : 'v—'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void runUpdateCheck()}
                disabled={updateStatus === 'checking' || updateStatus === 'installing'}
                className="min-h-9 shrink-0 rounded-lg border border-white/15 bg-white/[0.05] px-3.5 text-xs font-semibold text-bone transition-colors hover:border-gilt/45 hover:text-gilt disabled:opacity-50"
              >
                {updateStatus === 'checking'
                  ? ar ? 'جارٍ التحقق…' : 'Checking…'
                  : ar ? 'التحقق من التحديثات' : 'Check for Updates'}
              </button>
            </div>

            {updateStatus === 'available' && pendingUpdate && (
              <div className="mt-4 rounded-lg border border-gilt/25 bg-gilt/[0.06] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-gilt">
                    {ar ? `الإصدار ${pendingUpdate.version} جاهز` : `Version ${pendingUpdate.version} is ready`}
                  </p>
                  <button
                    type="button"
                    onClick={() => void applyUpdate()}
                    className="min-h-8 rounded-lg bg-gilt px-3.5 text-xs font-bold text-ink transition-colors hover:bg-gilt/85"
                  >
                    {ar ? 'تثبيت وإعادة التشغيل' : 'Install and Restart'}
                  </button>
                </div>
                {pendingUpdate.notes && (
                  <p className="mt-2 max-h-24 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-dust">
                    {pendingUpdate.notes}
                  </p>
                )}
              </div>
            )}

            {updateStatus === 'installing' && (
              <p role="status" className="mt-3 text-xs font-semibold text-gilt">
                {updateProgress !== null
                  ? ar ? `جارٍ تنزيل التحديث ${updateProgress}%` : `Downloading update ${updateProgress}%`
                  : ar ? 'جارٍ تثبيت التحديث…' : 'Installing update…'}
              </p>
            )}

            {updateStatus === 'current' && (
              <p role="status" className="mt-3 text-xs font-semibold text-emerald-300">
                {ar ? 'أنت على أحدث إصدار.' : 'You are on the latest version.'}
              </p>
            )}

            {updateStatus === 'error' && (
              <p role="alert" className="mt-3 rounded-lg border border-blood/40 bg-blood/15 px-3 py-2 text-xs text-bone">
                {ar
                  ? 'تعذر الوصول إلى خدمة التحديثات. تحقق من الاتصال وحاول مرة أخرى.'
                  : 'Could not reach the update service. Check your connection and try again.'}
              </p>
            )}
          </fieldset>

          {/* Section 3: Discord & Windows OS Integrations */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'التكامل مع Discord والنظام' : 'Discord & Windows Integrations'}
            </legend>

            <ToggleRow
              id="discordRpcEnabled"
              label={ar ? 'تفعيل Discord Rich Presence' : 'Enable Discord Rich Presence'}
              hint={
                ar
                  ? 'يعرض الفيلم أو المسلسل الذي تشاهده حالياً في حالة حسابك على Discord مع الوقت المتبقي.'
                  : 'Displays the movie or episode you are currently watching on your Discord profile with live timestamps.'
              }
              checked={form.discordRpcEnabled}
              onChange={(v) => setForm((p) => ({ ...p, discordRpcEnabled: v }))}
            />

            <ToggleRow
              id="discordPrivacyMode"
              label={ar ? 'وضع الخصوصية في Discord' : 'Discord Privacy Mode'}
              hint={
                ar
                  ? 'يُخفي اسم الفيلم/الحلقة ويعرض "يشاهد على NexusNights" فقط.'
                  : 'Hides the exact title and displays a generic watching status instead.'
              }
              checked={form.discordPrivacyMode}
              onChange={(v) => setForm((p) => ({ ...p, discordPrivacyMode: v }))}
            />

            <ToggleRow
              id="wakeLockEnabled"
              label={ar ? 'منع إطفاء الشاشة أثناء التشغيل' : 'Keep Display Awake During Playback'}
              hint={
                ar
                  ? 'يمنع ويندوز من الدخول في وضع السكون طالما الفيديو يعمل، ويعود للوضع الطبيعي عند الإيقاف.'
                  : 'Prevents Windows display sleep while video is actively playing.'
              }
              checked={form.wakeLockEnabled}
              onChange={(v) => setForm((p) => ({ ...p, wakeLockEnabled: v }))}
            />

            <ToggleRow
              id="minimizeToTray"
              label={ar ? 'تصغير إلى System Tray عند الإغلاق' : 'Minimize to System Tray on Close'}
              hint={
                ar
                  ? 'يبقي المحرك جاهزاً في الخلفية لفتح فوري في أقل من ثانية.'
                  : 'Keeps the app warm in the Windows notification tray for instant reopening.'
              }
              checked={form.minimizeToTray}
              onChange={(v) => setForm((p) => ({ ...p, minimizeToTray: v }))}
            />

            <div className="mt-4">
              <label htmlFor="externalPlayerPath" className="block text-xs font-semibold text-bone mb-1.5">
                {ar ? 'مسار مشغل خارجي (اختياري — مثل mpv.exe أو vlc.exe)' : 'External Player Executable (optional — e.g. mpv.exe / vlc.exe)'}
              </label>
              <input
                id="externalPlayerPath"
                name="externalPlayerPath"
                type="text"
                dir="ltr"
                spellCheck={false}
                placeholder="C:\Program Files\mpv\mpv.exe"
                value={form.externalPlayerPath}
                onChange={(e) => setForm((p) => ({ ...p, externalPlayerPath: e.target.value }))}
                className="min-h-11 w-full rounded-lg border border-white/12 bg-coal px-3.5 text-sm font-mono text-bone placeholder:text-dust/40 focus:border-gilt focus:outline-none"
              />
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3.5">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-bone">
                  {ar ? 'إعادة ضبط حجم ومكان النافذة' : 'Reset Window Position & Size'}
                </p>
                <p className="mt-0.5 text-[11px] text-dust">
                  {ar
                    ? 'يُعيد النافذة إلى منتصف الشاشة بالحجم الافتراضي (مفيد بعد فصل شاشة ثانية).'
                    : 'Re-centers the desktop window at default size (useful if you disconnected a second monitor).'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void desktopBridge.resetWindow()}
                className="min-h-9 shrink-0 rounded-lg border border-white/15 bg-white/[0.05] px-3.5 text-xs font-semibold text-bone transition-colors hover:border-gilt/45 hover:text-gilt"
              >
                {ar ? 'إعادة ضبط النافذة' : 'Reset Window'}
              </button>
            </div>
          </fieldset>

          {/* Section 3.5: Smart Cinema Enhancer (Windows desktop only) */}
          {windowsEnhancerSupported && (
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'محسّن السينما الذكي' : 'Smart Cinema Enhancer'}
            </legend>
            <p className="mb-4 text-xs text-dust">
              {ar
                ? 'يقيس التطبيق قدرات كارت الشاشة تلقائياً باختبار حقيقي ليمنحك أعلى جودة وأسلس حركة بدون أي إعدادات معقدة.'
                : 'NexusNights automatically benchmarks your device with a real video stream so you get maximum sharpness and smooth FPS with zero manual tweaking.'}
            </p>

            {(() => {
              const enh: DesktopEnhancerSettings = form.enhancer ?? DEFAULT_DESKTOP_ENHANCER;
              const activeMode = matchEverydayMode(enh);
              const prof = enh.calibratedProfile;
              const profileLine = describeCalibratedProfile(prof, ar);
              const setMode = (mode: EverydayEnhancerMode) => {
                const next = applyEverydayMode(enh, mode);
                setForm((prev) => ({ ...prev, enhancer: next }));
              };

              const cards: {
                id: EverydayEnhancerMode;
                title: string;
                badge?: string;
                hint: string;
              }[] = [
                {
                  id: 'auto',
                  title: ar ? 'تلقائي ذكي' : 'Smart Auto',
                  badge: ar ? 'موصى به' : 'Recommended',
                  hint: enh.autoCalibrated
                    ? profileLine
                    : ar
                      ? 'يضبط الجودة والسلاسة تلقائياً حسب جهازك'
                      : 'Tuned automatically for peak quality & smooth FPS',
                },
                {
                  id: 'anime',
                  title: ar ? 'وضع الأنمي' : 'Anime',
                  hint: ar
                    ? 'حدّة عالية للخطوط وألوان نقية للأنمي والرسوم'
                    : 'Crisp outlines & clean colors for animation',
                },
                {
                  id: 'off',
                  title: ar ? 'إيقاف' : 'Off',
                  hint: ar
                    ? 'تشغيل الفيديو الأصلي بدون معالجة GPU'
                    : 'Original video with no GPU processing',
                },
              ];

              return (
                <>
                  <ToggleRow
                    id="enhancerEnabled"
                    label={ar ? 'تفعيل محسّن السينما الذكي' : 'Enable Smart Cinema Enhancer'}
                    hint={
                      ar
                        ? 'يحسّن الوضوح وسلاسة الحركة تلقائياً عند تشغيل أي فيلم أو مسلسل.'
                        : 'Automatically enhances clarity and smoothness whenever you watch.'
                    }
                    checked={enh.enabled}
                    onChange={(enabled) => setMode(enabled ? 'auto' : 'off')}
                  />

                  <div className="mt-4 grid gap-2 sm:grid-cols-3">
                    {cards.map((card) => {
                      const active = activeMode === card.id;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          onClick={() => setMode(card.id)}
                          className={`rounded-lg border px-3 py-2.5 text-start transition-colors ${
                            active
                              ? 'border-gilt/55 bg-gilt/12'
                              : 'border-white/10 bg-coal/70 hover:border-white/25 hover:bg-white/[0.05]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-sm font-semibold ${
                                active ? 'text-gilt' : 'text-bone'
                              }`}
                            >
                              {card.title}
                            </span>
                            {card.badge && (
                              <span className="rounded-full border border-gilt/35 bg-gilt/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-gilt">
                                {card.badge}
                              </span>
                            )}
                          </div>
                          <span className="mt-1 block text-[11px] leading-snug text-dust">
                            {card.hint}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Device optimization status & real GPU benchmark */}
                  <div className="mt-4 rounded-xl border border-gilt/25 bg-gradient-to-br from-gilt/[0.09] via-gilt/[0.03] to-transparent p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-bone">
                          <span
                            className={`inline-block size-2 rounded-full ${
                              enh.autoCalibrated ? 'bg-emerald-400' : 'bg-gilt'
                            }`}
                            aria-hidden="true"
                          />
                          {enh.autoCalibrated
                            ? ar
                              ? 'تمت معايرة جهازك تلقائياً'
                              : 'Device automatically optimized'
                            : ar
                              ? 'اختبار حقيقي لأفضل جودة وسلاسة'
                              : 'Real GPU quality & FPS test'}
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-dust">
                          {gpu?.name ? `${gpu.name} · ` : ''}
                          {enh.autoCalibrated && prof
                            ? ar
                              ? `${profileLine} · ${prof.fps ?? 60} إطار/ث · ${prof.drops ?? 0} إسقاط`
                              : `${profileLine} · ${prof.fps ?? 60} fps · ${prof.drops ?? 0} drops`
                            : ar
                              ? 'يختبر فيديو 1080p60 حقيقي لمدة ~12 ثانية لاختيار أعلى جودة بدون تقطيع.'
                              : 'Runs a ~12s 1080p60 test clip to lock in the sharpest quality and smoothest FPS with 0 drops.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCalibrate()}
                        disabled={calibration?.status === 'running'}
                        className="min-h-10 shrink-0 rounded-lg border border-gilt/45 bg-gilt/12 px-4 text-xs font-bold text-gilt transition-colors hover:bg-gilt/20 disabled:cursor-wait disabled:opacity-60"
                      >
                        {calibration?.status === 'running'
                          ? ar
                            ? 'جارٍ الاختبار…'
                            : 'Testing…'
                          : enh.autoCalibrated || lastCalibration
                            ? ar
                              ? 'إعادة الاختبار'
                              : 'Re-run Real Test'
                            : ar
                              ? 'اختبر جهازي الآن'
                              : 'Optimize Now'}
                      </button>
                    </div>

                    {lastCalibration && (
                      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-white/[0.07] pt-3 text-[11px]">
                        <span className="font-semibold text-gilt">
                          {ar ? 'النتيجة المختارة:' : 'Applied profile:'}{' '}
                          {ar ? lastCalibration.summaryAr : lastCalibration.summary}
                        </span>
                        <span className="text-dust">
                          {ar
                            ? `· ${lastCalibration.selected.fps} إطار/ث (${lastCalibration.selected.drops} إسقاط)`
                            : `· ${lastCalibration.selected.fps} fps (${lastCalibration.selected.drops} drops)`}
                        </span>
                        <details className="w-full">
                          <summary className="cursor-pointer list-none text-[10.5px] text-dust transition-colors hover:text-bone">
                            {ar ? 'عرض تفاصيل الاختبار' : 'Show benchmark steps'}
                          </summary>
                          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
                            {lastCalibration.results.map((result) => (
                              <li
                                key={result.id}
                                className="flex items-center justify-between rounded border border-white/[0.06] bg-black/20 px-2 py-1"
                              >
                                <span className="text-bone">
                                  {ar ? result.labelAr : result.label}
                                </span>
                                <span
                                  className={`font-mono text-[10px] ${
                                    result.drops === 0 ? 'text-emerald-300' : 'text-blood-hot'
                                  }`}
                                >
                                  {result.drops === 0
                                    ? `${result.fps} fps · 0 drops`
                                    : `${result.fps} fps · ${result.drops} drops`}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
          </fieldset>
          )}

          {/* Section 4: Local Media Library Folders */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'مجلدات الأفلام والمسلسلات على جهازك' : 'Local Media Library Folders'}
            </legend>
            <p className="mb-4 text-xs text-dust">
              {ar
                ? 'أضف مسارات المجلدات التي تحتوي على ملفاتك المحلية ليتم جلب البوسترات والترجمة لها تلقائياً.'
                : 'Add folders from your hard drive to index local movies and shows alongside online streaming.'}
            </p>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                dir="ltr"
                spellCheck={false}
                placeholder="D:\Movies"
                value={newFolder}
                onChange={(e) => setNewFolder(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addTypedFolder();
                  }
                }}
                aria-label={ar ? 'مسار المجلد المحلي' : 'Local folder path'}
                className="min-h-11 flex-1 rounded-lg border border-white/12 bg-coal px-3.5 text-sm font-mono text-bone placeholder:text-dust/40 focus:border-gilt focus:outline-none"
              />
              {newFolder.trim() ? (
                <button
                  type="button"
                  onClick={addTypedFolder}
                  className="min-h-11 rounded-lg border border-white/15 bg-white/[0.05] px-4 text-xs font-semibold text-bone hover:border-gilt/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                >
                  {ar ? 'إضافة المسار' : 'Add Path'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleBrowseFolder()}
                  className="min-h-11 rounded-lg border border-white/15 bg-white/[0.05] px-4 text-xs font-semibold text-bone hover:border-gilt/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                >
                  {ar ? 'استعراض…' : 'Browse…'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleScanNow()}
                disabled={scanning}
                className="min-h-11 rounded-lg border border-gilt/35 bg-gilt/10 px-4 text-xs font-semibold text-gilt hover:bg-gilt/20 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              >
                {scanning ? (ar ? 'جارٍ الفحص…' : 'Scanning…') : ar ? 'فحص الآن' : 'Scan Now'}
              </button>
            </div>

            {form.localMediaFolders.length > 0 && (
              <ul className="mt-4 space-y-2">
                {form.localMediaFolders.map((folder) => (
                  <li
                    key={folder}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-coal px-3.5 py-2 text-xs font-mono text-bone"
                  >
                    <span dir="ltr" className="truncate">{folder}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setForm((p) => ({
                          ...p,
                          localMediaFolders: p.localMediaFolders.filter((f) => f !== folder),
                        }))
                      }
                      className="shrink-0 text-dust hover:text-blood-hot"
                    >
                      {ar ? 'إزالة' : 'Remove'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          {/* Primary Save Action */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="min-h-11 rounded-lg bg-blood px-6 py-2.5 text-sm font-bold text-white shadow-[0_8px_24px_rgba(179,32,47,0.35)] transition-all hover:bg-blood-hot active:scale-[0.98] disabled:opacity-60"
            >
              {saving ? (ar ? 'جارٍ الحفظ…' : 'Saving…') : ar ? 'حفظ وتطبيق الإعدادات' : 'Save & Apply Settings'}
            </button>
          </div>
        </form>
      )}

      {windowsEnhancerSupported && calibration && (
        <GpuCalibrationOverlay
          ar={ar}
          state={calibration}
          gpuName={gpu?.name}
          isRtx={gpu?.isRtx}
          onCancel={cancelCalibration}
          onClose={closeCalibration}
        />
      )}
    </div>
  );
}
