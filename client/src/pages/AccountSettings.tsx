import { useEffect, useMemo, useRef, useState } from 'react';
import { api, u } from '../api';
import type { ProviderStatusPublic } from '../api-types';
import { useAuth } from '../auth/AuthContext';
import { AVATAR_PRESETS } from '../auth/avatar-presets';
import { Avatar } from '../components/Avatar';
import { ArrowLeft, Check, Clock, Plus, Sigil, Spinner, Trash2, X } from '../components/Icons';
import { LanguagePicker } from '../components/LanguagePicker';
import { useAsync } from '../hooks';
import { useI18n } from '../i18n';
import { go } from '../router';

function Section({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-white/[0.07] bg-white/[0.02] p-5 sm:p-6">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-bone">{title}</h2>
          {hint && <p className="mt-1 text-xs leading-relaxed text-dust/80">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function SaveButton({ saving, saved, label, savedLabel }: { saving: boolean; saved: boolean; label: string; savedLabel: string }) {
  return (
    <button
      type="submit"
      disabled={saving}
      className="flex h-9 items-center gap-2 rounded-lg bg-blood px-4 text-xs font-bold text-white transition-all hover:bg-blood-hot active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
    >
      {saving ? <Spinner className="size-3.5" /> : saved ? <Check className="size-3.5" /> : null}
      <span>{saved ? savedLabel : label}</span>
    </button>
  );
}

export function AccountSettings() {
  const { lang } = useI18n();
  const auth = useAuth();
  const ar = lang === 'ar';
  const profile = auth.activeProfile;
  const local = auth.mode === 'local';

  const [name, setName] = useState(profile?.name ?? '');
  const [bio, setBio] = useState(profile?.bio ?? '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [accountName, setAccountName] = useState(auth.account?.displayName ?? '');
  const [accountSaving, setAccountSaving] = useState(false);
  const [accountSaved, setAccountSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const providers = useAsync((s) => api.getProviders(s), []);
  const providerList = useMemo(() => {
    const all = providers.data?.providers ?? [];
    return all.filter((p) => p.isSupported).sort((a, b) => {
      const achosen = profile?.preferredProviders.indexOf(a.id) ?? -1;
      const bchosen = profile?.preferredProviders.indexOf(b.id) ?? -1;
      if (achosen !== -1 || bchosen !== -1) return (achosen === -1 ? 99 : achosen) - (bchosen === -1 ? 99 : bchosen);
      return a.name.localeCompare(b.name);
    });
  }, [providers.data, profile?.preferredProviders]);

  useEffect(() => {
    setName(profile?.name ?? '');
    setBio(profile?.bio ?? '');
    setSaved(false);
    setError(null);
  }, [profile?.id]);

  useEffect(() => {
    setAccountName(auth.account?.displayName ?? '');
  }, [auth.account?.displayName]);

  useEffect(() => {
    if (!saved) return;
    const id = window.setTimeout(() => setSaved(false), 2200);
    return () => window.clearTimeout(id);
  }, [saved]);

  useEffect(() => {
    if (!accountSaved) return;
    const id = window.setTimeout(() => setAccountSaved(false), 2200);
    return () => window.clearTimeout(id);
  }, [accountSaved]);

  if (!profile) return null;

  const dirty = name.trim() !== profile.name || bio.trim() !== (profile.bio ?? '');
  const isPreset = !profile.avatar || profile.avatar.startsWith('preset:');
  const chosen = profile.preferredProviders ?? [];

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) {
      setError(ar ? 'الاسم مطلوب.' : 'A name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await auth.updateProfile(profile.id, { name: clean, bio: bio.trim().slice(0, 160) });
      setSaved(true);
    } catch {
      setError(ar ? 'تعذّر حفظ التغييرات. حاول مرة أخرى.' : "Couldn't save those changes. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const applyPreset = async (presetId: string) => {
    setAvatarBusy(true);
    setError(null);
    try {
      await auth.updateProfile(profile.id, { avatar: `preset:${presetId}` });
    } catch {
      setError(ar ? 'تعذّر تحديث الصورة.' : "Couldn't update the photo.");
    } finally {
      setAvatarBusy(false);
    }
  };

  const upload = async (file: File | null) => {
    if (!file) return;
    setAvatarBusy(true);
    setError(null);
    try {
      await auth.uploadAvatar(profile.id, file);
    } catch (err) {
      const code = (err as Error).message;
      const map: Record<string, string> = {
        image_too_large: ar ? 'الصورة كبيرة جدًا. اختر صورة أقل من 12 ميغابايت.' : 'That image is too large. Choose one under 12 MB.',
        image_decode_failed: ar ? 'تعذّر قراءة الصورة.' : "That image couldn't be read.",
      };
      setError(map[code] || (ar ? 'تعذّر رفع الصورة.' : "Couldn't upload that image."));
    } finally {
      setAvatarBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const toggleProvider = async (p: ProviderStatusPublic) => {
    const next = chosen.includes(p.id)
      ? chosen.filter((id) => id !== p.id)
      : [...chosen, p.id].slice(-3);
    try {
      await auth.updateProfile(profile.id, { preferredProviders: next });
    } catch {
      setError(ar ? 'تعذّر حفظ ترتيب المزودين.' : "Couldn't save your provider order.");
    }
  };

  const saveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = accountName.trim();
    if (!clean || !auth.account) return;
    setAccountSaving(true);
    try {
      await auth.updateAccountName(clean);
      setAccountSaved(true);
    } catch {
      setError(ar ? 'تعذّر تحديث اسم الحساب.' : "Couldn't update the account name.");
    } finally {
      setAccountSaving(false);
    }
  };

  const deleteProfile = async () => {
    try {
      await auth.deleteProfile(profile.id);
      go.profiles();
    } catch (err) {
      setError(
        (err as Error).message === 'last_profile'
          ? ar ? 'لا يمكن حذف الملف الأخير.' : 'The last profile cannot be deleted.'
          : ar ? 'تعذّر حذف الملف.' : "Couldn't delete that profile.",
      );
    }
  };

  const openItem = (item: { localId?: string | null; tmdbId?: number | null; kind: 'movie' | 'series' }) => {
    if (item.localId) go.title(item.localId);
    else if (item.tmdbId) go.globalTitle(item.kind, item.tmdbId);
  };

  return (
    <div className="min-h-dvh bg-ink text-bone">
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-ink/90 backdrop-blur-2xl">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-[var(--pad)]">
          <button
            type="button"
            onClick={() => go.home()}
            className="flex size-9 items-center justify-center rounded-full border border-white/10 text-dust transition-colors hover:border-white/25 hover:text-bone"
            aria-label={ar ? 'رجوع' : 'Back'}
          >
            <ArrowLeft className="size-4 rtl:-scale-x-100" />
          </button>
          <div className="flex items-center gap-2">
            <Sigil className="size-5 text-blood-hot" />
            <span lang="en" dir="ltr" className="font-brand text-sm font-extrabold tracking-[0.05em]">
              <span className="text-blood-hot">NEXUS</span>
              <span className="text-gilt">NIGHTS</span>
            </span>
          </div>
          <span className="hidden text-xs text-dust/60 sm:inline">/ {ar ? 'الملف والإعدادات' : 'Profile & settings'}</span>

          <div className="ms-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => { auth.clearActiveProfile(); go.profiles(); }}
              className="hidden h-9 items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3.5 text-xs font-medium text-dust transition-colors hover:border-gilt/40 hover:text-gilt sm:flex"
            >
              {ar ? 'تبديل الملف' : 'Switch profile'}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-[var(--pad)] py-8 sm:py-12">
        <div className="mb-8">
          <p className="text-[0.62rem] font-semibold uppercase tracking-[0.26em] text-gilt/70">
            {ar ? 'مساحتك الخاصة' : 'Your corner'}
          </p>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-[-0.01em] text-white sm:text-4xl">
            {ar ? 'الملف والإعدادات' : 'Profile & settings'}
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-dust">
            {ar
              ? 'كل ما هنا يخص هذا الملف وحده: الاسم والصورة والنبذة والمزودون وقائمة المشاهدة.'
              : 'Everything here belongs to this profile only: name, photo, bio, providers and the watch list.'}
          </p>
        </div>

        {error && (
          <div role="alert" className="mb-6 flex items-start justify-between gap-4 rounded-xl border border-blood/30 bg-blood/10 px-4 py-3 text-sm text-blood-hot">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} aria-label={ar ? 'إغلاق' : 'Dismiss'}>
              <X className="size-4" />
            </button>
          </div>
        )}

        <div className="grid items-start gap-6 lg:grid-cols-[300px_minmax(0,1fr)] lg:gap-8">
          <aside className="lg:sticky lg:top-24">
            <div className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-5">
              <div className="flex flex-col items-center text-center">
                <div className="relative">
                  <Avatar user={{ id: profile.id, name: profile.name || 'Profile', avatar: profile.avatar }} size={104} />
                  {avatarBusy && (
                    <span className="absolute inset-0 flex items-center justify-center rounded-full bg-ink/70 text-gilt">
                      <Spinner className="size-6" />
                    </span>
                  )}
                </div>
                <h2 className="mt-3 font-display text-xl font-semibold text-white">{profile.name}</h2>
                <p className="mt-0.5 text-xs text-dust/70">
                  {local ? (ar ? 'ملف محلي' : 'Local profile') : ar ? 'ملف على حسابك' : 'Profile on your account'}
                </p>

                <div className="mt-4 flex w-full flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={avatarBusy}
                    className="h-9 rounded-lg border border-white/12 bg-white/[0.04] text-xs font-semibold text-bone transition-colors hover:border-gilt/40 hover:text-gilt disabled:opacity-40"
                  >
                    {ar ? 'تغيير الصورة' : 'Change photo'}
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => void upload(e.target.files?.[0] ?? null)}
                  />
                  {!isPreset && (
                    <button
                      type="button"
                      onClick={() => void applyPreset(AVATAR_PRESETS[0].id)}
                      className="text-[0.7rem] text-dust/70 underline-offset-2 hover:text-bone hover:underline"
                    >
                      {ar ? 'العودة إلى صورة رمزية' : 'Use a portrait instead'}
                    </button>
                  )}
                </div>

                <p className="mt-5 w-full text-start text-[0.65rem] font-medium uppercase tracking-[0.16em] text-dust/60">
                  {ar ? 'صور جاهزة' : 'Choose a portrait'}
                </p>
                <div className="mt-2 flex w-full flex-wrap justify-center gap-2">
                  {AVATAR_PRESETS.map((preset) => {
                    const selected = profile.avatar === `preset:${preset.id}`;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => void applyPreset(preset.id)}
                        aria-label={ar ? preset.labelAr : preset.label}
                        aria-pressed={selected}
                        className={`relative size-8 rounded-full transition-transform hover:scale-110 ${
                          selected ? 'ring-2 ring-gilt ring-offset-2 ring-offset-crypt' : 'opacity-75 hover:opacity-100'
                        }`}
                        style={{ backgroundImage: preset.background }}
                      >
                        {selected && <Check className="absolute inset-0 m-auto size-3.5 text-white" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-5 h-px bg-white/[0.07]" />

              <div className="mt-4 space-y-2 text-xs">
                <button
                  type="button"
                  onClick={() => go.watchLater()}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-dust transition-colors hover:bg-white/[0.05] hover:text-bone"
                >
                  <span className="flex items-center gap-2"><Clock className="size-3.5" />{ar ? 'قائمة المشاهدة' : 'Watch later'}</span>
                  <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[0.65rem]">{auth.watchLater.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => { auth.clearActiveProfile(); go.profiles(); }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-dust transition-colors hover:bg-white/[0.05] hover:text-bone sm:hidden"
                >
                  <span>{ar ? 'تبديل الملف' : 'Switch profile'}</span>
                </button>
              </div>
            </div>

            <div className="mt-4 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-5 text-xs">
              <p className="text-[0.62rem] font-semibold uppercase tracking-[0.18em] text-dust/60">
                {local ? (ar ? 'الجهاز' : 'This device') : ar ? 'الحساب' : 'Account'}
              </p>
              {local ? (
                <p className="mt-2 leading-relaxed text-dust/80">
                  {ar
                    ? 'ملفات ويندوز والتلفزيون تعمل دون حساب. هذا الملف محفوظ على هذا الجهاز فقط.'
                    : 'Desktop and TV profiles work without an account. This profile lives on this device only.'}
                </p>
              ) : (
                <>
                  <p className="mt-2 truncate text-sm font-medium text-bone">{auth.account?.email || auth.account?.displayName}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {auth.account?.providers.map((p) => (
                      <span key={p.provider} className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[0.62rem] capitalize text-dust">
                        {p.provider} · {p.username}
                      </span>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => void auth.logout()}
                    className="mt-4 w-full rounded-lg border border-white/10 py-2 text-[0.7rem] font-medium text-dust transition-colors hover:border-blood/40 hover:bg-blood/10 hover:text-blood-hot"
                  >
                    {ar ? 'تسجيل الخروج' : 'Sign out'}
                  </button>
                </>
              )}
            </div>
          </aside>

          <div className="space-y-6">
            <Section
              title={ar ? 'تفاصيل الملف' : 'Profile details'}
              hint={ar ? 'الاسم والنبذة يظهران لك فقط داخل التطبيق.' : 'Your name and bio appear inside the app, on this profile.'}
            >
              <form onSubmit={(e) => void save(e)} className="space-y-4">
                <div>
                  <label htmlFor="profile-display-name" className="text-xs font-medium text-dust">{ar ? 'اسم الملف' : 'Profile name'}</label>
                  <input
                    id="profile-display-name"
                    value={name}
                    onChange={(e) => { setName(e.target.value.slice(0, 24)); setSaved(false); }}
                    maxLength={24}
                    className="mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3.5 text-sm text-bone outline-none transition-colors focus:border-gilt/60 focus:bg-white/[0.06]"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="profile-bio" className="text-xs font-medium text-dust">{ar ? 'نبذة' : 'Bio'}</label>
                    <span className="text-[0.65rem] text-dust/50">{bio.length}/160</span>
                  </div>
                  <textarea
                    id="profile-bio"
                    value={bio}
                    onChange={(e) => { setBio(e.target.value.slice(0, 160)); setSaved(false); }}
                    rows={3}
                    placeholder={ar ? 'سطر أو سطران عن ذوقك في الأفلام…' : 'A line or two about what you watch…'}
                    className="mt-1.5 w-full resize-none rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-3 text-sm leading-relaxed text-bone outline-none transition-colors placeholder:text-dust/45 focus:border-gilt/60 focus:bg-white/[0.06]"
                  />
                </div>
                <div className="flex items-center justify-between gap-4">
                  <p className="text-[0.68rem] text-dust/60">
                    {dirty ? (ar ? 'لديك تغييرات غير محفوظة.' : 'Unsaved changes.') : ar ? 'كل شيء محفوظ.' : 'Everything is up to date.'}
                  </p>
                  <SaveButton saving={saving} saved={saved} label={ar ? 'حفظ' : 'Save changes'} savedLabel={ar ? 'تم الحفظ' : 'Saved'} />
                </div>
              </form>
            </Section>

            <Section
              title={ar ? 'اللغة' : 'Language'}
              hint={
                ar
                  ? 'لغة الواجهة على هذا الجهاز. تتبع الزيارة الأولى بلدك، ويُحفظ اختيارك في هذا المتصفح.'
                  : 'The interface language on this device. First visits follow your country; your choice is saved in this browser.'
              }
            >
              <LanguagePicker />
            </Section>

            <Section
              title={ar ? 'ترتيب البث' : 'Streaming order'}
              hint={
                ar
                  ? 'اختر حتى ثلاثة مزودين. نحاولهم أولًا عند توفر الفيلم على أكثر من مصدر، ثم نكمل بالمصادر الأخرى.'
                  : 'Pick up to three. We try them first when a title exists on more than one source, then fall back normally.'
              }
              action={
                <span className="rounded-full border border-gilt/25 bg-gilt/[0.06] px-2.5 py-1 text-[0.62rem] font-semibold text-gilt">
                  {chosen.length}/3
                </span>
              }
            >
              {providers.loading && (
                <div className="flex items-center gap-2 text-xs text-dust"><Spinner className="size-4" />{ar ? 'جارٍ تحميل المزودين…' : 'Loading providers…'}</div>
              )}
              {providers.error && (
                <p className="text-xs text-dust/70">
                  {ar ? 'تعذّر تحميل قائمة المزودين على هذا الخادم.' : "Couldn't load providers from this server."}
                </p>
              )}
              {!providers.loading && !providers.error && providerList.length === 0 && (
                <p className="text-xs text-dust/70">
                  {ar ? 'لا يوجد مزودو بث مفعّلون حاليًا.' : 'No streaming providers are enabled right now.'}
                </p>
              )}
              {providerList.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {providerList.map((p) => {
                    const index = chosen.indexOf(p.id);
                    const selected = index !== -1;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => void toggleProvider(p)}
                        aria-pressed={selected}
                        className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-start transition-all ${
                          selected
                            ? 'border-gilt/45 bg-gilt/[0.07]'
                            : 'border-white/[0.08] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]'
                        }`}
                      >
                        <span
                          className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-[0.65rem] font-bold ${
                            selected ? 'border-gilt bg-gilt text-ink' : 'border-white/15 text-dust/70'
                          }`}
                        >
                          {selected ? index + 1 : <Plus className="size-3" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-semibold text-bone">{p.name}</span>
                          <span className="block truncate text-[0.62rem] text-dust/60">
                            {p.inCooldown
                              ? ar ? 'تبريد مؤقت' : 'Cooling down'
                              : p.isEnabled
                                ? ar ? 'نشط' : 'Active'
                                : ar ? 'متوقف' : 'Off'}
                            {p.successRate && p.totalAttempts > 0 ? ` · ${p.successRate}` : ''}
                          </span>
                        </span>
                        {selected && <Check className="size-4 shrink-0 text-gilt" />}
                      </button>
                    );
                  })}
                </div>
              )}
              <p className="mt-3 text-[0.65rem] leading-relaxed text-dust/50">
                {ar
                  ? 'التفضيل لا يمنع التشغيل: إذا لم يتوفر مصدر من مزوديك، نكمل تلقائيًا بالمصادر الأخرى.'
                  : "A preference never blocks playback: if your picks have no source, we continue with the others automatically."}
              </p>
            </Section>

            <Section
              title={ar ? 'قائمة المشاهدة' : 'Watch later'}
              hint={ar ? 'محفوظة على هذا الملف وحده.' : 'Saved to this profile alone.'}
              action={
                <button type="button" onClick={() => go.watchLater()} className="text-xs font-medium text-gilt underline-offset-4 hover:underline">
                  {ar ? 'عرض الكل' : 'View all'}
                </button>
              }
            >
              {auth.watchLater.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-white/10 px-4 py-4">
                  <p className="text-xs text-dust/70">{ar ? 'لا شيء محفوظ بعد.' : 'Nothing saved yet.'}</p>
                  <button type="button" onClick={() => go.home()} className="text-xs font-semibold text-gilt hover:underline">
                    {ar ? 'تصفّح المكتبة' : 'Browse the library'}
                  </button>
                </div>
              ) : (
                <ul className="divide-y divide-white/[0.06]">
                  {auth.watchLater.slice(0, 4).map((item) => (
                    <li key={item.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                      {item.posterUrl ? (
                        <img src={u(item.posterUrl)} alt="" className="h-14 w-10 shrink-0 rounded object-cover ring-1 ring-white/10" loading="lazy" />
                      ) : (
                        <span className="flex h-14 w-10 shrink-0 items-center justify-center rounded bg-white/[0.05] text-[0.6rem] text-dust">N/A</span>
                      )}
                      <button type="button" onClick={() => openItem(item)} className="min-w-0 flex-1 text-start">
                        <span className="block truncate text-sm font-medium text-bone hover:text-gilt">{item.title}</span>
                        <span className="block text-[0.65rem] text-dust/60">
                          {item.year ?? ''}{item.kind === 'series' ? ` · ${ar ? 'مسلسل' : 'Series'}` : ` · ${ar ? 'فيلم' : 'Film'}`}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void auth.removeWatchLater(item.id)}
                        className="flex size-8 shrink-0 items-center justify-center rounded-full text-dust/60 transition-colors hover:bg-blood/15 hover:text-blood-hot"
                        aria-label={ar ? 'إزالة من القائمة' : 'Remove from watch later'}
                      >
                        <X className="size-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {!local && auth.account && (
              <Section
                title={ar ? 'الحساب' : 'Account'}
                hint={ar ? 'الاسم الظاهر لحسابك، وليس اسم الملف.' : 'The account-level name, separate from this profile.'}
              >
                <form onSubmit={(e) => void saveAccount(e)} className="flex flex-col gap-3 sm:flex-row sm:items-end">
                  <div className="flex-1">
                    <label htmlFor="account-name" className="text-xs font-medium text-dust">{ar ? 'اسم الحساب' : 'Account display name'}</label>
                    <input
                      id="account-name"
                      value={accountName}
                      onChange={(e) => { setAccountName(e.target.value.slice(0, 40)); setAccountSaved(false); }}
                      maxLength={40}
                      className="mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3.5 text-sm text-bone outline-none transition-colors focus:border-gilt/60 focus:bg-white/[0.06]"
                    />
                  </div>
                  <SaveButton saving={accountSaving} saved={accountSaved} label={ar ? 'حفظ الاسم' : 'Save name'} savedLabel={ar ? 'تم' : 'Saved'} />
                </form>
                <div className="mt-4 flex flex-wrap gap-2">
                  {auth.account.providers.map((p) => (
                    <span key={p.provider} className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[0.65rem] text-dust">
                      <span className={`size-1.5 rounded-full ${p.provider === 'discord' ? 'bg-[#5865F2]' : 'bg-[#EA4335]'}`} />
                      <span className="capitalize">{p.provider}</span>
                      <span className="text-dust/50">@{p.username}</span>
                    </span>
                  ))}
                </div>
              </Section>
            )}

            <Section title={ar ? 'منطقة الخطر' : 'Danger zone'} hint={ar ? 'حذف الملف يمسح سجله وقائمته نهائيًا.' : 'Deleting a profile permanently removes its history and list.'}>
              {confirmDelete ? (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-blood/30 bg-blood/[0.07] px-4 py-3">
                  <p className="flex-1 text-xs text-blood-hot">
                    {ar ? `حذف «${profile.name}»؟ لا يمكن التراجع.` : `Delete “${profile.name}”? This cannot be undone.`}
                  </p>
                  <button type="button" onClick={() => setConfirmDelete(false)} className="h-8 rounded-lg px-3 text-xs text-dust hover:bg-white/[0.06]">
                    {ar ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button type="button" onClick={() => void deleteProfile()} className="h-8 rounded-lg bg-blood px-3 text-xs font-bold text-white hover:bg-blood-hot">
                    {ar ? 'حذف' : 'Delete'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  disabled={auth.profiles.length <= 1}
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-blood/25 bg-blood/[0.06] px-3.5 text-xs font-medium text-blood-hot transition-colors hover:border-blood/50 hover:bg-blood/15 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Trash2 className="size-3.5" />
                  {auth.profiles.length <= 1 ? (ar ? 'لا يمكن حذف الملف الأخير' : 'The last profile cannot be deleted') : ar ? 'حذف هذا الملف' : 'Delete this profile'}
                </button>
              )}
            </Section>
          </div>
        </div>
      </main>
    </div>
  );
}
