import { useEffect, useState, type FormEvent } from 'react';
import { api, type DesktopSettingsPayload } from '../api';
import { useI18n } from '../i18n';
import { desktopBridge } from '../native/desktopBridge';
import { go } from '../router';

const DEFAULTS: DesktopSettingsPayload = {
  remoteBootstrapEnabled: true,
  remoteBootstrapUrl: 'https://nexusnights.tech/api/desktop/bootstrap',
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
  lastBootstrapStatus: 'default',
  lastBootstrapSyncAt: null,
  lastBootstrapError: null,
};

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

  const loadAll = async (signal?: AbortSignal) => {
    try {
      const [settings, health] = await Promise.all([
        api.desktopSettings(signal),
        api.desktopHealth(signal).catch(() => null),
      ]);
      setForm({ ...DEFAULTS, ...settings });
      if (health) {
        setEngineInfo({
          port: health.port,
          tmdbConfigured: health.tmdbConfigured,
          libraryCount: health.libraryCount,
        });
      }
    } catch {
      setFeedback({
        kind: 'err',
        text: ar
          ? 'تعذر الاتصال بالمحرك المحلي على هذا الجهاز. تأكد من تشغيل خدمة سطح المكتب.'
          : 'Could not reach the local desktop engine. Ensure the background engine is running.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const ac = new AbortController();
    void loadAll(ac.signal);
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      setForm({ ...DEFAULTS, ...res.settings });
      if (pendingFolder) setNewFolder('');
      await desktopBridge.syncPreferences({
        discordRpcEnabled: res.settings.discordRpcEnabled,
        discordPrivacyMode: res.settings.discordPrivacyMode,
        wakeLockEnabled: res.settings.wakeLockEnabled,
        minimizeToTray: res.settings.minimizeToTray,
        externalPlayerPath: res.settings.externalPlayerPath,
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
              ? 'تمت مزامنة الإعدادات والمفاتيح الافتراضية من nexusnights.tech.'
              : 'Synced remote defaults from nexusnights.tech.'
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
              ? 'يعمل هذا التطبيق محلياً بالكامل على جهازك بدون الحاجة لغرف المشاهدة أو خادم خارجي. يمكنك إدخال مفاتيحك الخاصة أو استعارة الإعدادات من nexusnights.tech عندما يكون متاحاً.'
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
          {/* Section 1: Remote Sync & Borrowed Keys */}
          <fieldset className="rounded-xl border border-white/[0.08] bg-noir/90 p-5 sm:p-6">
            <legend className="px-2 font-display text-base font-bold text-gilt">
              {ar ? 'المزامنة السحابية والقيم الافتراضية' : 'Remote Bootstrap & Cloud Assist'}
            </legend>

            <ToggleRow
              id="remoteBootstrapEnabled"
              label={ar ? 'تحديث القيم الافتراضية من nexusnights.tech' : 'Sync defaults from nexusnights.tech'}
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
          </fieldset>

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
    </div>
  );
}
